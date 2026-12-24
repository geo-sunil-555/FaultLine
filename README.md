# Faultline

Chaos proxy and verification suite for catching **double charges**, **concurrency race conditions**, and **frozen checkout UIs** before customers hit them.

```text
Browser / App / curl ──► chaos-proxy.js (:4000) ──► Your App / Demo Shop (:3000)
                                 ▲
                                 │ live controls + SSE inspector
                        dashboard.js (:4001)
```

## Quick Start

### 1. Run the Full Live Demo (Checkout App + Proxy + Mission Control UI)
```bash
npm run demo
```
- **Mission Control Dashboard**: http://127.0.0.1:4001 (switch faults live, inspect traffic & idempotency warnings, run one-click audits)
- **Demo Checkout App (through Faultline)**: http://127.0.0.1:4000 (switch between *Safe*, *Buggy: No Key*, and *Buggy: Freeze UI*)
- **Demo Shop (SQLite-backed)**: http://127.0.0.1:3000 (persists orders in `faultline.db` with a `UNIQUE` constraint on `idempotency_key`)

### 2. Test Against Your Own Real App / Staging API
```bash
# Drop the connection right after your server finishes POST /api/pay
node cli.js --target http://localhost:3000 --port 4000 --match "POST /api/pay" --fault lost-response

# Proxy a staging HTTPS API and return a fake 502 after the server succeeds
node cli.js --target https://staging.example.com --port 4000 --match "POST /v1/charges" --fault server-error --status 502
```

### 3. Run All Automated Tests
```bash
npm run test:all
```
- `npm test` ([test.js](./test.js)) — 10-case HTTP fault matrix (plain vs safe client across all 5 faults)
- `npm run test:race` ([test-concurrency.js](./test-concurrency.js)) — SQLite persistence across restarts + 10x concurrent race condition proof (naive vs `UNIQUE` constraint)
- `npm run test:e2e` ([test-e2e.js](./test-e2e.js)) — Playwright real Chrome browser tests detecting frozen screens, double charges, and rapid double-clicks

## Architecture

| File | Role |
|---|---|
| `db.js` | Persistent SQLite store (`node:sqlite`) with `UNIQUE` constraint on `idempotency_key` |
| `shop.js` | Demo checkout web app + `POST /pay` & `GET /orders` API backed by SQLite |
| `chaos-proxy.js` | HTTP/HTTPS reverse proxy with 5 faults, route matching, live reconfiguration, and retry diagnostics |
| `dashboard.js` | Real-time Mission Control web UI (SSE traffic inspector + live fault controls + built-in audit) |
| `cli.js` | Standalone CLI runner (`--demo` or `--target <url>`) with interactive hotkeys |
| `test.js` | Canonical 10-test HTTP fault matrix |
| `test-concurrency.js` | Restart persistence + 10x parallel request race condition suite |
| `test-e2e.js` | Playwright browser E2E suite for frozen screens & UI recovery |
