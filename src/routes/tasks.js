const express = require('express');
const { pool } = require('../db');

const router = express.Router();

// Largest value of a PostgreSQL SERIAL (32-bit) column.
const MAX_ID = 2 ** 31 - 1;

router.param('id', (req, res, next, value) => {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1 || id > MAX_ID) {
    return res.status(400).json({ error: 'id must be a positive integer' });
  }
  req.taskId = id;
  next();
});

router.get('/', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, title, done, created_at FROM tasks ORDER BY id ASC'
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const { title } = req.body ?? {};
    if (!title || typeof title !== 'string') {
      return res.status(400).json({ error: 'title (string) is required' });
    }
    const { rows } = await pool.query(
      'INSERT INTO tasks (title) VALUES ($1) RETURNING id, title, done, created_at',
      [title]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    next(err);
  }
});

router.put('/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'UPDATE tasks SET done = TRUE WHERE id = $1 RETURNING id, title, done, created_at',
      [req.taskId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'task not found' });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const result = await pool.query('DELETE FROM tasks WHERE id = $1', [req.taskId]);
    if (result.rowCount === 0) return res.status(404).json({ error: 'task not found' });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

module.exports = router;
