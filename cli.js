#!/usr/bin/env node
const path = require('node:path');
const { createProxy, FAULTS } = require('./chaos-proxy');
const { createDashboard } = require('./dashboard');
const { createShop } = require('./shop');

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const color = {
  reset: useColor ? '\x1b[0m' : '',
  dim: useColor ? '\x1b[2m' : '',
  bold: useColor ? '\x1b[1m' : '',
  red: useColor ? '\x1b[31m' : '',
  green: useColor ? '\x1b[32m' : '',
  yellow: useColor ? '\x1b[33m' : '',
  cyan: useColor ? '\x1b[36m' : '',
  magenta: useColor ? '\x1b[35m' : '',
};

function printHelp() {
  console.log(`
Faultline — Full-stack chaos proxy for payment & retry idempotency testing

Usage:
  node cli.js --target <url> [options]
  node cli.js --demo [options]

Options:
  -t, --target <url>      Target app or API URL (e.g. http://localhost:3000)
      --demo              Launch the built-in SQLite Demo Shop (:3000) + Proxy (:4000) + Dashboard (:4001)
      --shop-port <num>   Port for --demo shop server (default: 3000)
      --db <path>         SQLite database path for --demo (default: ./faultline.db)
  -p, --port <number>     Local proxy port (default: 4000)
      --ui-port <number>  Mission Control dashboard port (default: 4001)
      --no-ui             Disable the web Mission Control dashboard
  -f, --fault <name>      Fault: ${FAULTS.join(' | ')} (default: lost-response)
  -m, --match <pattern>   Only inject faults on matching requests, e.g. "POST /api/pay"
                          (default in --demo: "POST /pay"; otherwise all non-OPTIONS)
  -d, --delay <ms>        Delay in ms for "slow" fault (default: 5000)
  -s, --status <code>     HTTP status code for "server-error" fault (default: 500)
      --hits <n|all>      Number of matching requests to sabotage (default: 1)
  -h, --help              Show this help message

Examples:
  # Run the complete interactive demo (SQLite Checkout App + Proxy + Mission Control UI)
  node cli.js --demo

  # Sit in front of your own local backend and sabotage POST /api/pay
  node cli.js --target http://localhost:3000 --port 4000 --match "POST /api/pay" --fault lost-response

  # Proxy a staging HTTPS API with a fake 502 after the server succeeds
  node cli.js --target https://staging.example.com --match "POST /v1/charges" --fault server-error --status 502
`);
}

function parseCliArgs(argv) {
  const opts = {
    demo: false,
    target: null,
    shopPort: 3000,
    dbPath: path.join(__dirname, 'faultline.db'),
    port: 4000,
    uiPort: 4001,
    ui: true,
    fault: 'lost-response',
    match: null,
    delay: 5000,
    status: 500,
    hits: 1,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };

    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--demo':
        opts.demo = true;
        break;
      case '-t':
      case '--target':
        opts.target = next();
        break;
      case '--shop-port':
        opts.shopPort = Number(next());
        break;
      case '--db':
        opts.dbPath = next();
        break;
      case '-p':
      case '--port':
        opts.port = Number(next());
        break;
      case '--ui-port':
        opts.uiPort = Number(next());
        break;
      case '--no-ui':
        opts.ui = false;
        break;
      case '-f':
      case '--fault':
        opts.fault = next();
        break;
      case '-m':
      case '--match':
        opts.match = next();
        break;
      case '-d':
      case '--delay':
        opts.delay = Number(next());
        break;
      case '-s':
      case '--status':
        opts.status = Number(next());
        break;
      case '--hits': {
        const val = next();
        opts.hits = val === 'all' ? Infinity : Number(val);
        break;
      }
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (opts.demo) {
    if (!opts.target) opts.target = `http://127.0.0.1:${opts.shopPort}`;
    if (!opts.match) opts.match = 'POST /pay';
  }

  return opts;
}

function validate(opts) {
  if (!opts.target) {
    throw new Error('Provide --target <url> or use --demo to launch the built-in SQLite shop.');
  }
  const parsed = new URL(opts.target);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Target URL must start with http:// or https://');
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    throw new Error(`Invalid --port "${opts.port}"`);
  }
  if (opts.ui && (!Number.isInteger(opts.uiPort) || opts.uiPort < 0 || opts.uiPort > 65535)) {
    throw new Error(`Invalid --ui-port "${opts.uiPort}"`);
  }
  if (!FAULTS.includes(opts.fault)) {
    throw new Error(`Invalid --fault "${opts.fault}". Choose one of: ${FAULTS.join(', ')}`);
  }
  if (!Number.isFinite(opts.delay) || opts.delay < 0) {
    throw new Error(`Invalid --delay "${opts.delay}"`);
  }
  if (!Number.isInteger(opts.status) || opts.status < 400 || opts.status > 599) {
    throw new Error(`Invalid --status "${opts.status}" (expected 400-599)`);
  }
  if (opts.hits !== Infinity && (!Number.isInteger(opts.hits) || opts.hits < 1)) {
    throw new Error(`Invalid --hits "${opts.hits}" (expected positive integer or "all")`);
  }
}

function timestamp(iso) {
  return (iso ? new Date(iso) : new Date()).toTimeString().slice(0, 8);
}

let opts;
try {
  opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  validate(opts);
} catch (err) {
  console.error(`${color.red}Error:${color.reset} ${err.message}`);
  console.error('Run "node cli.js --help" for usage.');
  process.exit(1);
}

let demoShop = null;
let dashboardServer = null;

const proxy = createProxy({
  target: opts.target,
  fault: opts.fault,
  match: opts.match,
  delay: opts.delay,
  status: opts.status,
  hits: opts.hits,
  onEvent(ev) {
    if (['config', 'reset', 'clear'].includes(ev.action)) return;

    const ts = `${color.dim}${timestamp(ev.timestamp)}${color.reset}`;
    const reqLabel = `${color.bold}${ev.method} ${ev.url}${color.reset}`;
    const keyTag = ev.idempotencyKey
      ? ` ${color.cyan}[key: ${ev.idempotencyKey}]${color.reset}`
      : '';
    const timing = `${color.dim}(${ev.durationMs}ms)${color.reset}`;

    if (ev.action === 'fault') {
      console.log(
        `${ts} ${color.red}[FAULT: ${ev.fault}]${color.reset} #${ev.reqId} ${reqLabel}${keyTag} — ${ev.detail} ${timing}`
      );
      return;
    }

    if (ev.action === 'upstream-error') {
      console.log(
        `${ts} ${color.red}[502 UPSTREAM ERROR]${color.reset} #${ev.reqId} ${reqLabel} — ${ev.detail} ${timing}`
      );
      return;
    }

    if (ev.action === 'bypass') {
      console.log(
        `${ts} ${color.dim}[PASS-THROUGH ${ev.upstreamStatus}] #${ev.reqId} ${ev.method} ${ev.url} (${ev.durationMs}ms)${color.reset}`
      );
      return;
    }

    console.log(
      `${ts} ${color.green}[FORWARD ${ev.upstreamStatus}]${color.reset} #${ev.reqId} ${reqLabel}${keyTag} ${timing}`
    );

    if (ev.note) {
      const noteColor = ev.verdict === 'idempotent-retry' ? color.green : color.yellow;
      const icon = ev.verdict === 'idempotent-retry' ? '✓' : '⚠';
      console.log(`         ${noteColor}${icon} ${ev.note}${color.reset}`);
    }
  },
});

async function start() {
  let demoShopPort = null;

  if (opts.demo) {
    demoShop = createShop({ dbPath: opts.dbPath, enforceUnique: true });
    await new Promise((resolve) =>
      demoShop.server.listen(opts.shopPort, '127.0.0.1', resolve)
    );
    demoShopPort = demoShop.server.address().port;
    proxy.faultline.setConfig({ target: `http://127.0.0.1:${demoShopPort}` });
  }

  await new Promise((resolve) => proxy.listen(opts.port, '127.0.0.1', resolve));
  const actualProxyPort = proxy.address().port;

  let actualUiPort = null;
  if (opts.ui) {
    dashboardServer = createDashboard({
      proxy,
      proxyPort: actualProxyPort,
      demoShopPort,
    });
    await new Promise((resolve) =>
      dashboardServer.listen(opts.uiPort, '127.0.0.1', resolve)
    );
    actualUiPort = dashboardServer.address().port;
  }

  const state = proxy.faultline.getState();
  const hitsLabel =
    state.hits === 'all'
      ? 'every matching request'
      : `first ${state.hits} matching request${state.hits === 1 ? '' : 's'}`;

  console.log(`\n${color.bold}${color.magenta}Faultline Chaos Proxy${color.reset}`);
  console.log(`  Proxy     : ${color.cyan}http://127.0.0.1:${actualProxyPort}${color.reset}  →  ${state.target}`);
  if (actualUiPort !== null) {
    console.log(`  Dashboard : ${color.green}http://127.0.0.1:${actualUiPort}${color.reset}`);
  }
  if (demoShopPort !== null) {
    console.log(`  Demo Shop : http://127.0.0.1:${demoShopPort}  (SQLite: ${opts.dbPath})`);
  }
  console.log(`  Match     : ${state.match}`);
  console.log(`  Fault     : ${color.yellow}${state.fault}${color.reset} (${hitsLabel})`);

  if (process.stdin.isTTY) {
    console.log(
      `${color.dim}Keys: [1] none  [2] lost-request  [3] lost-response  [4] slow  [5] server-error  [r] reset  [q] quit${color.reset}`
    );
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (key) => {
      if (key === '\u0003' || key === 'q' || key === 'Q') {
        shutdown();
        return;
      }
      if (key === 'r' || key === 'R') {
        proxy.faultline.reset();
        console.log(
          `${color.magenta}↺ Counter reset — next matching request triggers "${proxy.faultline.getState().fault}"${color.reset}`
        );
        return;
      }
      const idx = Number(key) - 1;
      if (idx >= 0 && idx < FAULTS.length) {
        const nextFault = FAULTS[idx];
        proxy.faultline.setFault(nextFault);
        console.log(
          `${color.magenta}⚡ Switched fault to "${nextFault}" (counter reset)${color.reset}`
        );
      }
    });
  }
  console.log('');
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${color.dim}Stopping Faultline...${color.reset}`);
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(false);
    process.stdin.pause();
  }
  const closers = [];
  if (dashboardServer) {
    dashboardServer.closeAllConnections();
    closers.push(new Promise((r) => dashboardServer.close(r)));
  }
  proxy.closeAllConnections();
  closers.push(new Promise((r) => proxy.close(r)));
  if (demoShop) {
    closers.push(demoShop.close());
  }
  await Promise.all(closers);
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start().catch((err) => {
  console.error(`${color.red}Failed to start Faultline:${color.reset} ${err.message}`);
  process.exit(1);
});
