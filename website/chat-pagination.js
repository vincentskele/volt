const CHAT_PAGE_SIZE = 50;

function readChatPage(query) {
  const { before, after, changesSince } = query;
  const validCursor = (value) => value === undefined ||
    (typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)));

  if (![before, after, changesSince].every(validCursor) ||
      (before !== undefined && (after !== undefined || Number(before) === 0)) ||
      (changesSince !== undefined && after === undefined)) {
    return null;
  }

  return {
    before: before === undefined ? null : Number(before),
    after: after === undefined ? null : Number(after),
    changesSince: changesSince === undefined ? null : Number(changesSince),
  };
}

async function sendChatPage(req, res, { dbGet, dbAll, messages, changes, legacyLimit, extra }) {
  const page = readChatPage(req.query);
  if (!page) return res.status(400).json({ message: 'Invalid chat cursor.' });
  const search = req.query.q;
  if (search !== undefined && (typeof search !== 'string' || !search.trim() ||
      search.length > 200 || page.after !== null)) {
    return res.status(400).json({ message: 'Enter a search of up to 200 characters.' });
  }

  const paged = req.query.page === '1' || page.before !== null || page.after !== null || search !== undefined;
  if (!paged) {
    const rows = await messages('', 'DESC', [legacyLimit]);
    return res.json(rows.reverse());
  }

  let changeCursor = page.changesSince;
  if (search === undefined && page.before === null && page.after === null) {
    // Read the change cursor before the initial messages so concurrent moderation
    // can still be picked up by the next refresh.
    const row = await dbGet(changes.latest, changes.params);
    changeCursor = row.id;
  }

  const forward = page.after !== null;
  const filter = forward ? 'AND m.id > ?' : 'AND m.id < ?';
  const direction = forward ? 'ASC' : 'DESC';
  const cursor = forward ? page.after : page.before;
  const conditions = cursor === null ? '' : filter;
  const params = cursor === null ? [] : [cursor];
  const rows = await messages(conditions + (search === undefined ? '' : ' AND instr(lower(m.message), lower(?)) > 0'),
    direction, [...params, ...(search === undefined ? [] : [search.trim()]), CHAT_PAGE_SIZE + 1]);
  const batch = rows.slice(0, CHAT_PAGE_SIZE);

  let updates = [];
  let hasMoreChanges = false;
  if (page.changesSince !== null) {
    const rows = await dbAll(changes.sql, [...changes.params, page.changesSince, CHAT_PAGE_SIZE + 1]);
    updates = rows.slice(0, CHAT_PAGE_SIZE);
    hasMoreChanges = rows.length > CHAT_PAGE_SIZE;
    changeCursor = updates.at(-1)?.id ?? changeCursor;
  }

  res.set('Cache-Control', 'no-store');
  return res.json({
    ...(extra ? await extra() : {}),
    messages: forward ? batch : batch.reverse(),
    hasMore: rows.length > CHAT_PAGE_SIZE,
    updates: updates.map(({ messageId, removed }) => ({ messageId, removed: Boolean(removed) })),
    changeCursor,
    hasMoreChanges,
  });
}

async function ensureChatColumn(db, table, column, declaration) {
  const { promisify } = require('node:util');
  const get = promisify(db.get).bind(db);
  const run = promisify(db.run).bind(db);
  const exists = () => get(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`, [column]);
  if (await exists()) return;
  try {
    await run(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`);
  } catch (error) {
    if (!(await exists())) throw error;
  }
}

module.exports = { sendChatPage, ensureChatColumn };
