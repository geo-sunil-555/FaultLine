const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { createShop } = require('./shop');
const { createProxy, FAULTS } = require('./chaos-proxy');

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
}

async function launchBrowser() {
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (fs.existsSync(macChrome)) {
    return chromium.launch({ headless: true, executablePath: macChrome });
  }
  return chromium.launch({ headless: true, channel: 'chrome' });
}

async function runBrowserScenario(browser, { mode, fault, doubleClick = false }) {
  const shop = createShop({ dbPath: ':memory:', enforceUnique: true });
  const shopPort = await listen(shop.server);
  const proxy = createProxy({
    target: `http://127.0.0.1:${shopPort}`,
    match: 'POST /pay',
    fault,
    delay: 1400,
    status: 500,
    hits: 1,
  });
  const proxyPort = await listen(proxy);

  const context = await browser.newContext();
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    await page.goto(
      `http://127.0.0.1:${proxyPort}/?mode=${mode}&timeout=800`,
      { waitUntil: 'networkidle' }
    );

    const payBtn = page.getByTestId('pay-btn');
    const statusEl = page.getByTestId('status');

    if (doubleClick) {
      await payBtn.click();
      // Attempt an immediate second click while in flight (force ignores disabled check to test JS guard)
      await payBtn.click({ force: true }).catch(() => {});
    } else {
      await payBtn.click();
    }

    // Wait up to 3.5s for the button to unfreeze (return to enabled)
    let frozen = false;
    try {
      await page.waitForFunction(
        () => {
          const btn = document.querySelector('[data-testid="pay-btn"]');
          const st = document.querySelector('[data-testid="status"]');
          return btn && !btn.disabled && st && !st.textContent.includes('Sending') && !st.textContent.includes('Contacting');
        },
        null,
        { timeout: 3500 }
      );
    } catch {
      frozen = true;
    }

    const buttonDisabled = await payBtn.isDisabled();
    const buttonText = (await payBtn.textContent()).trim();
    const statusText = (await statusEl.textContent()).trim();
    const orders = shop.orders.length;

    return {
      frozen: frozen || buttonDisabled,
      buttonText,
      statusText,
      orders,
      pageErrors,
    };
  } finally {
    await context.close();
    await closeServer(proxy);
    await shop.close();
  }
}

(async () => {
  const browser = await launchBrowser();

  try {
    console.log('Playwright E2E Browser Tests (Frozen Screen + Double Charge Detection):');

    // 1. Buggy Freeze UI MUST be caught as frozen
    const freezeRes = await runBrowserScenario(browser, {
      mode: 'buggy-freeze',
      fault: 'lost-response',
    });
    assert.equal(freezeRes.frozen, true, 'Playwright must detect frozen UI in buggy-freeze mode');
    console.log(
      `  DETECTED  buggy-freeze / lost-response  (FROZEN UI caught: button stuck on "${freezeRes.buttonText}")`
    );

    // 2. Buggy No-Key UI MUST be caught as double-charged
    const doubleRes = await runBrowserScenario(browser, {
      mode: 'buggy-double',
      fault: 'lost-response',
    });
    assert.equal(doubleRes.frozen, false);
    assert.equal(doubleRes.orders, 2, 'Expected buggy-double to create 2 orders');
    console.log(
      `  DETECTED  buggy-double / lost-response  (DOUBLE CHARGE caught: ${doubleRes.orders} orders)`
    );

    // 3. Safe UI across ALL 5 faults: zero freeze, zero errors, strictly 1 order
    for (const fault of FAULTS) {
      const res = await runBrowserScenario(browser, { mode: 'safe', fault });
      assert.equal(res.frozen, false, `Safe UI froze under fault "${fault}"`);
      assert.equal(res.pageErrors.length, 0, `Unexpected page errors: ${res.pageErrors.join('; ')}`);
      assert.equal(res.orders, 1, `Expected 1 order for safe/${fault}, got ${res.orders}`);
      assert.match(res.statusText, /Paid! Order #1 confirmed/);
      console.log(
        `  PASS      safe / ${fault.padEnd(14)} (1 order, UI recovered: "${res.statusText}")`
      );
    }

    // 4. Safe UI rapid double-click during slow network
    const dblClickRes = await runBrowserScenario(browser, {
      mode: 'safe',
      fault: 'slow',
      doubleClick: true,
    });
    assert.equal(dblClickRes.frozen, false, 'Safe UI froze on double click');
    assert.equal(dblClickRes.orders, 1, `Expected 1 order on double click, got ${dblClickRes.orders}`);
    console.log(
      `  PASS      safe / rapid double-click (1 order, UI recovered cleanly)`
    );
  } finally {
    await browser.close();
  }
})();
