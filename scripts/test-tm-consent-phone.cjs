// Local fixtures for tm 0.4.4:
// - the Ketch cookie banner covering the code dialog's submit button is
//   closed with its first button, in the page, in a shadow root, or found by
//   its ketch.com link; other fixed panels are never clicked;
// - the phone number is typed without the dial code when the menu shows the
//   number's own country, and as +<number> otherwise.
// No Ticketmaster requests. Usage: node scripts/test-tm-consent-phone.cjs <app-dir> [chrome-exe]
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

// Nodes from `start` up to and including `last`; whatever follows `last` is "passed".
const sub = (start, last) => {
  const graph = structuredClone(original);
  const keep = new Set(), queue = [start];
  while (queue.length) {
    const id = queue.shift();
    if (keep.has(id)) continue;
    keep.add(id);
    if (id === last) continue;
    for (const e of graph.edges) if (e.from === id) queue.push(e.to);
  }
  graph.start = start;
  graph.nodes = graph.nodes.filter(n => keep.has(n.id));
  graph.nodes.push({ id: 'passed', kind: 'noop', config: {}, position: { x: 0, y: 0 } });
  graph.edges = graph.edges.filter(e => keep.has(e.from) && e.from !== last && keep.has(e.to));
  graph.edges.push({ id: 'fixture_passed', from: last, fromPort: 'next', to: 'passed' });
  for (const n of graph.nodes) {
    if (n.config.timeoutMs) n.config.timeoutMs = 3000;
    if (n.kind === 'fill') n.config.instant = true;
    if (n.kind === 'dwell') n.config.ms = 1;
  }
  return graph;
};

const dialog = `<div role="dialog" style="position:absolute;top:120px;left:40px;width:500px;height:420px;border:1px solid #000">
  <h2>Verifiziere deine E-Mail-Adresse</h2><input id="otp-input-input" value="653002">
  <button data-bdd="asvd-submit-button" style="position:absolute;bottom:20px;right:20px" onclick="window.submitted=(window.submitted||0)+1">Code bestätigen</button></div>
  <header style="position:fixed;top:0;left:0;width:100%;height:40px;background:#eee"><button onclick="window.headerClicked=1">Menü</button></header>`;
const panel = (inner) => `<div style="position:fixed;left:0;bottom:0;width:100%;height:330px;background:#fff;z-index:9">
  <h3>Ihre Datenschutzentscheidungen</h3>
  <button onclick="window.choice='accept';this.closest('[data-banner]').remove()">Alle akzeptieren</button>
  <button onclick="window.choice='reject';this.closest('[data-banner]').remove()">Alle ablehnen</button>
  <button onclick="window.choice='manage'">Einstellungen verwalten</button>${inner}</div>`;
const BANNERS = {
  'Ketch root': `<div id="lanyard_root" data-banner>${panel('<span>Powered by</span> <span>Ketch</span>')}</div>`,
  'ketch.com link': `<div data-banner>${panel('<a href="https://www.ketch.com/">Powered by <svg width="10" height="10"></svg></a>')}</div>`,
};

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    // setContent keeps the window object: clear the fixture's markers first.
    const setContent = page.setContent.bind(page);
    page.setContent = async (html) => { await page.evaluate(() => { delete window.submitted; delete window.choice; delete window.headerClicked; }); return setContent(html); };
    const run = async (graph, vars = []) => {
      const task = { page, context: page.context(), signal: new AbortController().signal, inputs: {}, log() {}, profile: { id: 'fixture' }, vars: new Map(vars) };
      let error;
      try { await runGraph(graph, task); } catch (e) { error = e; }
      return { error, task };
    };

    const submit = sub('n_cmp_esubmit_find', 'n_o5xqn2dg');
    for (const [name, banner] of Object.entries(BANNERS)) {
      await page.setContent(`<body>${dialog}${banner}</body>`);
      assert.equal(await page.evaluate(() => document.elementFromPoint(...(() => { const r = document.querySelector('[data-bdd=asvd-submit-button]').getBoundingClientRect(); return [r.x + 5, r.y + 5]; })()).closest('[data-bdd]')), null, 'fixture: banner covers the submit button');
      const r = await run(submit);
      assert.ifError(r.error);
      assert.equal(await page.evaluate(() => window.choice), 'accept');
      assert.equal(await page.evaluate(() => window.submitted), 1);
      assert.equal(await page.evaluate(() => window.headerClicked), undefined);
      console.log(`PASS cookie banner (${name}) closed, code submitted`);
    }

    await page.setContent(`<body>${dialog}<div id="host"></div><script>
      const root = document.getElementById('host').attachShadow({ mode: 'open' });
      root.innerHTML = \`<div id="lanyard_root"><div data-banner style="position:fixed;left:0;bottom:0;width:100%;height:330px;background:#fff;z-index:9">
        <button onclick="window.choice='accept';this.parentElement.remove()">Alle akzeptieren</button><button>Alle ablehnen</button><span>Ketch</span></div></div>\`;
    </script></body>`);
    let r = await run(submit);
    assert.ifError(r.error);
    assert.equal(await page.evaluate(() => window.choice), 'accept');
    assert.equal(await page.evaluate(() => window.submitted), 1);
    console.log('PASS cookie banner in a shadow root closed, code submitted');

    await page.setContent(`<body>${dialog}</body>`);
    r = await run(submit);
    assert.ifError(r.error);
    assert.equal(r.task.vars.get('cookieBanner').found, false);
    assert.equal(await page.evaluate(() => window.headerClicked), undefined, 'a fixed panel without Ketch markers is left alone');
    assert.equal(await page.evaluate(() => window.submitted), 1);
    console.log('PASS no banner: nothing else clicked, code submitted');

    const phone = sub('n_tel_format', 'n_skh785gq');
    for (const [country, number, typed] of [
      ['Deutschland +49', '4915203735608', '15203735608'],
      ['Germany+49', '4915203735608', '15203735608'],
      ['France +33', '33612345678', '612345678'],
      ['Andere +', '56950721176', '+56950721176'],
      ['Other+', '4915203735608', '+4915203735608'],
      ['United States +1', '12025550101', '+12025550101'],
      [null, '12025550101', '+12025550101'],
    ]) {
      const toggle = country ? `<button aria-haspopup="listbox" aria-expanded="false">${country}</button>` : '';
      await page.setContent(`<body><div role="dialog">${toggle}<input type="tel"></div></body>`);
      r = await run(phone, [['phoneRent', { phone: `+${number}`, phoneNational: number }]]);
      assert.ifError(r.error);
      assert.equal(await page.inputValue('input[type=tel]'), typed, `${country}: ${number}`);
    }
    console.log('PASS phone number typed without the dial code only for a named country');
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
