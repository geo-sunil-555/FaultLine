const http = require('node:http');
const https = require('node:https');

const FAULTS = ['none', 'lost-request', 'lost-response', 'slow', 'server-error'];
const MAX_EVENTS = 200;

function parseMatcher(pattern) {
  if (!pattern || pattern === '*') {
    return (req) => req.method !== 'OPTIONS';
  }

  const trimmed = pattern.trim();
  const spaceIdx = trimmed.indexOf(' ');
  let method = null;
  let pathPattern = trimmed;

  if (spaceIdx !== -1) {
    const rawMethod = trimmed.slice(0, spaceIdx).trim().toUpperCase();
    method = rawMethod === '*' ? null : rawMethod;
    pathPattern = trimmed.slice(spaceIdx + 1).trim();
  }

  const hasQuery = pathPattern.includes('?');
  const regexStr =
    '^' +
    pathPattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*') +
    '$';
  const pathRegex = new RegExp(regexStr);

  return (req) => {
    if (method) {
      if (req.method.toUpperCase() !== method) return false;
    } else if (req.method === 'OPTIONS') {
      return false;
    }

    if (hasQuery) {
      return pathRegex.test(req.url);
    }

    const pathname = new URL(req.url, 'http://localhost').pathname;
    return pathRegex.test(pathname);
  };
}

function normalizeOptions(targetOrOptions, legacyFault) {
  if (typeof targetOrOptions === 'number') {
    return {
      target: `http://127.0.0.1:${targetOrOptions}`,
      fault: legacyFault || 'none',
      match: null,
      delay: 1500,
      status: 500,
      hits: 1,
      onEvent: null,
    };
  }

  if (typeof targetOrOptions === 'string') {
    return {
      target: targetOrOptions,
      fault: legacyFault || 'none',
      match: null,
      delay: 1500,
      status: 500,
      hits: 1,
      onEvent: null,
    };
  }

  return {
    fault: 'none',
    match: null,
    delay: 1500,
    status: 500,
    hits: 1,
    onEvent: null,
    ...targetOrOptions,
  };
}

function buildUpstreamPath(targetUrl, reqUrl) {
  const basePath = targetUrl.pathname.replace(/\/+$/, '');
  if (!basePath) return reqUrl;
  return basePath + (reqUrl.startsWith('/') ? reqUrl : '/' + reqUrl);
}

function createProxy(targetOrOptions, legacyFault) {
  const initial = normalizeOptions(targetOrOptions, legacyFault);

  const config = {
    target: initial.target,
    fault: initial.fault,
    match: initial.match || '*',
    delay: initial.delay,
    status: initial.status,
    hits: initial.hits,
  };

  let targetUrl = new URL(config.target);
  let matcher = parseMatcher(config.match);
  let count = 0;
  let totalRequests = 0;
  let lastPostCommitFault = null;

  const stats = {
    faultsInjected: 0,
    warnings: 0,
    safeRetries: 0,
    passedThrough: 0,
    forwarded: 0,
  };

  const events = [];
  const listeners = new Set();
  if (typeof initial.onEvent === 'function') {
    listeners.add(initial.onEvent);
  }

  function broadcast(ev) {
    events.push(ev);
    if (events.length > MAX_EVENTS) events.shift();
    for (const fn of listeners) {
      try {
        fn(ev);
      } catch {
        // never let a listener break proxy traffic
      }
    }
  }

  function emit(partial) {
    const ev = {
      timestamp: new Date().toISOString(),
      ...partial,
    };

    if (ev.action === 'fault') {
      stats.faultsInjected++;
      if (ev.phase === 'after-upstream') {
        lastPostCommitFault = {
          fault: ev.fault,
          idempotencyKey: ev.idempotencyKey,
          method: ev.method,
          url: ev.url,
        };
      }
    } else if (ev.action === 'bypass') {
      stats.passedThrough++;
    } else if (ev.action === 'forward') {
      stats.forwarded++;
      if (lastPostCommitFault) {
        const prevKey = lastPostCommitFault.idempotencyKey;
        const currKey = ev.idempotencyKey;
        if (!prevKey && !currKey) {
          stats.warnings++;
          ev.verdict = 'duplicate-risk';
          ev.note = `Retry after "${lastPostCommitFault.fault}" had NO idempotency-key — likely duplicate charge!`;
        } else if (prevKey && currKey === prevKey) {
          stats.safeRetries++;
          ev.verdict = 'idempotent-retry';
          ev.note = `Retry reused idempotency-key "${currKey}" — server should deduplicate.`;
        } else if (prevKey && currKey && currKey !== prevKey) {
          stats.warnings++;
          ev.verdict = 'duplicate-risk';
          ev.note = `Idempotency key CHANGED ("${prevKey}" -> "${currKey}") — key may be created inside retry loop!`;
        } else {
          stats.warnings++;
          ev.verdict = 'duplicate-risk';
          ev.note = `Inconsistent idempotency-key across retry (prev: ${prevKey || 'none'}, now: ${currKey || 'none'}).`;
        }
        lastPostCommitFault = null;
      }
    }

    broadcast(ev);
  }

  const server = http.createServer((req, res) => {
    const reqId = ++totalRequests;
    const startedAt = Date.now();
    const matched = matcher(req);
    const idempotencyKey =
      req.headers['idempotency-key'] ||
      req.headers['x-idempotency-key'] ||
      null;

    const activeFault = config.fault;
    const matchIndex = matched ? ++count : 0;
    const hit =
      matched &&
      activeFault !== 'none' &&
      (config.hits === Infinity || matchIndex <= config.hits);

    const baseEvent = {
      reqId,
      matchIndex,
      matched,
      method: req.method,
      url: req.url,
      idempotencyKey,
      fault: hit ? activeFault : 'none',
    };

    if (hit && activeFault === 'lost-request') {
      emit({
        ...baseEvent,
        action: 'fault',
        phase: 'before-upstream',
        detail: 'connection dropped before reaching target',
        durationMs: Date.now() - startedAt,
      });
      return req.socket.destroy();
    }

    const activeTargetUrl = targetUrl;
    const transport = activeTargetUrl.protocol === 'https:' ? https : http;
    const targetPort =
      activeTargetUrl.port || (activeTargetUrl.protocol === 'https:' ? 443 : 80);

    const headers = { ...req.headers, host: activeTargetUrl.host };
    const upstream = transport.request(
      {
        protocol: activeTargetUrl.protocol,
        hostname: activeTargetUrl.hostname,
        port: targetPort,
        method: req.method,
        path: buildUpstreamPath(activeTargetUrl, req.url),
        headers,
      },
      (reply) => {
        if (hit && activeFault === 'lost-response') {
          reply.resume();
          emit({
            ...baseEvent,
            action: 'fault',
            phase: 'after-upstream',
            upstreamStatus: reply.statusCode,
            detail: `target returned ${reply.statusCode}, then proxy dropped connection`,
            durationMs: Date.now() - startedAt,
          });
          return req.socket.destroy();
        }

        if (hit && activeFault === 'server-error') {
          reply.resume();
          const errStatus = config.status;
          res.writeHead(errStatus, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: 'Faultline injected server error',
              status: errStatus,
            })
          );
          emit({
            ...baseEvent,
            action: 'fault',
            phase: 'after-upstream',
            upstreamStatus: reply.statusCode,
            clientStatus: errStatus,
            detail: `target returned ${reply.statusCode}, proxy replied ${errStatus}`,
            durationMs: Date.now() - startedAt,
          });
          return;
        }

        if (hit && activeFault === 'slow') {
          const delayMs = config.delay;
          let clientAborted = false;
          const timer = setTimeout(() => {
            if (clientAborted || res.writableEnded || res.destroyed) {
              return reply.resume();
            }
            res.writeHead(reply.statusCode, { ...reply.headers, connection: 'close' });
            reply.pipe(res);
            emit({
              ...baseEvent,
              action: 'fault',
              phase: 'after-upstream',
              upstreamStatus: reply.statusCode,
              clientStatus: reply.statusCode,
              detail: `delayed ${delayMs}ms and delivered (client waited)`,
              durationMs: Date.now() - startedAt,
            });
          }, delayMs);
          timer.unref();
          res.on('close', () => {
            if (!res.writableEnded) {
              clientAborted = true;
              clearTimeout(timer);
              reply.resume();
              emit({
                ...baseEvent,
                action: 'fault',
                phase: 'after-upstream',
                upstreamStatus: reply.statusCode,
                detail: `target returned ${reply.statusCode}, client gave up during ${delayMs}ms delay`,
                durationMs: Date.now() - startedAt,
              });
            }
          });
          return;
        }

        res.writeHead(reply.statusCode, { ...reply.headers, connection: 'close' });
        reply.pipe(res);
        reply.on('end', () => {
          emit({
            ...baseEvent,
            action: matched ? 'forward' : 'bypass',
            upstreamStatus: reply.statusCode,
            clientStatus: reply.statusCode,
            durationMs: Date.now() - startedAt,
          });
        });
      }
    );

    upstream.on('error', (err) => {
      emit({
        ...baseEvent,
        action: 'upstream-error',
        detail: err.message,
        durationMs: Date.now() - startedAt,
      });
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: 'Faultline could not reach target',
            target: config.target,
            detail: err.message,
          })
        );
      } else {
        req.socket.destroy();
      }
    });

    req.on('error', () => upstream.destroy());
    req.pipe(upstream);
  });

  function getState() {
    return {
      target: config.target,
      fault: config.fault,
      match: config.match,
      delay: config.delay,
      status: config.status,
      hits: config.hits === Infinity ? 'all' : config.hits,
      count,
      totalRequests,
      stats: { ...stats },
    };
  }

  function setConfig(patch = {}) {
    if (patch.target !== undefined) {
      const parsed = new URL(patch.target);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Target URL must start with http:// or https://');
      }
      config.target = patch.target;
      targetUrl = parsed;
    }
    if (patch.fault !== undefined) {
      if (!FAULTS.includes(patch.fault)) {
        throw new Error(`Unknown fault "${patch.fault}". Valid: ${FAULTS.join(', ')}`);
      }
      config.fault = patch.fault;
    }
    if (patch.match !== undefined) {
      config.match = patch.match ? String(patch.match).trim() : '*';
      matcher = parseMatcher(config.match);
    }
    if (patch.delay !== undefined) {
      const d = Number(patch.delay);
      if (!Number.isFinite(d) || d < 0) throw new Error('Invalid delay');
      config.delay = d;
    }
    if (patch.status !== undefined) {
      const s = Number(patch.status);
      if (!Number.isInteger(s) || s < 400 || s > 599) {
        throw new Error('Invalid status (400-599)');
      }
      config.status = s;
    }
    if (patch.hits !== undefined) {
      if (patch.hits === 'all' || patch.hits === Infinity) {
        config.hits = Infinity;
      } else {
        const h = Number(patch.hits);
        if (!Number.isInteger(h) || h < 1) throw new Error('Invalid hits');
        config.hits = h;
      }
    }

    count = 0;
    lastPostCommitFault = null;
    broadcast({
      timestamp: new Date().toISOString(),
      action: 'config',
      state: getState(),
    });
    return getState();
  }

  server.faultline = {
    setConfig,
    setFault(nextFault) {
      return setConfig({ fault: nextFault });
    },
    reset() {
      count = 0;
      lastPostCommitFault = null;
      broadcast({
        timestamp: new Date().toISOString(),
        action: 'reset',
        state: getState(),
      });
      return getState();
    },
    clearEvents() {
      events.length = 0;
      broadcast({
        timestamp: new Date().toISOString(),
        action: 'clear',
        state: getState(),
      });
    },
    getEvents() {
      return events.slice();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getState,
  };

  return server;
}

module.exports = { createProxy, FAULTS, parseMatcher };
