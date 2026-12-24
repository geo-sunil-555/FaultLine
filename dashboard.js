const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { createShop } = require('./shop');
const { createProxy, FAULTS } = require('./chaos-proxy');

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
}

async function runBuiltInAudit() {
  async function pay(url, safe) {
    const key = randomUUID();
    const headers = safe ? { 'idempotency-key': key } : {};
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers,
          signal: AbortSignal.timeout(800),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch {
        // retry
      }
    }
    throw new Error('Payment failed after 3 attempts');
  }

  const matrix = [];
  for (const safe of [false, true]) {
    for (const fault of FAULTS) {
      const shop = createShop({ dbPath: ':memory:', enforceUnique: true });
      const shopPort = await listen(shop.server);
      const proxy = createProxy({
        target: `http://127.0.0.1:${shopPort}`,
        fault,
        delay: 1100,
      });
      const proxyPort = await listen(proxy);
      try {
        await pay(`http://127.0.0.1:${proxyPort}/pay`, safe);
        const orders = shop.orders.length;
        matrix.push({
          client: safe ? 'safe' : 'plain',
          fault,
          orders,
          pass: orders === 1,
        });
      } finally {
        await closeServer(proxy);
        await shop.close();
      }
    }
  }

  // Concurrency race audit (10 simultaneous requests with identical key)
  const race = [];
  for (const enforceUnique of [false, true]) {
    const shop = createShop({
      dbPath: ':memory:',
      enforceUnique,
      processingDelayMs: 30,
    });
    const shopPort = await listen(shop.server);
    const sharedKey = randomUUID();
    try {
      await Promise.all(
        Array.from({ length: 10 }, () =>
          fetch(`http://127.0.0.1:${shopPort}/pay`, {
            method: 'POST',
            headers: { 'idempotency-key': sharedKey },
          })
        )
      );
      const orders = shop.orders.length;
      race.push({
        mode: enforceUnique ? 'sqlite-unique' : 'naive-check',
        concurrentRequests: 10,
        orders,
        pass: orders === 1,
      });
    } finally {
      await shop.close();
    }
  }

  return { matrix, race, ranAt: new Date().toISOString() };
}

function renderDashboardHtml(proxyPort, demoShopPort) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Faultline — Mission Control</title>
  <style>
    :root {
      --bg: #090d1a;
      --panel: #11182c;
      --panel-2: #18223d;
      --border: #25345c;
      --text: #e9effd;
      --muted: #8fa2cc;
      --accent: #7c3aed;
      --accent-2: #6366f1;
      --green: #22c55e;
      --red: #ef4444;
      --yellow: #f59e0b;
      --cyan: #22d3ee;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top right, #1b1742 0%, var(--bg) 52%);
      color: var(--text);
      min-height: 100vh;
    }
    header {
      padding: 18px 28px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 14px;
      background: rgba(9, 13, 26, 0.85);
      backdrop-filter: blur(8px);
      position: sticky;
      top: 0;
      z-index: 10;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--green);
      box-shadow: 0 0 12px var(--green);
    }
    .brand h1 { margin: 0; font-size: 18px; letter-spacing: 0.2px; }
    .brand span { color: var(--muted); font-size: 13px; }
    .links { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 7px 12px;
      border-radius: 8px;
      background: var(--panel-2);
      border: 1px solid var(--border);
      color: var(--text);
      font-size: 12px;
      font-weight: 600;
      text-decoration: none;
    }
    .pill:hover { border-color: var(--cyan); }
    main {
      max-width: 1260px;
      margin: 0 auto;
      padding: 24px 28px 40px;
      display: grid;
      grid-template-columns: 420px 1fr;
      gap: 22px;
    }
    @media (max-width: 980px) { main { grid-template-columns: 1fr; } }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 20px;
    }
    .card h2 { margin: 0 0 14px; font-size: 15px; text-transform: uppercase; letter-spacing: 0.7px; color: var(--muted); }
    .fault-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 8px;
      margin-bottom: 18px;
    }
    .fault-btn {
      text-align: left;
      background: var(--panel-2);
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 10px;
      padding: 11px 14px;
      cursor: pointer;
      display: flex;
      justify-content: space-between;
      align-items: center;
      transition: all 0.15s;
    }
    .fault-btn:hover { border-color: var(--accent-2); }
    .fault-btn.active {
      border-color: var(--yellow);
      background: rgba(245, 158, 11, 0.14);
    }
    .fault-btn.active[data-fault="none"] {
      border-color: var(--green);
      background: rgba(34, 197, 94, 0.14);
    }
    .fault-name { font-weight: 700; font-size: 14px; }
    .fault-desc { font-size: 11px; color: var(--muted); margin-top: 2px; }
    .tag {
      font-size: 10px;
      font-weight: 700;
      padding: 3px 7px;
      border-radius: 999px;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .tag.danger { background: rgba(239,68,68,0.2); color: #fca5a5; }
    .tag.safe { background: rgba(34,197,94,0.18); color: #86efac; }
    .form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .field { display: flex; flex-direction: column; gap: 5px; margin-bottom: 10px; }
    .field.full { grid-column: 1 / -1; }
    label { font-size: 11px; font-weight: 600; color: var(--muted); text-transform: uppercase; }
    input {
      background: #0b1122;
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 8px;
      padding: 9px 10px;
      font-size: 13px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    input:focus { outline: none; border-color: var(--accent-2); }
    .btn-row { display: flex; gap: 8px; margin-top: 6px; }
    button.primary {
      flex: 1;
      background: var(--accent-2);
      border: none;
      color: #fff;
      border-radius: 9px;
      padding: 10px 14px;
      font-weight: 700;
      font-size: 13px;
      cursor: pointer;
    }
    button.primary:hover { background: var(--accent); }
    button.ghost {
      background: var(--panel-2);
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 9px;
      padding: 10px 14px;
      font-weight: 600;
      font-size: 13px;
      cursor: pointer;
    }
    button.ghost:hover { border-color: var(--muted); }
    .stats {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 12px;
      margin-bottom: 18px;
    }
    .stat {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px 16px;
    }
    .stat .k { font-size: 11px; color: var(--muted); text-transform: uppercase; font-weight: 600; }
    .stat .v { font-size: 24px; font-weight: 800; margin-top: 4px; }
    .stat .v.red { color: #f87171; }
    .stat .v.yellow { color: #fbbf24; }
    .stat .v.green { color: #4ade80; }
    .log-list {
      max-height: 460px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
    }
    .log-item {
      background: #0c1224;
      border: 1px solid var(--border);
      border-left: 3px solid var(--muted);
      border-radius: 8px;
      padding: 10px 12px;
    }
    .log-item.fault { border-left-color: var(--red); }
    .log-item.forward { border-left-color: var(--green); }
    .log-item.warn { border-left-color: var(--yellow); }
    .log-item.bypass { opacity: 0.65; }
    .log-top { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .log-note { margin-top: 6px; padding: 6px 8px; border-radius: 6px; font-family: -apple-system, sans-serif; font-size: 12px; }
    .log-note.warn { background: rgba(245, 158, 11, 0.14); color: #fde68a; }
    .log-note.ok { background: rgba(34, 197, 94, 0.14); color: #bbf7d0; }
    .audit-grid {
      margin-top: 14px;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
    }
    @media (max-width: 720px) { .audit-grid { grid-template-columns: 1fr; } }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border); }
    th { color: var(--muted); font-size: 11px; }
    .pass { color: #4ade80; font-weight: 700; }
    .fail { color: #f87171; font-weight: 700; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <div class="dot"></div>
      <div>
        <h1>Faultline Mission Control</h1>
        <span>Live Chaos Proxy • Idempotency &amp; Failure Injection</span>
      </div>
    </div>
    <div class="links">
      <a class="pill" href="http://127.0.0.1:${proxyPort}/" target="_blank">Open App via Proxy (:${proxyPort}) ↗</a>
      ${demoShopPort ? `<a class="pill" href="http://127.0.0.1:${demoShopPort}/orders" target="_blank">Raw SQLite Orders (:${demoShopPort}) ↗</a>` : ''}
    </div>
  </header>

  <main>
    <section class="card">
      <h2>1. Select Fault</h2>
      <div class="fault-grid" id="fault-grid">
        <button class="fault-btn" data-fault="none">
          <div><div class="fault-name">none</div><div class="fault-desc">Pass all traffic through normally</div></div>
          <span class="tag safe">Healthy</span>
        </button>
        <button class="fault-btn" data-fault="lost-request">
          <div><div class="fault-name">lost-request</div><div class="fault-desc">Drop connection before reaching server</div></div>
          <span class="tag safe">Pre-commit</span>
        </button>
        <button class="fault-btn" data-fault="lost-response">
          <div><div class="fault-name">lost-response</div><div class="fault-desc">Server charges, then connection drops</div></div>
          <span class="tag danger">Post-commit</span>
        </button>
        <button class="fault-btn" data-fault="slow">
          <div><div class="fault-name">slow</div><div class="fault-desc">Server charges, proxy holds reply until timeout</div></div>
          <span class="tag danger">Post-commit</span>
        </button>
        <button class="fault-btn" data-fault="server-error">
          <div><div class="fault-name">server-error</div><div class="fault-desc">Server charges, proxy returns HTTP 5xx</div></div>
          <span class="tag danger">Post-commit</span>
        </button>
      </div>

      <h2>2. Proxy Target &amp; Rules</h2>
      <div class="form-grid">
        <div class="field full">
          <label>Target URL (any HTTP/HTTPS app)</label>
          <input id="inp-target" type="text" placeholder="http://127.0.0.1:3000" />
        </div>
        <div class="field full">
          <label>Route Match</label>
          <input id="inp-match" type="text" placeholder="POST /pay" />
        </div>
        <div class="field">
          <label>Slow Delay (ms)</label>
          <input id="inp-delay" type="number" min="0" />
        </div>
        <div class="field">
          <label>Error HTTP Status</label>
          <input id="inp-status" type="number" min="400" max="599" />
        </div>
        <div class="field full">
          <label>Fault Hits ("1", "2", or "all")</label>
          <input id="inp-hits" type="text" />
        </div>
      </div>

      <div class="btn-row">
        <button class="primary" id="apply-btn">Apply Config</button>
        <button class="ghost" id="reset-btn">Reset Counter</button>
      </div>
      <div id="cfg-msg" style="margin-top:8px;font-size:12px;color:var(--muted);min-height:16px;"></div>
    </section>

    <div>
      <div class="stats">
        <div class="stat"><div class="k">Matched / Hits</div><div class="v" id="st-counter">0 / 1</div></div>
        <div class="stat"><div class="k">Faults Injected</div><div class="v red" id="st-faults">0</div></div>
        <div class="stat"><div class="k">Duplicate Risks</div><div class="v yellow" id="st-warns">0</div></div>
        <div class="stat"><div class="k">Safe Retries</div><div class="v green" id="st-safe">0</div></div>
      </div>

      <section class="card" style="margin-bottom:20px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <h2 style="margin:0;">Live Traffic &amp; Idempotency Inspector</h2>
          <button class="ghost" id="clear-btn" style="padding:6px 10px;font-size:12px;">Clear Log</button>
        </div>
        <div class="log-list" id="log-list">
          <div style="color:var(--muted);padding:20px;text-align:center;">Waiting for requests on http://127.0.0.1:${proxyPort}…</div>
        </div>
      </section>

      <section class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
          <div>
            <h2 style="margin:0 0 4px;">Automated Audit Suite</h2>
            <div style="font-size:12px;color:var(--muted);">Runs all 5 network faults (plain vs safe) + 10x concurrent race test (naive vs SQLite UNIQUE).</div>
          </div>
          <button class="primary" id="audit-btn" style="flex:0 0 auto;">Run Full Audit</button>
        </div>
        <div id="audit-out"></div>
      </section>
    </div>
  </main>

  <script>
    let currentState = null;
    const logList = document.getElementById('log-list');
    const cfgMsg = document.getElementById('cfg-msg');

    function renderState(s) {
      currentState = s;
      document.querySelectorAll('.fault-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.fault === s.fault);
      });
      document.getElementById('inp-target').value = s.target;
      document.getElementById('inp-match').value = s.match;
      document.getElementById('inp-delay').value = s.delay;
      document.getElementById('inp-status').value = s.status;
      document.getElementById('inp-hits').value = s.hits;

      document.getElementById('st-counter').textContent = s.count + ' / ' + s.hits;
      document.getElementById('st-faults').textContent = s.stats.faultsInjected;
      document.getElementById('st-warns').textContent = s.stats.warnings;
      document.getElementById('st-safe').textContent = s.stats.safeRetries;
    }

    function renderEventHtml(ev) {
      if (['config', 'reset', 'clear'].includes(ev.action)) return '';
      const time = (ev.timestamp || '').slice(11, 19);
      const cls =
        ev.verdict === 'duplicate-risk' ? 'warn'
        : ev.action === 'fault' || ev.action === 'upstream-error' ? 'fault'
        : ev.action === 'forward' ? 'forward'
        : 'bypass';

      const badge =
        ev.action === 'fault' ? '[FAULT: ' + ev.fault + ']'
        : ev.action === 'upstream-error' ? '[502 ERROR]'
        : ev.action === 'bypass' ? '[PASS-THROUGH ' + (ev.upstreamStatus || '') + ']'
        : '[FORWARD ' + (ev.upstreamStatus || '') + ']';

      const keyStr = ev.idempotencyKey ? ' • key=' + ev.idempotencyKey : '';
      const detail = ev.detail ? ' — ' + ev.detail : '';
      const noteHtml = ev.note
        ? '<div class="log-note ' + (ev.verdict === 'idempotent-retry' ? 'ok' : 'warn') + '">' +
          (ev.verdict === 'idempotent-retry' ? '✓ ' : '⚠ ') + ev.note + '</div>'
        : '';

      return (
        '<div class="log-item ' + cls + '">' +
          '<div class="log-top">' +
            '<span><strong>' + badge + '</strong> #' + ev.reqId + ' ' + ev.method + ' ' + ev.url + keyStr + '</span>' +
            '<span style="color:var(--muted)">' + time + ' (' + (ev.durationMs ?? 0) + 'ms)</span>' +
          '</div>' +
          (detail ? '<div style="color:var(--muted);margin-top:3px;">' + detail + '</div>' : '') +
          noteHtml +
        '</div>'
      );
    }

    let renderedCount = 0;
    function appendEvent(ev) {
      const html = renderEventHtml(ev);
      if (!html) return;
      if (renderedCount === 0) logList.innerHTML = '';
      renderedCount++;
      logList.insertAdjacentHTML('afterbegin', html);
    }

    async function loadInitial() {
      const res = await fetch('/api/state');
      const data = await res.json();
      renderState(data);
      logList.innerHTML = '';
      renderedCount = 0;
      for (const ev of data.events) appendEvent(ev);
      if (renderedCount === 0) {
        logList.innerHTML = '<div style="color:var(--muted);padding:20px;text-align:center;">Waiting for requests on http://127.0.0.1:${proxyPort}…</div>';
      }
    }

    async function sendConfig(patch) {
      cfgMsg.textContent = '';
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) {
        cfgMsg.style.color = '#f87171';
        cfgMsg.textContent = data.error || 'Failed to update config';
        return;
      }
      renderState(data);
      cfgMsg.style.color = '#4ade80';
      cfgMsg.textContent = 'Updated! Next matching request triggers "' + data.fault + '".';
    }

    document.querySelectorAll('.fault-btn').forEach((btn) => {
      btn.addEventListener('click', () => sendConfig({ fault: btn.dataset.fault }));
    });

    document.getElementById('apply-btn').addEventListener('click', () => {
      sendConfig({
        target: document.getElementById('inp-target').value.trim(),
        match: document.getElementById('inp-match').value.trim() || '*',
        delay: Number(document.getElementById('inp-delay').value),
        status: Number(document.getElementById('inp-status').value),
        hits: document.getElementById('inp-hits').value.trim(),
      });
    });

    document.getElementById('reset-btn').addEventListener('click', async () => {
      const res = await fetch('/api/reset', { method: 'POST' });
      renderState(await res.json());
      cfgMsg.style.color = '#4ade80';
      cfgMsg.textContent = 'Counter reset to 0.';
    });

    document.getElementById('clear-btn').addEventListener('click', async () => {
      await fetch('/api/clear-logs', { method: 'POST' });
      renderedCount = 0;
      logList.innerHTML = '<div style="color:var(--muted);padding:20px;text-align:center;">Log cleared.</div>';
    });

    document.getElementById('audit-btn').addEventListener('click', async () => {
      const btn = document.getElementById('audit-btn');
      const out = document.getElementById('audit-out');
      btn.disabled = true;
      btn.textContent = 'Running Audit…';
      out.innerHTML = '<div style="margin-top:12px;color:var(--muted);font-size:13px;">Running 10 fault scenarios + 10x concurrent race tests…</div>';
      try {
        const res = await fetch('/api/audit', { method: 'POST' });
        const data = await res.json();
        const matrixRows = data.matrix
          .map(
            (r) =>
              '<tr><td>' + r.client + '</td><td>' + r.fault + '</td><td>' + r.orders +
              '</td><td class="' + (r.pass ? 'pass' : 'fail') + '">' + (r.pass ? 'PASS' : 'FAIL') + '</td></tr>'
          )
          .join('');
        const raceRows = data.race
          .map(
            (r) =>
              '<tr><td>' + r.mode + '</td><td>' + r.concurrentRequests + ' parallel</td><td>' + r.orders +
              '</td><td class="' + (r.pass ? 'pass' : 'fail') + '">' + (r.pass ? 'PASS' : 'FAIL') + '</td></tr>'
          )
          .join('');
        out.innerHTML =
          '<div class="audit-grid">' +
            '<div><div style="font-size:12px;font-weight:700;margin-bottom:6px;">Network Fault Matrix</div>' +
            '<table><thead><tr><th>Client</th><th>Fault</th><th>Orders</th><th>Result</th></tr></thead><tbody>' + matrixRows + '</tbody></table></div>' +
            '<div><div style="font-size:12px;font-weight:700;margin-bottom:6px;">Concurrency Race Audit</div>' +
            '<table><thead><tr><th>DB Strategy</th><th>Load</th><th>Orders</th><th>Result</th></tr></thead><tbody>' + raceRows + '</tbody></table></div>' +
          '</div>';
      } finally {
        btn.disabled = false;
        btn.textContent = 'Run Full Audit';
      }
    });

    const es = new EventSource('/api/events');
    es.onmessage = (msg) => {
      const payload = JSON.parse(msg.data);
      if (payload.state) renderState(payload.state);
      if (payload.event) {
        if (payload.event.action === 'clear') {
          renderedCount = 0;
          logList.innerHTML = '<div style="color:var(--muted);padding:20px;text-align:center;">Log cleared.</div>';
        } else {
          appendEvent(payload.event);
        }
      }
    };

    loadInitial();
  </script>
</body>
</html>`;
}

function createDashboard({ proxy, proxyPort, demoShopPort = null }) {
  const sseClients = new Set();

  const unsubscribe = proxy.faultline.subscribe((event) => {
    const payload = JSON.stringify({
      event,
      state: proxy.faultline.getState(),
    });
    for (const res of sseClients) {
      res.write(`data: ${payload}\n\n`);
    }
  });

  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;

    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(renderDashboardHtml(proxyPort, demoShopPort));
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          proxyPort,
          demoShopPort,
          ...proxy.faultline.getState(),
          events: proxy.faultline.getEvents(),
        })
      );
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify({ state: proxy.faultline.getState() })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/config') {
      const body = await readBody(req);
      try {
        const state = proxy.faultline.setConfig(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(state));
      } catch (err) {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    if (req.method === 'POST' && pathname === '/api/reset') {
      const state = proxy.faultline.reset();
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(state));
    }

    if (req.method === 'POST' && pathname === '/api/clear-logs') {
      proxy.faultline.clearEvents();
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }

    if (req.method === 'POST' && pathname === '/api/audit') {
      try {
        const result = await runBuiltInAudit();
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    res.writeHead(404);
    res.end();
  });

  server.on('close', () => {
    unsubscribe();
    for (const client of sseClients) client.end();
    sseClients.clear();
  });

  return server;
}

module.exports = { createDashboard, runBuiltInAudit };
