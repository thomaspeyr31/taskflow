const test = require('node:test');
const assert = require('node:assert/strict');

const { Client } = require('pg');
const { createApp } = require('../app');
const { pool, initSchema } = require('../db');
const { createMetricsServer } = require('../metrics');

let server;
let baseUrl;

test.before(async () => {
  await initSchema();
  await pool.query('DELETE FROM tasks');

  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test('GET /health returns ok', async () => {
  const res = await fetch(`${baseUrl}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok' });
});

test('POST /tasks creates a task', async () => {
  const res = await fetch(`${baseUrl}/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'write tests' }),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.title, 'write tests');
  assert.equal(body.done, false);
  assert.ok(Number.isInteger(body.id));
});

test('POST /tasks rejects missing title', async () => {
  const res = await fetch(`${baseUrl}/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 400);
});

test('GET /tasks lists tasks', async () => {
  const res = await fetch(`${baseUrl}/tasks`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body));
  assert.ok(body.length >= 1);
});

test('PUT /tasks/:id marks done', async () => {
  const created = await (
    await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'temp' }),
    })
  ).json();

  const res = await fetch(`${baseUrl}/tasks/${created.id}`, { method: 'PUT' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).done, true);
});

test('DELETE /tasks/:id removes a task', async () => {
  const created = await (
    await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'doomed' }),
    })
  ).json();

  const res = await fetch(`${baseUrl}/tasks/${created.id}`, { method: 'DELETE' });
  assert.equal(res.status, 204);

  const lookup = await fetch(`${baseUrl}/tasks/${created.id}`, { method: 'PUT' });
  assert.equal(lookup.status, 404);
});

test('POST /tasks without a body returns 400', async () => {
  const res = await fetch(`${baseUrl}/tasks`, { method: 'POST' });
  assert.equal(res.status, 400);
});

test('POST /tasks with malformed JSON returns 400', async () => {
  const res = await fetch(`${baseUrl}/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{oops',
  });
  assert.equal(res.status, 400);
});

test('invalid ids return 400', async () => {
  for (const id of ['abc', '0', '99999999999']) {
    const res = await fetch(`${baseUrl}/tasks/${id}`, { method: 'PUT' });
    assert.equal(res.status, 400, `id ${id}`);
  }
});

test('the API survives a lost database connection', async () => {
  // Make sure an idle connection exists, then have PostgreSQL cut it.
  await pool.query('SELECT 1');
  const admin = new Client(pool.options);
  await admin.connect();
  await admin.query(
    'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()'
  );
  await admin.end();
  while (pool.totalCount > 0) await new Promise((resolve) => setTimeout(resolve, 10));

  const res = await fetch(`${baseUrl}/tasks`);
  assert.equal(res.status, 200);
});

test('metrics group requests by route and stay off the public port', async () => {
  await fetch(`${baseUrl}/tasks/123456`, { method: 'PUT' });

  const metricsServer = createMetricsServer();
  await new Promise((resolve) => metricsServer.listen(0, resolve));
  const { port } = metricsServer.address();
  const body = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
  await new Promise((resolve) => metricsServer.close(resolve));

  assert.match(body, /route="\/tasks\/:id",status="404"/);
  assert.doesNotMatch(body, /123456/);
  assert.equal((await fetch(`${baseUrl}/metrics`)).status, 404);
});
