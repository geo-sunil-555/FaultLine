const http = require('node:http');
const path = require('node:path');
const { createOrderStore } = require('./db');

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function renderCheckoutHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Faultline Demo Checkout</title>
  <style>
    :root {
      --bg: #0b1020;
      --panel: #131b31;
      --panel-2: #1a2442;
      --border: #28365f;
      --text: #e8eefc;
      --muted: #93a4cc;
      --accent: #6366f1;
      --accent-hover: #4f46e5;
      --green: #22c55e;
      --red: #ef4444;
      --yellow: #f59e0b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top, #172243 0%, var(--bg) 55%);
      color: var(--text);
      min-height: 100vh;
      padding: 32px 20px;
    }
    .wrap {
      max-width: 960px;
      margin: 0 auto;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 24px;
    }
    @media (max-width: 780px) {
      .wrap { grid-template-columns: 1fr; }
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 24px;
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.35);
    }
    h1, h2 { margin: 0 0 8px; font-weight: 700; }
    h1 { font-size: 22px; }
    h2 { font-size: 17px; }
    p.sub { margin: 0 0 18px; color: var(--muted); font-size: 14px; line-height: 1.5; }
    .modes {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
      margin-bottom: 18px;
    }
    .mode-btn {
      background: var(--panel-2);
      border: 1px solid var(--border);
      color: var(--muted);
      border-radius: 10px;
      padding: 10px 8px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.15s;
    }
    .mode-btn.active {
      border-color: var(--accent);
      color: var(--text);
      background: rgba(99, 102, 241, 0.2);
    }
    .mode-btn.active[data-mode="buggy-double"],
    .mode-btn.active[data-mode="buggy-freeze"] {
      border-color: var(--red);
      background: rgba(239, 68, 68, 0.16);
    }
    .product {
      background: var(--panel-2);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 16px;
    }
    .price { font-size: 24px; font-weight: 800; }
    .meta {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      color: var(--muted);
      margin-bottom: 16px;
      background: rgba(0, 0, 0, 0.25);
      padding: 10px 12px;
      border-radius: 8px;
      word-break: break-all;
    }
    .actions { display: flex; gap: 10px; }
    button.pay {
      flex: 1;
      background: var(--accent);
      color: white;
      border: none;
      border-radius: 10px;
      padding: 14px 18px;
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      transition: background 0.15s, opacity 0.15s;
    }
    button.pay:hover:not(:disabled) { background: var(--accent-hover); }
    button.pay:disabled { opacity: 0.65; cursor: not-allowed; }
    button.secondary {
      background: var(--panel-2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 10px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    button.secondary:hover { border-color: var(--muted); }
    .spinner {
      width: 16px;
      height: 16px;
      border: 2px solid rgba(255,255,255,0.35);
      border-top-color: #fff;
      border-radius: 50%;
      animation: spin 0.7s linear infinite;
      display: none;
    }
    .loading .spinner { display: inline-block; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .status {
      margin-top: 16px;
      padding: 12px 14px;
      border-radius: 10px;
      font-size: 13px;
      line-height: 1.45;
      min-height: 46px;
      background: rgba(255,255,255,0.03);
      border: 1px solid var(--border);
    }
    .status.ok { border-color: var(--green); color: #bbf7d0; background: rgba(34, 197, 94, 0.12); }
    .status.err { border-color: var(--red); color: #fecaca; background: rgba(239, 68, 68, 0.14); }
    .status.warn { border-color: var(--yellow); color: #fde68a; background: rgba(245, 158, 11, 0.12); }
    .header-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 12px;
    }
    .badge {
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 700;
      background: var(--panel-2);
      border: 1px solid var(--border);
    }
    .badge.danger { background: rgba(239,68,68,0.2); border-color: var(--red); color: #fca5a5; }
    .badge.ok { background: rgba(34,197,94,0.18); border-color: var(--green); color: #86efac; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    th, td {
      text-align: left;
      padding: 9px 8px;
      border-bottom: 1px solid var(--border);
    }
    th { color: var(--muted); font-weight: 600; font-size: 12px; }
    td.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--muted); }
    .empty { color: var(--muted); font-size: 13px; padding: 24px 0; text-align: center; }
  </style>
</head>
<body>
  <div class="wrap">
    <section class="card">
      <h1>Demo Checkout</h1>
      <p class="sub">
        Click <strong>Pay $100</strong> while Faultline injects network failures. Compare how a safe idempotent client recovers vs. buggy clients that double-charge or freeze the UI.
      </p>

      <div class="modes" role="tablist">
        <button class="mode-btn" data-mode="safe">Safe Client</button>
        <button class="mode-btn" data-mode="buggy-double">Buggy: No Key</button>
        <button class="mode-btn" data-mode="buggy-freeze">Buggy: Freeze UI</button>
      </div>

      <div class="product">
        <div>
          <div style="font-weight:700;">Faultline Pro Plan</div>
          <div style="font-size:12px;color:var(--muted);">One-time charge • Persisted in SQLite</div>
        </div>
        <div class="price">$100</div>
      </div>

      <div class="meta">
        <div>Mode: <strong id="mode-label">safe</strong></div>
        <div>Checkout Key: <strong id="key-label">—</strong></div>
      </div>

      <div class="actions">
        <button id="pay-btn" class="pay" data-testid="pay-btn">
          <span class="spinner" aria-hidden="true"></span>
          <span id="pay-label">Pay $100</span>
        </button>
        <button id="new-btn" class="secondary" title="Start a fresh checkout intent">New</button>
      </div>

      <div id="status" class="status" data-testid="status">Ready to pay.</div>
    </section>

    <section class="card">
      <div class="header-row">
        <div>
          <h2>Persisted SQLite Orders</h2>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <span id="order-count" class="badge" data-testid="order-count">0 orders</span>
          <button id="clear-btn" class="secondary" data-testid="clear-btn">Clear</button>
        </div>
      </div>
      <p class="sub">Backed by SQLite with a <code>UNIQUE</code> constraint on <code>idempotency_key</code>. Orders survive server restarts.</p>

      <div id="orders-container">
        <div class="empty">No orders yet.</div>
      </div>
    </section>
  </div>

  <script>
    const params = new URLSearchParams(location.search);
    const timeoutMs = Number(params.get('timeout')) || 1200;
    const validModes = ['safe', 'buggy-double', 'buggy-freeze'];
    let mode = validModes.includes(params.get('mode')) ? params.get('mode') : 'safe';
    let checkoutKey = crypto.randomUUID();
    let inFlight = false;

    const payBtn = document.getElementById('pay-btn');
    const payLabel = document.getElementById('pay-label');
    const newBtn = document.getElementById('new-btn');
    const clearBtn = document.getElementById('clear-btn');
    const statusEl = document.getElementById('status');
    const modeLabel = document.getElementById('mode-label');
    const keyLabel = document.getElementById('key-label');
    const orderCountEl = document.getElementById('order-count');
    const ordersContainer = document.getElementById('orders-container');

    function setStatus(text, kind = '') {
      statusEl.textContent = text;
      statusEl.className = 'status' + (kind ? ' ' + kind : '');
    }

    function setLoading(loading, label) {
      inFlight = loading;
      payBtn.disabled = loading;
      payBtn.classList.toggle('loading', loading);
      payLabel.textContent = label || (loading ? 'Processing...' : 'Pay $100');
    }

    function updateModeUI() {
      document.querySelectorAll('.mode-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === mode);
      });
      modeLabel.textContent = mode;
      keyLabel.textContent = mode === 'buggy-double' ? '(none — disabled)' : checkoutKey;
    }

    async function refreshOrders() {
      try {
        const res = await fetch('/orders');
        const data = await res.json();
        orderCountEl.textContent = data.count + (data.count === 1 ? ' order' : ' orders');
        orderCountEl.className = 'badge' + (data.count > 1 ? ' danger' : data.count === 1 ? ' ok' : '');
        if (!data.orders.length) {
          ordersContainer.innerHTML = '<div class="empty">No orders yet.</div>';
          return;
        }
        ordersContainer.innerHTML =
          '<table><thead><tr><th>#</th><th>Amount</th><th>Idempotency Key</th><th>Time</th></tr></thead><tbody>' +
          data.orders
            .map(
              (o) =>
                '<tr><td>#' + o.id + '</td><td>$' + o.amount + '</td><td class="mono">' +
                (o.idempotencyKey ? o.idempotencyKey.slice(0, 14) + '…' : '<em>none</em>') +
                '</td><td class="mono">' + o.createdAt.slice(11) + '</td></tr>'
            )
            .join('') +
          '</tbody></table>';
      } catch {
        // ignore transient refresh failure
      }
    }

    async function sendPay(withKey) {
      const headers = { 'content-type': 'application/json' };
      if (withKey) headers['idempotency-key'] = checkoutKey;
      const res = await fetch('/pay', {
        method: 'POST',
        headers,
        body: JSON.stringify({ item: 'Faultline Pro Plan', amount: 100 }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }

    async function handlePay() {
      if (inFlight && mode === 'safe') return;

      if (mode === 'buggy-freeze') {
        // Intentional UI bug: sets loading state without try/finally, so any error freezes the screen!
        setLoading(true, 'Processing...');
        setStatus('Contacting payment server...', 'warn');
        const order = await sendPay(true);
        setLoading(false, 'Pay $100');
        setStatus('Paid! Order #' + order.id + ' confirmed.', 'ok');
        checkoutKey = crypto.randomUUID();
        updateModeUI();
        await refreshOrders();
        return;
      }

      setLoading(true, 'Processing...');
      const useKey = mode === 'safe';

      try {
        let lastErr;
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            if (attempt > 1) {
              setStatus('Network issue — retrying (' + attempt + '/3)...', 'warn');
            } else {
              setStatus('Sending payment...', '');
            }
            const order = await sendPay(useKey);
            const dedupNote = order.deduplicated ? ' (deduplicated safely!)' : '';
            setStatus('Paid! Order #' + order.id + ' confirmed' + dedupNote, 'ok');
            if (mode === 'safe') {
              checkoutKey = crypto.randomUUID();
              updateModeUI();
            }
            await refreshOrders();
            return;
          } catch (err) {
            lastErr = err;
          }
        }
        setStatus('Payment failed after 3 attempts: ' + (lastErr && lastErr.message || 'network error') + '. You can safely try again.', 'err');
      } finally {
        setLoading(false, 'Pay $100');
        await refreshOrders();
      }
    }

    document.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.mode;
        setLoading(false, 'Pay $100');
        checkoutKey = crypto.randomUUID();
        updateModeUI();
        setStatus('Switched to ' + mode + ' mode.', '');
      });
    });

    newBtn.addEventListener('click', () => {
      checkoutKey = crypto.randomUUID();
      setLoading(false, 'Pay $100');
      updateModeUI();
      setStatus('Started a new checkout with a fresh key.', '');
    });

    clearBtn.addEventListener('click', async () => {
      await fetch('/orders', { method: 'DELETE' });
      checkoutKey = crypto.randomUUID();
      updateModeUI();
      setStatus('Cleared orders.', '');
      await refreshOrders();
    });

    payBtn.addEventListener('click', () => {
      handlePay().catch((err) => {
        // In buggy-freeze mode, the error surfaces as an uncaught promise rejection if not swallowed,
        // leaving the button permanently stuck in Processing...
        console.error('Unhandled checkout error:', err);
      });
    });

    updateModeUI();
    refreshOrders();
  </script>
</body>
</html>`;
}

function createShop(options = {}) {
  const {
    dbPath = ':memory:',
    enforceUnique = true,
    processingDelayMs = 0,
  } = options;

  const store = createOrderStore(dbPath, { enforceUnique });

  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;

    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(renderCheckoutHtml());
    }

    if (req.method === 'GET' && pathname === '/orders') {
      const list = store.list();
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          count: list.length,
          orders: list,
          dbPath: store.dbPath,
          enforceUnique: store.enforceUnique,
        })
      );
    }

    if (req.method === 'DELETE' && pathname === '/orders') {
      store.clear();
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ cleared: true }));
    }

    if (req.method !== 'POST' || pathname !== '/pay') {
      res.writeHead(404);
      return res.end();
    }

    const body = await readJsonBody(req);
    const key =
      req.headers['idempotency-key'] ||
      req.headers['x-idempotency-key'] ||
      null;
    const amount = Number.isFinite(Number(body.amount)) ? Number(body.amount) : 100;
    const item = typeof body.item === 'string' && body.item ? body.item : 'Pro Plan';

    let result;
    if (enforceUnique) {
      if (processingDelayMs > 0) {
        await new Promise((r) => setTimeout(r, processingDelayMs));
      }
      result = store.chargeAtomic({ key, amount, item });
    } else {
      // Naive check-then-insert (vulnerable to concurrent race conditions!)
      const existing = store.findByKey(key);
      if (existing) {
        result = { order: existing, deduplicated: true };
      } else {
        if (processingDelayMs > 0) {
          await new Promise((r) => setTimeout(r, processingDelayMs));
        }
        const order = store.insertUnchecked({ key, amount, item });
        result = { order, deduplicated: false };
      }
    }

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        ...result.order,
        deduplicated: result.deduplicated,
      })
    );
  });

  server.on('close', () => {
    store.close();
  });

  return {
    server,
    store,
    get orders() {
      return store.list();
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { createShop };

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const dbPath = process.env.DB_PATH || path.join(__dirname, 'faultline.db');
  const { server } = createShop({ dbPath });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Faultline Demo Shop listening on http://127.0.0.1:${port}`);
    console.log(`  SQLite DB    : ${dbPath}`);
    console.log(`  Checkout UI  : http://127.0.0.1:${port}/`);
    console.log(`  POST /pay    : create an order (atomic SQLite UNIQUE on idempotency_key)`);
    console.log(`  GET  /orders : inspect persisted orders`);
  });
}
