function registerDirectMessages(app, { db, dbAll, dbGet, dbRun, dbRunWithChanges, authenticate, requireAdmin, findHolder }) {
  const schemaReady = new Promise((resolve) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS direct_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        recipient_name TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
      );
      CREATE INDEX IF NOT EXISTS direct_messages_by_sender
        ON direct_messages (sender_id, recipient_id, id);
      CREATE INDEX IF NOT EXISTS direct_messages_by_recipient
        ON direct_messages (recipient_id, sender_id, id);
      CREATE TABLE IF NOT EXISTS direct_message_reports (
        message_id INTEGER PRIMARY KEY REFERENCES direct_messages(id),
        reason TEXT NOT NULL,
        reported_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dismissed', 'removed')),
        reviewed_by TEXT,
        reviewed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS direct_message_reports_by_status
        ON direct_message_reports (status, reported_at, message_id);
    `, (error) => {
      if (error) console.error('Failed to initialize direct messages:', error);
      resolve(!error);
    });
  });

  const base = '/api/chat/direct';
  app.use(base, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, authenticate, async (req, res, next) => {
    if (!req.user?.userId) return res.status(401).json({ message: 'Sign in to use direct messages.' });
    if (!(await schemaReady)) return res.status(503).json({ message: 'Direct messages are unavailable.' });
    next();
  });

  app.get(base, async (req, res) => {
    const userId = String(req.user.userId);
    try {
      const conversations = await dbAll(`
        WITH inbox AS (
          SELECT recipient_id AS peer_id, id FROM direct_messages WHERE sender_id = ?
          UNION ALL
          SELECT sender_id AS peer_id, id FROM direct_messages WHERE recipient_id = ?
        ), latest AS (
          SELECT peer_id, MAX(id) AS message_id
          FROM inbox
          WHERE NOT EXISTS (
            SELECT 1 FROM direct_message_reports r WHERE r.message_id = inbox.id AND r.status = 'removed'
          )
          GROUP BY peer_id
        )
        SELECT latest.peer_id AS userID, COALESCE(NULLIF(e.username, ''),
          CASE WHEN m.sender_id = latest.peer_id THEN m.sender_name ELSE m.recipient_name END
        ) AS username
        FROM latest
        JOIN direct_messages m ON m.id = latest.message_id
        LEFT JOIN economy e ON e.userID = latest.peer_id
        ORDER BY m.id DESC
      `, [userId, userId]);
      return res.json(conversations);
    } catch (error) {
      console.error('Failed to load direct conversations:', error);
      return res.status(500).json({ message: 'Could not load conversations.' });
    }
  });

  function validateMessageId(req, res, next) {
    const id = Number(req.params.messageId);
    if (!/^\d+$/.test(req.params.messageId) || !Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ message: 'Invalid message ID.' });
    }
    next();
  }

  app.post(`${base}/messages/:messageId/report`, validateMessageId, async (req, res) => {
    const userId = String(req.user.userId);
    const messageId = Number(req.params.messageId);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length > 500) return res.status(400).json({ message: 'Report reasons can be up to 500 characters.' });

    try {
      const result = await dbRunWithChanges(`
        INSERT OR IGNORE INTO direct_message_reports (message_id, reason)
        SELECT id, ? FROM direct_messages WHERE id = ? AND recipient_id = ?
      `, [reason, messageId, userId]);
      if (result.changes) return res.status(201).json({ success: true });

      const existing = await dbGet(`
        SELECT 1 FROM direct_message_reports r
        JOIN direct_messages m ON m.id = r.message_id
        WHERE m.id = ? AND m.recipient_id = ?
      `, [messageId, userId]);
      if (existing) return res.json({ success: true });
      return res.status(404).json({ message: 'Message could not be found.' });
    } catch (error) {
      console.error('Failed to report direct message:', error);
      return res.status(500).json({ message: 'Could not submit this report.' });
    }
  });

  app.get(`${base}/reports`, requireAdmin, async (req, res) => {
    try {
      const reports = await dbAll(`
        SELECT r.message_id AS messageId, r.reason, r.reported_at AS reportedAt,
               m.sender_id AS senderId, m.sender_name AS senderName,
               m.recipient_id AS reporterId, m.recipient_name AS reporterName,
               m.message, m.created_at AS sentAt
        FROM direct_message_reports r
        JOIN direct_messages m ON m.id = r.message_id
        WHERE r.status = 'pending'
        ORDER BY r.reported_at, r.message_id
        LIMIT 50
      `);
      return res.json(reports);
    } catch (error) {
      console.error('Failed to load direct message reports:', error);
      return res.status(500).json({ message: 'Could not load reports.' });
    }
  });

  app.patch(`${base}/reports/:messageId`, requireAdmin, validateMessageId, async (req, res) => {
    const { action } = req.body || {};
    if (action !== 'dismiss' && action !== 'remove') {
      return res.status(400).json({ message: 'Choose a valid moderation action.' });
    }

    try {
      const result = await dbRunWithChanges(`
        UPDATE direct_message_reports
        SET status = ?, reviewed_by = ?, reviewed_at = strftime('%s', 'now')
        WHERE message_id = ? AND status = 'pending'
      `, [action === 'remove' ? 'removed' : 'dismissed', req.user.userId, Number(req.params.messageId)]);
      if (!result.changes) return res.status(404).json({ message: 'This report is no longer pending.' });
      return res.json({ success: true });
    } catch (error) {
      console.error('Failed to resolve direct message report:', error);
      return res.status(500).json({ message: 'Could not resolve this report.' });
    }
  });

  function validateRecipient(req, res, next) {
    if (!/^\d{15,25}$/.test(req.params.recipientId) || req.params.recipientId === String(req.user.userId)) {
      return res.status(400).json({ message: 'Choose another member to message.' });
    }
    next();
  }

  const thread = `${base}/:recipientId`;
  app.get(thread, validateRecipient, async (req, res) => {
    const userId = String(req.user.userId);
    const { recipientId } = req.params;
    try {
      const messages = await dbAll(`
        SELECT m.id, m.sender_id AS userID, COALESCE(NULLIF(e.username, ''), m.sender_name) AS username,
               m.message, m.created_at,
               CASE WHEN m.recipient_id = ? AND r.message_id IS NOT NULL THEN 1 ELSE 0 END AS reported
        FROM direct_messages m
        LEFT JOIN economy e ON e.userID = m.sender_id
        LEFT JOIN direct_message_reports r ON r.message_id = m.id
        WHERE ((m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?))
          AND (r.status IS NULL OR r.status <> 'removed')
        ORDER BY m.id DESC
        LIMIT 50
      `, [userId, userId, recipientId, recipientId, userId]);
      return res.json(messages.reverse());
    } catch (error) {
      console.error('Failed to load direct messages:', error);
      return res.status(500).json({ message: 'Could not load messages.' });
    }
  });

  app.post(thread, validateRecipient, async (req, res) => {
    const userId = String(req.user.userId);
    const { recipientId } = req.params;
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message || message.length > 500) {
      return res.status(400).json({ message: 'Enter a message between 1 and 500 characters.' });
    }

    try {
      const recipient = await dbGet('SELECT username FROM economy WHERE userID = ?', [recipientId])
        || findHolder(recipientId);
      if (!recipient) return res.status(404).json({ message: 'That member could not be found.' });

      await dbRun(`
        INSERT INTO direct_messages (sender_id, sender_name, recipient_id, recipient_name, message)
        VALUES (?, ?, ?, ?, ?)
      `, [userId, req.user.username || userId, recipientId, recipient.username || recipientId, message]);
      return res.status(201).json({ success: true });
    } catch (error) {
      console.error('Failed to send direct message:', error);
      return res.status(500).json({ message: 'Could not send your message.' });
    }
  });
}

module.exports = { registerDirectMessages };
