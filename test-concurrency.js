const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createShop } = require('./shop');

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function testPersistenceAcrossRestarts() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'faultline-db-'));
  const dbPath = path.join(tmpDir, 'orders.db');
  const key = randomUUID();

  try {
    // 1. Start shop, create 1 order, shut down completely
    const shop1 = createShop({ dbPath, enforceUnique: true });
    const port1 = await listen(shop1.server);
    const res1 = await fetch(`http://127.0.0.1:${port1}/pay`, {
      method: 'POST',
      headers: { 'idempotency-key': key },
    });
    const order1 = await res1.json();
    assert.equal(res1.status, 200);
    assert.equal(order1.id, 1);
    assert.equal(order1.deduplicated, false);
    await shop1.close();

    // 2. Restart a brand new shop against the same SQLite file
    const shop2 = createShop({ dbPath, enforceUnique: true });
    const port2 = await listen(shop2.server);
    assert.equal(shop2.orders.length, 1, 'Order must survive server restart');

    // 3. Re-send the exact same idempotency key after restart
    const res2 = await fetch(`http://127.0.0.1:${port2}/pay`, {
      method: 'POST',
      headers: { 'idempotency-key': key },
    });
    const order2 = await res2.json();
    assert.equal(order2.id, order1.id);
    assert.equal(order2.deduplicated, true);
    assert.equal(shop2.orders.length, 1, 'Restarted server must still deduplicate key');
    await shop2.close();

    console.log('  PASS  persistence-across-restart (1 order survived & deduplicated)');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testConcurrencyRace() {
  const CONCURRENCY = 10;

  // A. Naive check-then-insert WITHOUT DB UNIQUE constraint
  {
    const shop = createShop({
      dbPath: ':memory:',
      enforceUnique: false,
      processingDelayMs: 40,
    });
    const port = await listen(shop.server);
    const key = randomUUID();

    try {
      await Promise.all(
        Array.from({ length: CONCURRENCY }, () =>
          fetch(`http://127.0.0.1:${port}/pay`, {
            method: 'POST',
            headers: { 'idempotency-key': key },
          })
        )
      );
      const count = shop.orders.length;
      assert.ok(count > 1, `Expected naive race to create duplicates, got ${count}`);
      console.log(
        `  DETECTED  naive check-then-insert (${CONCURRENCY} parallel requests -> ${count} duplicate orders)`
      );
    } finally {
      await shop.close();
    }
  }

  // B. Atomic SQLite UNIQUE constraint
  {
    const shop = createShop({
      dbPath: ':memory:',
      enforceUnique: true,
      processingDelayMs: 40,
    });
    const port = await listen(shop.server);
    const key = randomUUID();

    try {
      const responses = await Promise.all(
        Array.from({ length: CONCURRENCY }, () =>
          fetch(`http://127.0.0.1:${port}/pay`, {
            method: 'POST',
            headers: { 'idempotency-key': key },
          }).then((r) => r.json())
        )
      );
      const count = shop.orders.length;
      assert.equal(count, 1, `Expected strictly 1 order with UNIQUE constraint, got ${count}`);
      const ids = new Set(responses.map((r) => r.id));
      assert.equal(ids.size, 1, 'All parallel callers should receive the exact same order ID');
      console.log(
        `  PASS      sqlite UNIQUE constraint (${CONCURRENCY} parallel requests -> 1 order, all got #${responses[0].id})`
      );
    } finally {
      await shop.close();
    }
  }
}

(async () => {
  console.log('SQLite Persistence & Concurrency Race Tests:');
  await testPersistenceAcrossRestarts();
  await testConcurrencyRace();
})();
