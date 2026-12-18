// Ticketmaster's automation block at SMS send, on a local fixture: the run
// does not take it for a refused number, refreshes the page once, chooses the
// phone again and tries one new number; a second block keeps the account as
// unverified. Also: a refused number is not replaced once the phone field is
// gone. Rentals, SMS, the Database and the site are fixtures.
// Usage: node scripts/test-tm-sms-block.cjs <app-dir> [chrome-exe]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appDir = path.resolve(process.argv[2]), dist = path.join(appDir, 'dist-electron');
const { chromium } = require(path.join(appDir, 'node_modules/playwright-core'));
const child = require.resolve(path.join(dist, 'child-registry.js'));
require.cache[child] = { id: child, filename: child, loaded: true, exports: { registerChild() { throw Error('fixture forbids child execution'); } } };
const { runGraph, registerNode } = require(path.join(dist, 'graph-runtime.js'));
require(path.join(dist, 'graph-nodes-core.js'));
const original = JSON.parse(fs.readFileSync(path.join(__dirname, '../tasks/tm.arcana-task.json'), 'utf8')).graph;

let state;
registerNode({ kind: 'sms.rent', execute: async () => {
  const phoneNational = state.numbers[state.rents.length];
  if (!phoneNational) throw Error('fixture ran out of numbers');
  state.rents.push(phoneNational);
  return { setVars: { phoneRent: { provider: 'fixture', activationId: `a${state.rents.length}`, phone: `+${phoneNational}`, phoneNational } } };
} });
registerNode({ kind: 'sms.waitForCode', execute: async () => ({ setVars: { smsCode: '654321' } }) });
registerNode({ kind: 'sms.cancel', execute: async ({ config, resolve }) => { state.cancelled.push(resolve(config).rental.activationId); return {}; } });
registerNode({ kind: 'sms.finish', execute: async ({ config, resolve }) => { state.finished.push(resolve(config).rental.activationId); return {}; } });
registerNode({ kind: 'accounts.save', execute: async ({ config, resolve }) => { state.saves.push(resolve(config)); return {}; } });

// Subgraph: from the start of the phone step through finishing the rental.
const graph = structuredClone(original);
const reach = new Set(), queue = ['n_sms_init'];
while (queue.length) {
  const id = queue.shift();
  if (reach.has(id)) continue;
  reach.add(id);
  if (id === 'n_smsfinish') continue;
  for (const e of graph.edges) if (e.from === id) queue.push(e.to);
}
graph.start = 'n_sms_init';
graph.nodes = graph.nodes.filter(n => reach.has(n.id));
graph.edges = graph.edges.filter(e => reach.has(e.from) && reach.has(e.to) && e.from !== 'n_smsfinish');
for (const n of graph.nodes) {
  if (n.config.timeoutMs) n.config.timeoutMs = n.kind === 'elementExists' ? 300 : 3000;
  if (['fill', 'click'].includes(n.kind)) n.config.instant = true;
  if (n.kind === 'dwell') n.config.ms = 1;
}

const BLOCK = 'Es wurden automatisierte Tools von deinem Browser erkannt, die deinen Verifizierungscode blockieren. Deaktiviere alle automatisierten Tools und aktualisiere die Seite, um es erneut zu versuchen.';
const PAGE_URL = 'https://identity.fixture.test/phone';
// Each page load follows the next plan entry:
//   start: "form" (phone dialog open) | "button" (account page, verify-phone button) | "none"
//   submit: "block" | "accept" | "voip-gone" (refused and the field disabled)
const page = (plan) => `<!doctype html><html lang="de"><body>
  <button data-bdd="verify-phone-button" id="open" ${plan.start === 'button' ? '' : 'hidden'}>Telefon bestätigen</button>
  <div role="dialog" id="dialog" ${plan.start === 'form' ? '' : 'hidden'}>
    <div data-bdd="error-banner" id="banner" hidden></div>
    <div id="phone"><label>Telefonnummer <input type="tel" id="tel"></label>
      <div id="err" class="field-error" hidden></div></div>
    <div id="code" hidden><input id="otp-input-input"></div>
    <button data-bdd="asvd-submit-button" id="submit">Weiter</button>
  </div><script>
  const tel = document.getElementById('tel'), err = document.getElementById('err'), banner = document.getElementById('banner');
  document.getElementById('open').onclick = () => { document.getElementById('open').hidden = true; document.getElementById('dialog').hidden = false; };
  document.getElementById('submit').onclick = () => {
    if (!document.getElementById('code').hidden) { fetch('/log?code:' + document.getElementById('otp-input-input').value); return; }
    const digits = tel.value.replace(/\\D/g, '');
    fetch('/log?phone:' + digits);
    setTimeout(() => {
      if (${JSON.stringify(plan.submit)} === 'block') {
        banner.innerHTML = '<span>${BLOCK}asvd-w-fixture-sendSmsOtp</span><span class="error-id">asvd-w-fixture-sendSmsOtp</span>';
        banner.hidden = false; tel.disabled = true;
      } else if (${JSON.stringify(plan.submit)} === 'voip-gone') {
        err.textContent = "The type of phone number you've entered in is not supported.";
        err.hidden = false; tel.setAttribute('aria-invalid', 'true');
        tel.disabled = true;
      } else { document.getElementById('phone').hidden = true; document.getElementById('code').hidden = false; }
    }, 300);
  };
</script></body></html>`;

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const run = async ({ numbers, plans }) => {
      state = { numbers, rents: [], cancelled: [], finished: [], saves: [], loads: 0, submitted: [] };
      const context = await browser.newContext();
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.href === PAGE_URL) {
          const plan = plans[state.loads++] || { start: 'none' };
          return route.fulfill({ contentType: 'text/html', body: page(plan) });
        }
        if (url.pathname === '/log') { state.submitted.push(decodeURIComponent(url.search.slice(1))); return route.fulfill({ body: '' }); }
        return route.abort();
      });
      const p = await context.newPage();
      await p.goto(PAGE_URL);
      const logs = [];
      const task = {
        page: p, context, signal: new AbortController().signal, inputs: {},
        profile: { id: 'fixture', persona: { identity: { email: 'fixture@example.test', password: 'fixture-password' } } },
        vars: new Map([['tmRegion', { site: 'ticketmaster.de', name: 'Germany' }], ['smsRegion', 'DE']]),
        log: (level, text) => logs.push({ level, text }),
      };
      let error;
      try { await runGraph(graph, task); } catch (e) { error = e; }
      await context.close();
      return { error, logs, verified: task.vars.get('phoneVerified'), tried: task.vars.get('phoneNumbersTried') };
    };
    const warned = (r, re) => r.logs.some(l => l.level === 'warn' && re.test(l.text));

    const once = await run({ numbers: ['4915100000001', '4915100000002'], plans: [{ start: 'form', submit: 'block' }, { start: 'form', submit: 'accept' }] });
    assert.ifError(once.error);
    assert.equal(state.loads, 2, 'the page is refreshed once');
    assert.deepEqual(state.rents, ['4915100000001', '4915100000002']);
    assert.deepEqual(state.cancelled, ['a1']);
    assert.deepEqual(state.finished, ['a2']);
    assert.deepEqual(state.saves, []);
    assert.deepEqual(state.submitted, ['phone:4915100000001', 'phone:4915100000002', 'code:654321']);
    assert.equal(once.tried, 2, 'the number count carries over the refresh');
    assert.ok(warned(once, /flagged the browser as automated .*automatisierte Tools.*refreshing the page once/), 'the block is reported as such');
    assert.ok(!warned(once, /refused .*renting another number/), 'not reported as a refused number');
    console.log('PASS block once: refreshed, new number verified');

    const twice = await run({ numbers: ['4915100000001', '4915100000002', '4915100000003'], plans: [{ start: 'form', submit: 'block' }, { start: 'form', submit: 'block' }] });
    assert.match(String(twice.error && twice.error.message), /the account was saved as unverified/);
    assert.equal(state.loads, 2, 'only one refresh');
    assert.deepEqual(state.rents, ['4915100000001', '4915100000002'], 'no third number after a second block');
    assert.deepEqual(state.cancelled, ['a1', 'a2']);
    assert.equal(state.saves.length, 1);
    assert.equal(state.saves[0].status, 'unverified');
    assert.equal(state.saves[0].site, 'ticketmaster.de');
    assert.match(state.saves[0].notes, /flagged the browser as automated/);
    assert.ok(warned(twice, /still flags this browser as automated/));
    console.log('PASS block twice: account saved as unverified, no more numbers');

    const viaButton = await run({ numbers: ['4915100000001', '4915100000002'], plans: [{ start: 'form', submit: 'block' }, { start: 'button', submit: 'accept' }] });
    assert.ifError(viaButton.error);
    assert.deepEqual(state.rents, ['4915100000001', '4915100000002']);
    assert.deepEqual(state.finished, ['a2']);
    assert.deepEqual(state.submitted, ['phone:4915100000001', 'phone:4915100000002', 'code:654321']);
    console.log('PASS refresh shows the account page: phone step reopened, verified');

    const gone = await run({ numbers: ['4915100000001', '4915100000002'], plans: [{ start: 'form', submit: 'block' }] });
    assert.match(String(gone.error && gone.error.message), /the account was saved as unverified/);
    assert.deepEqual(state.rents, ['4915100000001'], 'no rental when the form does not come back');
    assert.equal(state.saves.length, 1);
    assert.ok(warned(gone, /did not come back after refreshing/));
    console.log('PASS form missing after the refresh: saved as unverified, nothing rented');

    const voip = await run({ numbers: ['4915100000001', '4915100000002'], plans: [{ start: 'form', submit: 'voip-gone' }] });
    assert.match(String(voip.error && voip.error.message), /the account was saved as unverified/);
    assert.equal(state.loads, 1, 'a refused number does not refresh the page');
    assert.deepEqual(state.rents, ['4915100000001'], 'no second number once the phone field is gone');
    assert.deepEqual(state.cancelled, ['a1']);
    assert.ok(warned(voip, /no longer shows the phone field/));
    console.log('PASS refused number with the field gone: no second rental');
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
