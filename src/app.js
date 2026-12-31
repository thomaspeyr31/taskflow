const express = require('express');
const { measureRequests } = require('./metrics');
const tasksRouter = require('./routes/tasks');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(measureRequests);
  app.use(express.json());

  app.get('/health', (req, res) => res.json({ status: 'ok' }));
  app.use('/tasks', tasksRouter);

  app.use((err, req, res, next) => {
    // Client mistakes (malformed JSON, body too large...) carry a 4xx status.
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error(err);
    res.status(500).json({ error: 'internal server error' });
  });

  return app;
}

module.exports = { createApp };
