const { DatabaseSync } = require('node:sqlite');

function createOrderStore(dbPath = ':memory:', options = {}) {
  const { enforceUnique = true } = options;
  const db = new DatabaseSync(dbPath);

  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA busy_timeout = 5000;');
  }

  const keyColumn = enforceUnique ? 'idempotency_key TEXT UNIQUE' : 'idempotency_key TEXT';
  db.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ${keyColumn},
      amount INTEGER NOT NULL DEFAULT 100,
      item TEXT NOT NULL DEFAULT 'Pro Plan',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const insertAtomicStmt = enforceUnique
    ? db.prepare(`
        INSERT INTO orders (idempotency_key, amount, item)
        VALUES (?, ?, ?)
        ON CONFLICT(idempotency_key) DO NOTHING
      `)
    : null;

  const insertPlainStmt = db.prepare(`
    INSERT INTO orders (idempotency_key, amount, item)
    VALUES (?, ?, ?)
  `);

  const selectByKeyStmt = db.prepare(`
    SELECT id, idempotency_key AS idempotencyKey, amount, item, created_at AS createdAt
    FROM orders
    WHERE idempotency_key = ?
    ORDER BY id ASC
    LIMIT 1
  `);

  const selectByIdStmt = db.prepare(`
    SELECT id, idempotency_key AS idempotencyKey, amount, item, created_at AS createdAt
    FROM orders
    WHERE id = ?
  `);

  const listStmt = db.prepare(`
    SELECT id, idempotency_key AS idempotencyKey, amount, item, created_at AS createdAt
    FROM orders
    ORDER BY id ASC
  `);

  const countStmt = db.prepare('SELECT COUNT(*) AS count FROM orders');

  function chargeAtomic({ key = null, amount = 100, item = 'Pro Plan' } = {}) {
    if (key && insertAtomicStmt) {
      const result = insertAtomicStmt.run(key, amount, item);
      const order = selectByKeyStmt.get(key);
      return { order, deduplicated: result.changes === 0 };
    }

    const result = insertPlainStmt.run(key || null, amount, item);
    const order = selectByIdStmt.get(Number(result.lastInsertRowid));
    return { order, deduplicated: false };
  }

  function findByKey(key) {
    if (!key) return null;
    return selectByKeyStmt.get(key) || null;
  }

  function insertUnchecked({ key = null, amount = 100, item = 'Pro Plan' } = {}) {
    const result = insertPlainStmt.run(key || null, amount, item);
    return selectByIdStmt.get(Number(result.lastInsertRowid));
  }

  function list() {
    return listStmt.all();
  }

  function count() {
    return countStmt.get().count;
  }

  function clear() {
    db.exec('DELETE FROM orders;');
    try {
      db.exec("DELETE FROM sqlite_sequence WHERE name = 'orders';");
    } catch {
      // sqlite_sequence may not exist if no rows were ever inserted
    }
  }

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    db.close();
  }

  return {
    dbPath,
    enforceUnique,
    chargeAtomic,
    findByKey,
    insertUnchecked,
    list,
    count,
    clear,
    close,
  };
}

module.exports = { createOrderStore };
