const http = require('http');
const client = require('prom-client');

// Memory, CPU, event loop... collected by the library.
client.collectDefaultMetrics();

// One histogram is enough for traffic, errors and latency.
const requestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
});

function measureRequests(req, res, next) {
  const stop = requestDuration.startTimer();
  res.on('finish', () => {
    // The route pattern (/tasks/:id), not the real URL: one series per id would
    // overload Prometheus.
    const route = req.route ? `${req.baseUrl}${req.route.path}` : 'unknown';
    stop({ method: req.method, route, status: res.statusCode });
  });
  next();
}

// Served on its own port, so that the public port never exposes the metrics.
function createMetricsServer() {
  return http.createServer(async (req, res) => {
    if (req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    const body = await client.register.metrics();
    res.writeHead(200, { 'Content-Type': client.register.contentType }).end(body);
  });
}

module.exports = { measureRequests, createMetricsServer };
