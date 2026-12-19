// Refused phone numbers on a local fixture: the run cancels a refused number
// and rents another (up to 3), and keeps the account as "unverified" when the
// phone cannot be verified. Rentals, SMS and the Database are fixtures.
// Usage: node scripts/test-tm-phone-refusal.cjs <app-dir> [chrome-exe]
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
registerNode({ kind: 'sms.waitForCode', execute: async () => {
  if (state.noSms) throw Error('sms.waitForCode: provider rejected the request');
  return { setVars: { smsCode: '654321' } };
} });
registerNode({ kind: 'sms.cancel', execute: async ({ config, resolve }) => { state.cancelled.push(resolve(config).rental.activationId); return {}; } });
registerNode({ kind: 'sms.finish', execute: async ({ config, resolve }) => { state.finished.push(resolve(config).rental.activationId); return {}; } });
registerNode({ kind: 'accounts.save', execute: async ({ config, resolve }) => { state.saves.push(resolve(config)); return {}; } });

// Subgraph: from the rental set-up through finishing the rental.
const graph = structuredClone(original);
const reach = new Set(), queue = ['n_sms_numbers'];
while (queue.length) {
  const id = queue.shift();
  if (reach.has(id)) continue;
  reach.add(id);
  if (id === 'n_smsfinish') continue;
  for (const e of graph.edges) if (e.from === id) queue.push(e.to);
}
graph.start = 'n_sms_numbers';
graph.nodes = graph.nodes.filter(n => reach.has(n.id));
graph.edges = graph.edges.filter(e => reach.has(e.from) && reach.has(e.to) && e.from !== 'n_smsfinish');
for (const n of graph.nodes) {
  if (n.config.timeoutMs) n.config.timeoutMs = n.kind === 'elementExists' ? 80 : 3000;
  if (['fill', 'click'].includes(n.kind)) n.config.instant = true;
  if (n.kind === 'dwell') n.config.ms = 1;
}

// Ticketmaster's add-phone dialog: numbers starting 555 are refused the way
// the real site refuses VoIP numbers; any other number opens the code form.
const html = `<!doctype html><html><body><div role="dialog">
  <h1>Add Your Phone Number</h1>
  <div id="phone"><label>Phone Number <input type="tel" id="tel"></label>
    <div id="err" class="field-error" hidden></div></div>
  <div id="code" hidden><input id="otp-input-input"></div>
  <button data-bdd="asvd-submit-button" id="submit">Add Number</button>
</div><script>
  window.submitted = [];
  const tel = document.getElementById('tel'), err = document.getElementById('err');
  tel.addEventListener('input', () => { err.hidden = true; err.textContent = ''; tel.removeAttribute('aria-invalid'); });
  document.getElementById('submit').onclick = () => {
    if (!document.getElementById('code').hidden) { submitted.push('code:' + document.getElementById('otp-input-input').value); return; }
    const digits = tel.value.replace(/\\D/g, '');
    submitted.push('phone:' + digits);
    setTimeout(() => {
      if (digits.startsWith('555')) {
        err.textContent = "The type of phone number you've entered in is not supported. Please try a mobile or landline phone number.";
        err.hidden = false; tel.setAttribute('aria-invalid', 'true');
      } else { document.getElementById('phone').hidden = true; document.getElementById('code').hidden = false; }
    }, 600);
  };
</script></body></html>`;

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const run = async ({ numbers, noSms = false }) => {
      state = { numbers, noSms, rents: [], cancelled: [], finished: [], saves: [] };
      const context = await browser.newContext();
      await context.route('**/*', route => route.abort());
      const page = await context.newPage();
      await page.setContent(html);
      const logs = [];
      const task = {
        page, context, signal: new AbortController().signal, inputs: {},
        profile: { id: 'fixture', persona: { identity: { email: 'fixture@example.test', password: 'fixture-password' } } },
        vars: new Map([['tmRegion', { site: 'ticketmaster.com', name: 'United States' }], ['tmPassword', 'fixture-password'], ['tmAccountId', ''], ['tmEmail', 'fixture@example.test']]),
        log: (level, text) => logs.push({ level, text }),
      };
      let error;
      try { await runGraph(graph, task); } catch (e) { error = e; }
      const submitted = await page.evaluate(() => window.submitted);
      await context.close();
      return { error, logs, submitted, verified: task.vars.get('phoneVerified') };
    };

    const ok = await run({ numbers: ['12025550101'] });
    assert.ifError(ok.error);
    assert.deepEqual(state.rents, ['12025550101']);
    assert.deepEqual(state.cancelled, []);
    assert.deepEqual(state.finished, ['a1']);
    assert.deepEqual(state.saves, []);
    assert.deepEqual(ok.submitted, ['phone:12025550101', 'code:654321']);
    console.log('PASS accepted number: verified on the first rental');

    const second = await run({ numbers: ['5551230001', '12025550102'] });
    assert.ifError(second.error);
    assert.deepEqual(state.rents, ['5551230001', '12025550102']);
    assert.deepEqual(state.cancelled, ['a1'], 'the refused number is cancelled');
    assert.deepEqual(state.finished, ['a2']);
    assert.deepEqual(state.saves, []);
    assert.deepEqual(second.submitted, ['phone:5551230001', 'phone:12025550102', 'code:654321'], 'the new number replaces the refused one');
    assert.ok(second.logs.some(l => l.level === 'warn' && /Phone number 1 of 3 refused \(The type of phone number/.test(l.text)));
    console.log('PASS refused number: cancelled, a new number is rented and verified');

    const none = await run({ numbers: ['5551230001', '5551230002', '5551230003', '12025550103'] });
    assert.match(String(none.error && none.error.message), /the account was saved as unverified/);
    assert.deepEqual(state.rents, ['5551230001', '5551230002', '5551230003'], 'stops after 3 numbers');
    assert.deepEqual(state.cancelled, ['a1', 'a2', 'a3']);
    assert.deepEqual(state.finished, []);
    assert.equal(state.saves.length, 1);
    assert.equal(state.saves[0].status, 'unverified');
    assert.equal(state.saves[0].password, 'fixture-password');
    assert.equal(state.saves[0].site, 'ticketmaster.com');
    assert.equal(state.saves[0].session, true);
    assert.match(state.saves[0].notes, /phone NOT verified after 3 number\(s\): (\[fail\] )?Ticketmaster refused the phone number \+5551230003: The type of phone number/);
    console.log('PASS three refused numbers: account saved as unverified, run fails');

    const silent = await run({ numbers: ['12025550104', '12025550105'], noSms: true });
    assert.match(String(silent.error && silent.error.message), /the account was saved as unverified/);
    assert.deepEqual(state.rents, ['12025550104'], 'an accepted number that gets no SMS is not retried');
    assert.deepEqual(state.cancelled, ['a1']);
    assert.equal(state.saves.length, 1);
    assert.equal(state.saves[0].status, 'unverified');
    console.log('PASS no SMS: account saved as unverified without renting more numbers');
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
