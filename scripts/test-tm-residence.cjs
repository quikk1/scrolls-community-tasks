// Country of residence on the sign-up form (tm 0.4.5), on local fixtures:
// the run picks the address's country in the control next to the postal
// code (native <select> or a custom list), by ISO code or by name in the page
// language, leaves other selects alone, and never stops the run over it.
// No Ticketmaster requests. Usage: node scripts/test-tm-residence.cjs <app-dir> [chrome-exe]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appDir = path.resolve(process.argv[2]), dist = path.join(appDir, 'dist-electron');
const { chromium } = require(path.join(appDir, 'node_modules/playwright-core'));
const child = require.resolve(path.join(dist, 'child-registry.js'));
require.cache[child] = { id: child, filename: child, loaded: true, exports: { registerChild() { throw Error('fixture forbids child execution'); } } };
const { runGraph } = require(path.join(dist, 'graph-runtime.js'));
require(path.join(dist, 'graph-nodes-core.js'));
const original = JSON.parse(fs.readFileSync(path.join(__dirname, '../tasks/tm.arcana-task.json'), 'utf8')).graph;

// From the country step through the postal code fill; then "passed".
const graph = structuredClone(original);
// Through the postal code fill (0.4.6: or its skip notice); then "passed".
const STOP = 'n_tgnrdtny', SKIP = 'n_zip_skip_log';
const keep = new Set(), queue = ['n_res_tc'];
while (queue.length) {
  const id = queue.shift();
  if (keep.has(id)) continue;
  keep.add(id);
  if (id === STOP || id === SKIP) continue;
  for (const e of graph.edges) if (e.from === id) queue.push(e.to);
}
graph.start = 'n_res_tc';
graph.nodes = graph.nodes.filter(n => keep.has(n.id));
graph.nodes.push({ id: 'passed', kind: 'noop', config: {}, position: { x: 0, y: 0 } });
graph.edges = graph.edges.filter(e => keep.has(e.from) && e.from !== STOP && e.from !== SKIP && keep.has(e.to));
graph.edges.push({ id: 'fixture_passed', from: STOP, fromPort: 'next', to: 'passed' });
for (const n of graph.nodes) {
  if (n.config.timeoutMs) n.config.timeoutMs = 3000;
  if (['fill', 'select'].includes(n.kind)) n.config.instant = true;
  if (n.kind === 'dwell') n.config.ms = 1;
}

const COUNTRIES = [['DE', '276', 'Deutschland'], ['FR', '250', 'Frankreich'], ['AT', '040', 'Österreich'], ['US', '840', 'Vereinigte Staaten']];
const row = (control) => `<form style="width:420px;font:14px sans-serif">
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:end">
    <label>Vorname<input id="firstName-input"></label><label>Nachname<input id="lastName-input"></label>
    <div><label>Wohnsitz (Land)</label>${control}</div>
    <label>Postleitzahl<input id="postalCode-input"></label>
  </div>
  <label style="display:block;margin-top:24px">Bevorzugte Sprache<select id="language-select"><option>Deutsch</option><option>English</option></select></label>
</form>`;
const native = (useIso) => `<select id="country-select">${COUNTRIES.map(([iso, num, name]) => `<option value="${useIso ? iso : num}"${iso === 'DE' ? ' selected' : ''}>${name}</option>`).join('')}</select>`;
const listbox = (offered = COUNTRIES) => `<button type="button" id="country-toggle" aria-haspopup="listbox" aria-expanded="false">Deutschland</button>
  <ul role="listbox" id="country-list" hidden style="max-height:80px;overflow:auto;margin:0">${offered.map(([iso, , name]) => `<li role="option" data-value="${iso}" style="height:24px">${name}</li>`).join('')}</ul>
  <script>(() => {
    const t = document.getElementById('country-toggle'), l = document.getElementById('country-list');
    t.onclick = () => { l.hidden = false; t.setAttribute('aria-expanded', 'true'); };
    l.onclick = (e) => { const o = e.target.closest('[role=option]'); if (!o) return; t.textContent = o.textContent; t.dataset.value = o.dataset.value; l.hidden = true; t.setAttribute('aria-expanded', 'false'); };
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { l.hidden = true; t.setAttribute('aria-expanded', 'false'); } });
  })();</script>`;

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage({ locale: 'de-DE' });
    const run = async (html, country) => {
      await page.setContent(`<html lang="de"><body>${html}</body></html>`);
      const logs = [];
      const task = {
        page, context: page.context(), signal: new AbortController().signal, inputs: {}, log: (level, text) => logs.push({ level, text }),
        profile: { id: 'fixture' },
        vars: new Map([['profile', { addresses: [{ country }] }], ['addresses', [{ country, postalCode: '75014' }]]]),
      };
      let error;
      try { await runGraph(graph, task); } catch (e) { error = e; }
      assert.ifError(error);
      assert.equal(await page.inputValue('#postalCode-input'), '75014', 'the postal code is still typed');
      assert.equal(await page.inputValue('#language-select'), 'Deutsch', 'the language list is left alone');
      return { logs, plan: task.vars.get('resPlan') };
    };
    const said = (r, re) => r.logs.some(l => re.test(l.text));

    let r = await run(row(native(true)), 'FR');
    assert.equal(await page.inputValue('#country-select'), 'FR');
    assert.ok(said(r, /Country of residence: Frankreich \(was Deutschland\), from the address country FR/));
    console.log('PASS native list, ISO values: FR address -> Frankreich');

    r = await run(row(native(false)), 'FR');
    assert.equal(await page.inputValue('#country-select'), '250');
    console.log('PASS native list, numeric values: matched by the German name');

    r = await run(row(native(false)), 'France');
    assert.equal(await page.inputValue('#country-select'), '250');
    console.log('PASS address country written out in English ("France") -> Frankreich');

    r = await run(row(native(true)), 'AT');
    assert.equal(await page.inputValue('#country-select'), 'AT');
    console.log('PASS accented name (Österreich)');

    r = await run(row(native(true)), 'DE');
    assert.equal(r.plan.kind, 'ok');
    assert.equal(await page.inputValue('#country-select'), 'DE');
    console.log('PASS already matching: nothing changed');

    r = await run(row(listbox()), 'FR');
    assert.equal(await page.textContent('#country-toggle'), 'Frankreich');
    assert.equal(await page.isHidden('#country-list'), true);
    assert.ok(said(r, /Country of residence: Frankreich \(was Deutschland\)/));
    console.log('PASS custom list: opened, Frankreich chosen');

    r = await run(row(listbox()), 'US');
    assert.equal(await page.textContent('#country-toggle'), 'Vereinigte Staaten', 'an option below the visible part of the list');
    console.log('PASS custom list: option scrolled into view first');

    r = await run(row(listbox(COUNTRIES.filter(([iso]) => iso !== 'FR'))), 'FR');
    assert.equal(await page.textContent('#country-toggle'), 'Deutschland');
    assert.equal(await page.isHidden('#country-list'), true, 'the list is closed again');
    assert.ok(r.logs.some(l => l.level === 'warn' && /left as Deutschland: the list \(3 options\) does not offer frankreich/i.test(l.text)));
    console.log('PASS country not offered: list closed, default kept, run goes on');

    r = await run(row('<span>Deutschland</span>'), 'FR');
    assert.equal(r.plan.kind, 'skip');
    console.log('PASS no country control: postal code only');

    r = await run(row(native(true)), '');
    assert.equal(r.plan.kind, 'skip');
    assert.equal(await page.inputValue('#country-select'), 'DE');
    console.log('PASS address without a country: nothing changed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
