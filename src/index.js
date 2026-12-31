const { createApp } = require('./app');
const { pool, initSchema } = require('./db');

const port = Number(process.env.PORT) || 3000;

async function start() {
  await initSchema();
  const app = createApp();
  const server = app.listen(port, (err) => {
    if (err) throw err;
    console.log(`TaskFlow API listening on port ${port}`);
  });

  // ECS, Kubernetes and Docker send SIGTERM before killing a container: finish
  // the requests in progress, then exit.
  process.on('SIGTERM', () => {
    console.log('SIGTERM received, shutting down');
    server.close(() => pool.end());
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
