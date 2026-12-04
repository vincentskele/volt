const { sendChatPage, ensureChatColumn } = require('./chat-pagination');

const REPORT_CONVERSATION_PAGE_SIZE = 50;

function registerDirectMessages(app, { db, dbAll, dbGet, dbRun, dbRunWithChanges, authenticate, requireAdmin, findHolder }) {
  const schemaReady = new Promise((resolve, reject) => {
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
      CREATE TABLE IF NOT EXISTS direct_message_reads (
        reader_id TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        through_id INTEGER NOT NULL,
        PRIMARY KEY (reader_id, peer_id)
      );
      CREATE TABLE IF NOT EXISTS direct_message_closures (
        owner_id TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        through_id INTEGER NOT NULL,
        PRIMARY KEY (owner_id, peer_id)
      );
      CREATE TABLE IF NOT EXISTS direct_message_reports (
        message_id INTEGER PRIMARY KEY REFERENCES direct_messages(id),
        reason TEXT NOT NULL,
        reported_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dismissed', 'removed')),
        reviewed_by TEXT,
        reviewed_at INTEGER,
        conversation_through_id INTEGER
      );
      CREATE INDEX IF NOT EXISTS direct_message_reports_by_status
        ON direct_message_reports (status, reported_at, message_id);
      CREATE TABLE IF NOT EXISTS direct_message_changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id INTEGER NOT NULL,
        member_low TEXT NOT NULL,
        member_high TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        removed INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS direct_message_changes_by_thread
        ON direct_message_changes (member_low, member_high, id);
      CREATE TRIGGER IF NOT EXISTS record_direct_message_report AFTER INSERT ON direct_message_reports
      BEGIN
        INSERT INTO direct_message_changes (message_id, member_low, member_high, recipient_id, removed)
        SELECT id, MIN(sender_id, recipient_id), MAX(sender_id, recipient_id), recipient_id, NEW.status = 'removed'
        FROM direct_messages WHERE id = NEW.message_id;
      END;
      CREATE TRIGGER IF NOT EXISTS record_direct_message_removal AFTER UPDATE OF status ON direct_message_reports
        WHEN NEW.status = 'removed' AND OLD.status <> 'removed'
      BEGIN
        INSERT INTO direct_message_changes (message_id, member_low, member_high, recipient_id, removed)
        SELECT id, MIN(sender_id, recipient_id), MAX(sender_id, recipient_id), recipient_id, 1
        FROM direct_messages WHERE id = NEW.message_id;
      END;
    `, (error) => {
      if (error) return reject(error);
      resolve();
    });
  }).then(async () => {
    await ensureChatColumn(db, 'direct_message_reports', 'conversation_through_id', 'INTEGER');
    await ensureChatColumn(db, 'direct_messages', 'reply_to', 'INTEGER');
    return true;
  }).catch((error) => {
    console.error('Failed to initialize direct messages:', error);
    return false;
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
        ) AS username,
        (SELECT COUNT(*) FROM direct_messages incoming
         WHERE incoming.sender_id = latest.peer_id AND incoming.recipient_id = ?
           AND incoming.id > COALESCE(reads.through_id, 0)
           AND NOT EXISTS (SELECT 1 FROM direct_message_reports r
             WHERE r.message_id = incoming.id AND r.status = 'removed')) AS unreadCount
        FROM latest
        JOIN direct_messages m ON m.id = latest.message_id
        LEFT JOIN economy e ON e.userID = latest.peer_id
        LEFT JOIN direct_message_reads reads ON reads.reader_id = ? AND reads.peer_id = latest.peer_id
        LEFT JOIN direct_message_closures closed ON closed.owner_id = ? AND closed.peer_id = latest.peer_id
        WHERE latest.message_id > COALESCE(closed.through_id, 0)
        ORDER BY m.id DESC
      `, [userId, userId, userId, userId, userId]);
      return res.json(conversations);
    } catch (error) {
      console.error('Failed to load direct conversations:', error);
      return res.status(500).json({ message: 'Could not load conversations.' });
    }
  });

  app.get(`${base}/members`, async (req, res) => {
    const userId = String(req.user.userId);
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (query.length < 2 || query.length > 100) {
      return res.status(400).json({ message: 'Enter at least 2 characters to find a member.' });
    }

    try {
      const escaped = query.replace(/[\\%_]/g, '\\$&');
      const members = await dbAll(`
        SELECT userID, username FROM economy
        WHERE userID <> ? AND username IS NOT NULL AND username <> ''
          AND (username LIKE ? ESCAPE '\\' COLLATE NOCASE OR userID = ?)
        ORDER BY CASE WHEN username = ? COLLATE NOCASE THEN 0
                      WHEN username LIKE ? ESCAPE '\\' COLLATE NOCASE THEN 1 ELSE 2 END,
                 username COLLATE NOCASE
        LIMIT 12
      `, [userId, `%${escaped}%`, query, query, `${escaped}%`]);
      return res.json(members);
    } catch (error) {
      console.error('Failed to find direct message members:', error);
      return res.status(500).json({ message: 'Could not find members.' });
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
    const shareConversation = req.body?.shareConversation === true;
    if (reason.length > 500) return res.status(400).json({ message: 'Report reasons can be up to 500 characters.' });

    try {
      const result = await dbRunWithChanges(`
        INSERT OR IGNORE INTO direct_message_reports (message_id, reason, conversation_through_id)
        SELECT id, ?, CASE WHEN ? THEN (SELECT MAX(id) FROM direct_messages) END
        FROM direct_messages WHERE id = ? AND recipient_id = ?
      `, [reason, shareConversation ? 1 : 0, messageId, userId]);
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
               m.message, m.created_at AS sentAt,
               r.conversation_through_id IS NOT NULL AS conversationShared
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

  app.get(`${base}/reports/:messageId/conversation`, requireAdmin, validateMessageId, async (req, res) => {
    const { after = '0' } = req.query;
    const cursor = Number(after);
    if (typeof after !== 'string' || !/^\d+$/.test(after) || !Number.isSafeInteger(cursor)) {
      return res.status(400).json({ message: 'Invalid conversation cursor.' });
    }

    try {
      const rows = await dbAll(`
        SELECT m.id, m.sender_id AS senderId, m.sender_name AS senderName,
               m.message, m.created_at AS sentAt,
               COALESCE(other_report.status = 'removed', 0) AS removed
        FROM direct_message_reports r
        JOIN direct_messages reported ON reported.id = r.message_id
        LEFT JOIN direct_messages m ON m.id > ? AND m.id <= r.conversation_through_id
          AND ((m.sender_id = reported.sender_id AND m.recipient_id = reported.recipient_id)
            OR (m.sender_id = reported.recipient_id AND m.recipient_id = reported.sender_id))
        LEFT JOIN direct_message_reports other_report ON other_report.message_id = m.id
        WHERE r.message_id = ? AND r.status = 'pending' AND r.conversation_through_id IS NOT NULL
        ORDER BY m.id
        LIMIT ?
      `, [cursor, Number(req.params.messageId), REPORT_CONVERSATION_PAGE_SIZE + 1]);
      if (!rows.length) return res.status(404).json({ message: 'This report has no shared conversation available.' });
      const messages = rows[0].id === null ? [] : rows.slice(0, REPORT_CONVERSATION_PAGE_SIZE);
      const nextCursor = rows.length > REPORT_CONVERSATION_PAGE_SIZE ? messages.at(-1).id : null;
      return res.json({ messages, nextCursor });
    } catch (error) {
      console.error('Failed to load reported direct conversation:', error);
      return res.status(500).json({ message: 'Could not load the reported conversation.' });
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
  app.delete(thread, validateRecipient, async (req, res) => {
    const userId = String(req.user.userId);
    const { recipientId } = req.params;
    try {
      const result = await dbRunWithChanges(`
        INSERT INTO direct_message_closures (owner_id, peer_id, through_id)
        SELECT ?, ?, MAX(id) FROM direct_messages
        WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)
        HAVING MAX(id) IS NOT NULL
        ON CONFLICT(owner_id, peer_id) DO UPDATE SET through_id = excluded.through_id
      `, [userId, recipientId, userId, recipientId, recipientId, userId]);
      return result.changes ? res.json({ success: true }) : res.status(404).json({ message: 'Conversation unavailable.' });
    } catch (error) {
      console.error('Failed to close direct conversation:', error);
      return res.status(500).json({ message: 'Could not close this conversation.' });
    }
  });

  app.get(thread, validateRecipient, async (req, res) => {
    const userId = String(req.user.userId);
    const { recipientId } = req.params;
    try {
      return await sendChatPage(req, res, {
        dbGet, dbAll, legacyLimit: 50,
        extra: async () => {
          const rows = await dbAll(`
            SELECT reader_id, through_id FROM direct_message_reads
            WHERE (reader_id = ? AND peer_id = ?) OR (reader_id = ? AND peer_id = ?)
          `, [userId, recipientId, recipientId, userId]);
          return {
            readThrough: rows.find((row) => row.reader_id === userId)?.through_id ?? 0,
            peerReadThrough: rows.find((row) => row.reader_id === recipientId)?.through_id ?? 0,
          };
        },
        messages: (filter, direction, params) => dbAll(`
        SELECT m.id, m.sender_id AS userID, COALESCE(NULLIF(e.username, ''), m.sender_name) AS username,
               m.message, m.created_at, m.reply_to AS replyTo,
               CASE WHEN pr.status IS NOT 'removed' THEN substr(p.message, 1, 120) END AS replyMessage,
               CASE WHEN pr.status IS NOT 'removed' THEN p.sender_name END AS replyAuthor,
               CASE WHEN m.recipient_id = ? AND r.message_id IS NOT NULL THEN 1 ELSE 0 END AS reported
        FROM direct_messages m
        LEFT JOIN economy e ON e.userID = m.sender_id
        LEFT JOIN direct_message_reports r ON r.message_id = m.id
        LEFT JOIN direct_messages p ON p.id = m.reply_to
          AND ((p.sender_id = m.sender_id AND p.recipient_id = m.recipient_id)
            OR (p.sender_id = m.recipient_id AND p.recipient_id = m.sender_id))
        LEFT JOIN direct_message_reports pr ON pr.message_id = p.id
        WHERE ((m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?))
          AND (r.status IS NULL OR r.status <> 'removed')
          ${filter}
        ORDER BY m.id ${direction}
        LIMIT ?
      `, [userId, userId, recipientId, recipientId, userId, ...params]),
        changes: {
          latest: `
            SELECT COALESCE(MAX(id), 0) AS id FROM direct_message_changes
            WHERE member_low = ? AND member_high = ? AND (removed = 1 OR recipient_id = ?)
          `,
          sql: `
            SELECT id, message_id AS messageId, removed FROM direct_message_changes
            WHERE member_low = ? AND member_high = ? AND (removed = 1 OR recipient_id = ?) AND id > ?
            ORDER BY id LIMIT ?
          `,
          params: [...[userId, recipientId].sort(), userId],
        },
      });
    } catch (error) {
      console.error('Failed to load direct messages:', error);
      return res.status(500).json({ message: 'Could not load messages.' });
    }
  });

  app.post(`${thread}/read`, validateRecipient, async (req, res) => {
    const userId = String(req.user.userId);
    const { recipientId } = req.params;
    const { throughId } = req.body || {};
    if (!Number.isSafeInteger(throughId) || throughId < 1) {
      return res.status(400).json({ message: 'Invalid read position.' });
    }
    try {
      const result = await dbRunWithChanges(`
        INSERT INTO direct_message_reads (reader_id, peer_id, through_id)
        SELECT ?, ?, m.id FROM direct_messages m
        WHERE m.id = ? AND ((m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?))
        ON CONFLICT(reader_id, peer_id) DO UPDATE SET through_id = MAX(through_id, excluded.through_id)
      `, [userId, recipientId, throughId, userId, recipientId, recipientId, userId]);
      return result.changes ? res.json({ success: true }) : res.status(404).json({ message: 'Message unavailable.' });
    } catch (error) {
      console.error('Failed to mark direct messages as read:', error);
      return res.status(500).json({ message: 'Could not mark messages as read.' });
    }
  });

  app.post(thread, validateRecipient, async (req, res) => {
    const userId = String(req.user.userId);
    const { recipientId } = req.params;
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const replyTo = req.body?.replyTo ?? null;
    if (replyTo !== null && (!Number.isSafeInteger(replyTo) || replyTo < 1)) {
      return res.status(400).json({ message: 'Invalid reply target.' });
    }
    if (!message || message.length > 500) {
      return res.status(400).json({ message: 'Enter a message between 1 and 500 characters.' });
    }

    try {
      const recipient = await dbGet('SELECT username FROM economy WHERE userID = ?', [recipientId])
        || findHolder(recipientId);
      if (!recipient) return res.status(404).json({ message: 'That member could not be found.' });

      const result = await dbRunWithChanges(`
        INSERT INTO direct_messages (sender_id, sender_name, recipient_id, recipient_name, message, reply_to)
        SELECT ?, ?, ?, ?, ?, ?
        WHERE ? IS NULL OR EXISTS (
          SELECT 1 FROM direct_messages p LEFT JOIN direct_message_reports r ON r.message_id = p.id
          WHERE p.id = ? AND ((p.sender_id = ? AND p.recipient_id = ?) OR (p.sender_id = ? AND p.recipient_id = ?))
            AND r.status IS NOT 'removed'
        )
      `, [userId, req.user.username || userId, recipientId, recipient.username || recipientId, message, replyTo,
        replyTo, replyTo, userId, recipientId, recipientId, userId]);
      if (!result.changes) return res.status(404).json({ message: 'The message you are replying to is unavailable.' });
      await dbRun('DELETE FROM direct_message_closures WHERE owner_id = ? AND peer_id = ?', [userId, recipientId]);
      return res.status(201).json({ success: true });
    } catch (error) {
      console.error('Failed to send direct message:', error);
      return res.status(500).json({ message: 'Could not send your message.' });
    }
  });
}

module.exports = { registerDirectMessages };
