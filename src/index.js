const { createApp } = require('./app');
const { pool, initSchema } = require('./db');
const { createMetricsServer } = require('./metrics');

const port = Number(process.env.PORT) || 3000;
// Metrics are off unless METRICS_PORT is set.
const metricsPort = Number(process.env.METRICS_PORT);

async function start() {
  await initSchema();
  const app = createApp();
  const server = app.listen(port, (err) => {
    if (err) throw err;
    console.log(`TaskFlow API listening on port ${port}`);
  });

  let metricsServer;
  if (metricsPort) {
    metricsServer = createMetricsServer().listen(metricsPort, () => {
      console.log(`Metrics listening on port ${metricsPort}`);
    });
  }

  // ECS, Kubernetes and Docker send SIGTERM before killing a container: finish
  // the requests in progress, then exit.
  process.on('SIGTERM', () => {
    console.log('SIGTERM received, shutting down');
    metricsServer?.close();
    server.close(() => pool.end());
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
