// Fixture test for the birthdate section of n_geo in outlook 2.4.2: the
// birthdate form mounts progressively and a Fluent re-render replaces the
// dropdown button node, leaving a stale reference that ignores clicks/keys
// (that is what failed live: "birthdate fields not set: month=failed:button#BirthMonthDropdown",
// with the day field passing right after). The picker must re-query the
// button on every attempt and wait for the mounted node. Everything is served
// locally; no Microsoft requests.
// Usage: node scripts/test-outlook-geo-picker.cjs <app-dir> [chrome-exe]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appDir = path.resolve(process.argv[2]);
const dist = path.join(appDir, 'dist-electron');
const { chromium } = require(path.join(appDir, 'node_modules/playwright-core'));
const { runGraph } = require(path.join(dist, 'graph-runtime.js'));
require(path.join(dist, 'graph-nodes-core.js'));
require(path.join(dist, 'graph-nodes-domain.js'));
const graph = JSON.parse(fs.readFileSync(path.join(__dirname, '../tasks/outlook.arcana-task.json'), 'utf8')).graph;

// Minimal Fluent v9 combobox: the button carries role=combobox,
// aria-expanded and [data-testid=truncatedSelectedText]; the listbox is
// portaled at body level with [role=option] children. Listeners are delegated
// on document (like React root delegation), so a detached button ignores
// clicks and key events - the exact stale-node failure from the live run.
const comboScript = `
(function () {
  var MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  var DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1));
  var combos = { BirthMonthDropdown: MONTHS, BirthDayDropdown: DAYS };
  var state = {};
  function init(id) {
    state[id] = { open: false, active: -1, value: '' };
    var b = document.getElementById(id);
    if (!b) return;
    b.setAttribute('role', 'combobox');
    b.setAttribute('aria-expanded', 'false');
    if (!b.querySelector("[data-testid='truncatedSelectedText']")) {
      var s = document.createElement('span');
      s.setAttribute('data-testid', 'truncatedSelectedText');
      s.textContent = id.indexOf('Month') >= 0 ? 'Month' : 'Day';
      b.appendChild(s);
    }
  }
  function close(id) {
    state[id].open = false; state[id].active = -1;
    document.getElementById(id).setAttribute('aria-expanded', 'false');
    var lb = document.querySelector("[role='listbox']");
    if (lb) lb.remove();
  }
  function open(id) {
    var lb = document.querySelector("[role='listbox']");
    if (lb) lb.remove();
    state[id].open = true; state[id].active = -1;
    document.getElementById(id).setAttribute('aria-expanded', 'true');
    var list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    for (var i = 0; i < combos[id].length; i++) {
      var o = document.createElement('div');
      o.setAttribute('role', 'option');
      o.className = 'fui-Option';
      o.textContent = combos[id][i];
      list.appendChild(o);
    }
    document.body.appendChild(list);
  }
  function choose(id, idx) {
    var opts = combos[id];
    if (idx < 0 || idx >= opts.length) return;
    state[id].value = opts[idx];
    var s = document.querySelector('#' + id + " [data-testid='truncatedSelectedText']");
    if (s) s.textContent = opts[idx];
    close(id);
  }
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[role=combobox]') : null;
    if (btn && combos[btn.id]) {
      if (state[btn.id].open) close(btn.id); else open(btn.id);
      return;
    }
    var opt = e.target && e.target.closest ? e.target.closest("[role='listbox'] [role='option']") : null;
    if (opt) {
      var id = document.querySelector('button[role=combobox][aria-expanded=true]');
      if (!id) return;
      var list = opt.parentNode;
      choose(id.id, Array.prototype.indexOf.call(list.children, opt));
    }
  });
  document.addEventListener('keydown', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[role=combobox]') : null;
    if (!btn || !combos[btn.id]) return;
    var st = state[btn.id], opts = combos[btn.id];
    if (e.key === 'ArrowDown') {
      if (!st.open) { open(btn.id); }
      st.active = Math.min(opts.length - 1, st.active + 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (st.open && st.active >= 0) choose(btn.id, st.active);
    } else if (e.key === 'Escape') {
      if (st.open) close(btn.id);
    }
  });
  window.__mountCombo = function (id) {
    if (document.getElementById(id)) return;
    var b = document.createElement('button');
    b.id = id; b.type = 'button';
    b.textContent = id.indexOf('Month') >= 0 ? 'Month' : 'Day';
    document.getElementById('root').appendChild(b);
    init(id);
  };
  window.__replaceCombo = function (id) {
    var old = document.getElementById(id);
    if (!old) return false;
    var fresh = old.cloneNode(true);
    old.replaceWith(fresh);
    // keep current state value visible on the fresh node
    var s = fresh.querySelector("[data-testid='truncatedSelectedText']");
    if (s && state[id].value) s.textContent = state[id].value;
    return true;
  };
  window.__initCombos = function () {
    Object.keys(combos).forEach(function (id) { init(id); });
  };
})();
`;

const pageHtml = (opts) => `<!doctype html><html><head><title>Create your Microsoft account</title></head>
<body><h1>Create your Microsoft account</h1>
<div id="root">
  <button id="BirthMonthDropdown" type="button">Month</button>
  <button id="BirthDayDropdown" type="button">Day</button>
  <input name="BirthYear" aria-label="Birth year">
</div>
<script>${comboScript}</script>
<script>
window.__initCombos();
(function () {
  var mode = ${JSON.stringify(opts.mode)};
  if (mode === 'replace-month') {
    // Fluent re-render: the month button node is replaced just after mount,
    // before the first click lands. Detached-node clicks/keys are ignored.
    setTimeout(function () { window.__monthReplaced = window.__replaceCombo('BirthMonthDropdown'); }, 60);
  }
  if (mode === 'late-month') {
    // Progressive mount: the month dropdown only mounts ~900ms in.
    var old = document.getElementById('BirthMonthDropdown');
    old.remove();
    setTimeout(function () { window.__mountCombo('BirthMonthDropdown'); window.__monthMountedLate = true; }, 900);
  }
})();
</script>
</body></html>`;

const ctxFor = (page, vars) => ({
  page, context: page.context(),
  profile: { id: 'fixture', fingerprint: {}, persona: { identity: {}, addresses: [] }, proxy: {} },
  inputs: {}, vars: new Map(Object.entries(vars)), log() {}, onNodeEnter() {}, runConfig: {}, proxyIp: '',
  signal: new AbortController().signal, accounts: { save: async () => ({}) }, captcha: { solve: async () => ({}) },
  progress() {}, setProgress() {}, emit() {}, report() {},
});

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const runGeo = async (mode) => {
    const context = await browser.newContext();
    await context.route('**/*', (route) => {
      if (route.request().resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body: pageHtml({ mode }) });
      return route.fulfill({ contentType: 'text/html', body: '' });
    });
    const page = await context.newPage();
    await page.goto('https://signup.live.com/signup?fluent=2', { waitUntil: 'domcontentloaded' });
    const g = structuredClone(graph);
    g.nodes = g.nodes.filter((n) => n.id === 'n_geo');
    g.edges = [];
    g.start = 'n_geo';
    const ctx = ctxFor(page, { dob: 'June|6|15|1994' });
    let error = null;
    try {
      await Promise.race([runGraph(g, ctx), new Promise((_, rej) => setTimeout(() => rej(new Error('fixture timeout')), 40000))]);
    } catch (e) { error = e; }
    const state = await page.evaluate(() => ({
      month: (document.querySelector('#BirthMonthDropdown [data-testid=truncatedSelectedText]') || {}).textContent || '',
      day: (document.querySelector('#BirthDayDropdown [data-testid=truncatedSelectedText]') || {}).textContent || '',
      year: (document.querySelector("input[name='BirthYear']") || {}).value || '',
      replaced: !!window.__monthReplaced,
      late: !!window.__monthMountedLate,
    }));
    const geoSet = ctx.vars.get('geoSet');
    await context.close();
    return { error, state, geoSet };
  };

  try {
    // 1. Re-render replaced the month button. 2.4.1 bound the first queried
    // node once and failed with month=failed:button#BirthMonthDropdown while
    // day (queried fresh right after) succeeded. 2.4.2 must set both.
    {
      const r = await runGeo('replace-month');
      assert.equal(r.error, null, 'month/day must both set after a re-render: ' + (r.error && r.error.message));
      assert.equal(r.state.replaced, true, 'fixture really replaced the month button the run first saw');
      assert.equal(r.state.month, 'June', 'month committed on the fresh button');
      assert.equal(r.state.day, '15', 'day committed');
      assert.equal(r.state.year, '1994', 'year filled');
      assert.match(String(r.geoSet), /"month":"kbd:June"/, 'month picked via keyboard path, got ' + r.geoSet);
      console.log('PASS stale-button re-render: re-queried node sets month + day, year filled');
    }

    // 2. Month dropdown mounts late (~900ms). 2.4.1 returned no-btn at once;
    // 2.4.2 waits/re-queries and still fills the birthdate.
    {
      const r = await runGeo('late-month');
      assert.equal(r.error, null, 'late-mounted month button must still be filled: ' + (r.error && r.error.message));
      assert.equal(r.state.late, true, 'fixture really mounted the month button late');
      assert.equal(r.state.month, 'June', 'late month committed');
      assert.equal(r.state.day, '15', 'day committed');
      console.log('PASS late mount: missing button is re-queried and filled');
    }

    console.log('\nall outlook geo-picker fixtures OK');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; });
