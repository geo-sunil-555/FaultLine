const { randomUUID } = require('node:crypto');
const { createShop } = require('./shop');
const { createProxy } = require('./chaos-proxy');

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
}

async function pay(url, safe) {
  const key = randomUUID();
  const headers = safe ? { 'idempotency-key': key } : {};

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(1000),
      });
      if (!res.ok) throw new Error('server error');
      return await res.json();
    } catch {
      // Retry on network drop or timeout
    }
  }

  throw new Error('Payment failed after 3 attempts');
}

async function run(fault, safe) {
  const shop = createShop();
  const shopPort = await listen(shop.server);
  const proxy = createProxy(shopPort, fault);
  const proxyPort = await listen(proxy);

  try {
    await pay(`http://127.0.0.1:${proxyPort}/pay`, safe);
    return shop.orders.length;
  } finally {
    await close(proxy);
    await close(shop.server);
  }
}

const faults = ['none', 'lost-request', 'lost-response', 'slow', 'server-error'];

(async () => {
  for (const safe of [false, true]) {
    console.log(
      safe ? '\nSafe client (with idempotency key):' : 'Plain client (no idempotency key):'
    );
    for (const fault of faults) {
      const orders = await run(fault, safe);
      const status = orders === 1 ? 'PASS' : 'FAIL';
      console.log(`  ${status}  ${fault.padEnd(15)} (${orders} order${orders === 1 ? '' : 's'})`);
    }
  }
})();
