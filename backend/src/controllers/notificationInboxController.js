const db = require('../db');
const { parsePagination, buildKeysetWhere, formatPage } = require('../utils/pagination');

async function listNotifications(req, res, next) {
  try {
    const { limit, cursor, invalid } = parsePagination(req);
    if (invalid) return res.status(400).json({ error: 'Invalid cursor' });

    const conditions = ['user_id = $1'];
    let params = [req.user.userId];

    const keyset = buildKeysetWhere(cursor, params);
    if (keyset.clause) {
      conditions.push(keyset.clause);
      params = keyset.params;
    }

    const where = conditions.join(' AND ');
    params.push(limit + 1);

    const { rows } = await db.query(
      `SELECT * FROM notifications
       WHERE ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length}`,
      params
    );

    res.json(formatPage(rows, limit));
  } catch (err) {
    next(err);
  }
}

async function markAsRead(req, res, next) {
  try {
    const { id } = req.params;
    const { rows } = await db.query(
      `UPDATE notifications SET read_at = NOW()
       WHERE id = $1 AND user_id = $2 AND read_at IS NULL
       RETURNING *`,
      [id, req.user.userId]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'Notification not found or already read' });
    }
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
}

async function markAllAsRead(req, res, next) {
  try {
    const { rows } = await db.query(
      `UPDATE notifications SET read_at = NOW()
       WHERE user_id = $1 AND read_at IS NULL
       RETURNING id`,
      [req.user.userId]
    );
    res.json({ updated: rows.length });
  } catch (err) {
    next(err);
  }
}

async function getUnreadCount(req, res, next) {
  try {
    const { rows } = await db.query(
      `SELECT COUNT(*) AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
      [req.user.userId]
    );
    res.json({ count: parseInt(rows[0].count, 10) });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listNotifications,
  markAsRead,
  markAllAsRead,
  getUnreadCount,
};