# FaultLine

**Deterministic chaos proxy, Mission Control dashboard, and automated verification suite for catching payment double-charges, concurrency race conditions, and frozen checkout UIs before customers hit them.**

![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?logo=sqlite&logoColor=white)
![Playwright](https://img.shields.io/badge/E2E-Playwright-2EAD33?logo=playwright&logoColor=white)
![HTTP/HTTPS Proxy](https://img.shields.io/badge/Proxy-HTTP%20%26%20HTTPS-6366F1)

---

## The Problem

You tap **Pay**, the network drops (or times out, or returns a 502), and the app shows an error — so you tap **Pay** again.

If the first request **already reached the server and created a charge** before the failure happened, the customer has now been **charged twice**. Or worse, if the frontend forgot to reset its loading state on a network error, the checkout screen **freezes forever** on *"Processing..."*.

Disconnecting Wi-Fi can't reliably reproduce these exact timing windows. **FaultLine** sits between the client and the server as a programmable chaos proxy so you can trigger the exact failure mode on demand, verify idempotency end-to-end, and prove your database and UI survive it.

---

## Architecture

```mermaid
flowchart LR
    Client["Browser / App / curl / Playwright"] -->|HTTP Requests| Proxy["chaos-proxy.js (:4000)\nRoute Filter + Fault Injection\nIdempotency Analyzer"]
    Proxy -->|HTTP / HTTPS| Target["Your App / Staging API\nor SQLite Demo Shop (:3000)"]
    Target --> DB[("SQLite (faultline.db)\nUNIQUE(idempotency_key)")]
    Dashboard["dashboard.js (:4001)\nMission Control UI\nLive SSE Logs & Audits"] <-->|Live Config + SSE Events| Proxy
```

### Why this architecture?
- **Zero code changes to your app**: FaultLine proxies traffic in front of any local or staging HTTP/HTTPS server.
- **Zero route collisions**: The Mission Control Dashboard runs on its own control port (`:4001`), keeping `:4000` 100% clean for your app's routes.
- **Real browser fidelity**: Client-facing proxy responses set `Connection: close` so Chromium's HTTP/1.1 keep-alive retry heuristic doesn't silently mask `lost-response` / `lost-request` failures during browser testing.

---

## Fault Catalog

FaultLine injects a fault on the first matching request (`--hits 1` by default) and lets retries pass through so you can observe how your client and server recover:

| Fault | What FaultLine Does | Did the Server Process Attempt #1? | Plain Client (No Key) | Safe Client (`Idempotency-Key`) |
|---|---|---|---|---|
| `none` | Passes traffic through untouched | Yes | 1 order (`PASS`) | 1 order (`PASS`) |
| `lost-request` | Destroys client socket *before* forwarding upstream | **No** (pre-commit) | 1 order (`PASS`) | 1 order (`PASS`) |
| `lost-response` | Lets target finish, drains reply, then drops connection | **Yes** (post-commit) | **2 orders (`FAIL`)** | 1 order (`PASS`) |
| `slow` | Lets target finish, then holds reply for `--delay` ms | **Yes** (post-commit) | **2 orders (`FAIL`)** | 1 order (`PASS`) |
| `server-error` | Lets target finish, drains reply, returns HTTP `--status` (5xx) | **Yes** (post-commit) | **2 orders (`FAIL`)** | 1 order (`PASS`) |

---

## Quick Start

### Prerequisites
- **Node.js 22.x+** (uses built-in `node:sqlite`, native `fetch`, and `AbortSignal.timeout`)
- **Google Chrome** (for the Playwright E2E frozen-screen test suite)

### Install

```bash
git clone https://github.com/geo-sunil-555/FaultLine.git
cd FaultLine
npm install
```

---

### Option 1: Launch the Complete Interactive Demo

Boot the persistent SQLite Demo Shop, FaultLine Chaos Proxy, and Mission Control Dashboard in one command:

```bash
npm run demo
```

This starts three services:

| Service | URL | Purpose |
|---|---|---|
| **Mission Control Dashboard** | `http://127.0.0.1:4001` | Switch faults live, edit target/route/delay/status, inspect real-time SSE traffic & idempotency warnings, and run one-click audits |
| **Demo Checkout App (via Proxy)** | `http://127.0.0.1:4000` | Realistic checkout UI with 3 selectable client modes (`Safe Client`, `Buggy: No Key`, `Buggy: Freeze UI`) and a live SQLite order ledger |
| **Demo Shop Server** | `http://127.0.0.1:3000` | Direct backend API (`POST /pay`, `GET /orders`, `DELETE /orders`) backed by `./faultline.db` |

#### Try this 60-second live walkthrough
1. Open **Mission Control** (`http://127.0.0.1:4001`) and **Demo Checkout** (`http://127.0.0.1:4000`) side by side.
2. In Demo Checkout, switch to **Buggy: No Key**, make sure Mission Control has `lost-response` active, and click **Pay $100**:
   - FaultLine drops the first response *after* SQLite records Order #1.
   - The client retries without an `Idempotency-Key` → **2 orders** appear in the ledger, and Mission Control flags a **Duplicate Risk** warning.
3. Click **Clear** in Demo Checkout and **Reset Counter** in Mission Control.
4. Switch Demo Checkout to **Buggy: Freeze UI** and click **Pay $100**:
   - The error skips cleanup → the button stays permanently frozen on **Processing...**.
5. Click **Reset Counter**, switch to **Safe Client**, and click **Pay $100**:
   - FaultLine drops the response, the client retries with the *same* `Idempotency-Key`, SQLite deduplicates atomically, and the UI confirms **Order #1 (deduplicated safely!)** with strictly **1 order**.

---

### Option 2: Test Against Your Own Real App or Staging API

Point FaultLine at any local or remote HTTP/HTTPS server:

```bash
# Drop the connection right after your local backend processes POST /api/pay
node cli.js \
  --target http://localhost:3000 \
  --port 4000 \
  --match "POST /api/pay" \
  --fault lost-response

# Hold the 1st checkout response for 8 seconds to test client timeouts
node cli.js \
  --target http://localhost:3000 \
  --port 4000 \
  --match "POST /api/checkout" \
  --fault slow \
  --delay 8000

# Proxy a staging HTTPS API and inject a fake 502 after the server succeeds
node cli.js \
  --target https://staging.example.com \
  --port 4000 \
  --match "POST /v1/charges" \
  --fault server-error \
  --status 502
```

Then point your frontend API base URL, mobile app, Postman, or `curl` at `http://127.0.0.1:4000`.
- Non-matching routes (static assets, `GET` requests, `OPTIONS` CORS preflights) pass straight through untouched without consuming fault hits.
- After any post-commit fault (`lost-response`, `slow`, `server-error`), FaultLine inspects the retry's `Idempotency-Key` / `X-Idempotency-Key` header and immediately warns you if:
  - No idempotency key was sent (duplicate risk)
  - The idempotency key **changed** between attempts (key generated inside the retry loop!)
  - The same idempotency key was reused cleanly

#### CLI Options

| Flag | Default | Description |
|---|---|---|
| `-t, --target <url>` | *(required unless `--demo`)* | Target HTTP or HTTPS app/API URL |
| `--demo` | `false` | Start the built-in SQLite Demo Shop + Proxy + Dashboard |
| `--shop-port <port>` | `3000` | Port for the built-in `--demo` shop |
| `--db <path>` | `./faultline.db` | SQLite database file path for `--demo` |
| `-p, --port <port>` | `4000` | Local proxy listening port |
| `--ui-port <port>` | `4001` | Mission Control dashboard port |
| `--no-ui` | `false` | Run headless CLI proxy without the web dashboard |
| `-f, --fault <name>` | `lost-response` | `none` \| `lost-request` \| `lost-response` \| `slow` \| `server-error` |
| `-m, --match <pattern>` | `POST /pay` in `--demo`, else `*` | Route filter (e.g. `"POST /api/pay"`, `"/api/orders/*"`) |
| `-d, --delay <ms>` | `5000` | Response hold duration for `slow` fault |
| `-s, --status <code>` | `500` | HTTP 4xx/5xx status code for `server-error` fault |
| `--hits <n\|all>` | `1` | Number of matching requests to sabotage before letting retries through |

#### Interactive Terminal Hotkeys
While `cli.js` is running in an interactive terminal:
- `1`–`5` — Switch fault live (`none`, `lost-request`, `lost-response`, `slow`, `server-error`) and reset counter
- `r` — Reset fault counter (next matching request will trigger the fault again)
- `q` / `Ctrl+C` — Graceful shutdown

---

## Automated Verification Suites

Run all three test suites together:

```bash
npm run test:all
```

Or run each layer individually:

### 1. HTTP Fault Matrix (`npm test` → `test.js`)
Runs all 5 faults against both a plain client (no key) and a safe client (same `randomUUID()` key generated *outside* the retry loop).

### 2. SQLite Persistence & Concurrency Race Suite (`npm run test:race` → `test-concurrency.js`)
- **Restart Persistence**: Writes an order to a file-backed SQLite database, shuts down the server, starts a new server against the same file, and verifies the order persists and replayed keys still deduplicate.
- **10x Parallel Race Condition**: Fires 10 simultaneous `POST /pay` requests with the *exact same* `Idempotency-Key` (`Promise.all`):
  - **Naive check-then-insert** (no DB `UNIQUE` constraint): all 10 pass `if (!existing)` before commit → **10 duplicate orders**.
  - **Atomic SQLite `UNIQUE` constraint** (`INSERT ... ON CONFLICT(idempotency_key) DO NOTHING`): **strictly 1 order**, and all 10 callers receive the same order ID.

### 3. Playwright Real-Browser E2E Suite (`npm run test:e2e` → `test-e2e.js`)
Drives headless Google Chrome through FaultLine Proxy against the Checkout Web App to automatically detect:
- **Frozen screens** (`buggy-freeze` + `lost-response`: catches Pay button stuck disabled on `"Processing..."`)
- **Double charges** (`buggy-double` + `lost-response`: catches 2 persisted orders)
- **Clean recovery** (`safe` across all 5 faults + rapid double-clicks: strictly 1 order, UI unfreezes cleanly, zero uncaught page errors)

#### Sample Output (`npm run test:all`)

```text
Plain client (no idempotency key):
  PASS  none            (1 order)
  PASS  lost-request    (1 order)
  FAIL  lost-response   (2 orders)
  FAIL  slow            (2 orders)
  FAIL  server-error    (2 orders)

Safe client (with idempotency key):
  PASS  none            (1 order)
  PASS  lost-request    (1 order)
  PASS  lost-response   (1 order)
  PASS  slow            (1 order)
  PASS  server-error    (1 order)

SQLite Persistence & Concurrency Race Tests:
  PASS      persistence-across-restart (1 order survived & deduplicated)
  DETECTED  naive check-then-insert (10 parallel requests -> 10 duplicate orders)
  PASS      sqlite UNIQUE constraint (10 parallel requests -> 1 order, all got #1)

Playwright E2E Browser Tests (Frozen Screen + Double Charge Detection):
  DETECTED  buggy-freeze / lost-response  (FROZEN UI caught: button stuck on "Processing...")
  DETECTED  buggy-double / lost-response  (DOUBLE CHARGE caught: 2 orders)
  PASS      safe / none           (1 order, UI recovered: "Paid! Order #1 confirmed")
  PASS      safe / lost-request   (1 order, UI recovered: "Paid! Order #1 confirmed")
  PASS      safe / lost-response  (1 order, UI recovered: "Paid! Order #1 confirmed (deduplicated safely!)")
  PASS      safe / slow           (1 order, UI recovered: "Paid! Order #1 confirmed (deduplicated safely!)")
  PASS      safe / server-error   (1 order, UI recovered: "Paid! Order #1 confirmed (deduplicated safely!)")
  PASS      safe / rapid double-click (1 order, UI recovered cleanly)
```

---

## Mission Control Control API (`:4001`)

When running with the dashboard enabled, you can also script FaultLine over HTTP:

| Method & Endpoint | Description |
|---|---|
| `GET /api/state` | Current proxy config, counters, stats, and recent event history |
| `GET /api/events` | Server-Sent Events (SSE) stream of live requests, faults, and warnings |
| `POST /api/config` | Hot-update `{ target, fault, match, delay, status, hits }` without restarting |
| `POST /api/reset` | Reset match counter to `0` |
| `POST /api/clear-logs` | Clear the live traffic inspector log |
| `POST /api/audit` | Run the full 10-case fault matrix + 10x concurrency race audit and return JSON |

---

## Project Structure

```text
FaultLine/
├── chaos-proxy.js       # HTTP/HTTPS reverse proxy, route matcher, 5 faults, retry analyzer
├── cli.js               # Standalone CLI runner (--demo or --target <url>) + hotkeys
├── dashboard.js         # Mission Control web UI, SSE stream, live config API, built-in audit
├── db.js                # Persistent SQLite store (node:sqlite) with UNIQUE(idempotency_key)
├── shop.js              # Demo Checkout web app + SQLite-backed /pay & /orders API
├── test.js              # 10-case HTTP fault matrix (plain vs safe client)
├── test-concurrency.js  # Restart persistence + 10x concurrent race condition tests
├── test-e2e.js          # Playwright Chrome E2E suite (frozen screens & double charges)
├── package.json         # npm scripts & playwright-core devDependency
└── README.md
```

---

## Key Concepts

- **What is idempotency?** Repeating the same operation produces the same final state as executing it once.
- **Why not just stop retrying?** On `lost-request`, the request never reached the server — refusing to retry would lose the order.
- **Why use a proxy?** It injects deterministic network failures without modifying the application's source code.
- **Who generates the idempotency key?** The **client**, once per checkout intent (*outside* the retry loop), so every retry carries the exact same key.
- **Why is a database `UNIQUE` constraint mandatory?** Two concurrent requests with the same key can both pass an application-level *"have I seen this key?"* check before either writes; only a database-level `UNIQUE` constraint enforces atomicity.
- **How is this different from turning off Wi-Fi?** You control the exact phase of failure (pre-commit vs. post-commit) and reproduce it deterministically every single run.
