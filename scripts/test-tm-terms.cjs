// The Terms consent step on local fixtures only: the box gets ticked and the
// "Terms of Use" / "Privacy Policy" links inside its label are never clicked.
// Usage: node scripts/test-tm-terms.cjs <app-dir> [chrome-exe]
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

// Subgraph: consent step through the submit click, which ends the run.
const graph = structuredClone(original);
graph.start = 'n_v4hxs2nq';
graph.nodes = graph.nodes.filter(n => n.id === 'n_v4hxs2nq' || n.id.startsWith('n_terms_') || n.id.startsWith('n_cmp_signup_') || n.id.startsWith('n_zipv_') || n.id === 'n_c0qokk55');
const ids = new Set(graph.nodes.map(n => n.id));
graph.edges = graph.edges.filter(e => ids.has(e.from) && ids.has(e.to) && e.from !== 'n_c0qokk55');
for (const n of graph.nodes) if (n.config.timeoutMs) n.config.timeoutMs = 2000;

const TEXT = (terms, privacy) => `I acknowledge that I have read and agree to the current ${terms}, including the arbitration agreement and class action waiver, updated in August 2025, and understand that information will be used as described in our ${privacy}`;
const LINKS = TEXT('<a href="https://www.example.test/terms" target="_blank">Terms of Use</a>', '<a href="https://www.example.test/privacy" target="_blank">Privacy Policy</a>');
const page = (consent, extra = '') => `<!doctype html><html><head><style>
  body { font: 16px sans-serif; margin: 40px; width: 460px; }
  .sr { position: absolute; width: 1px; height: 1px; opacity: 0; overflow: hidden; }
  .box { flex: none; display: inline-block; width: 20px; height: 20px; border: 1px solid #999; vertical-align: top; margin-right: 12px; }
  label { display: flex; }
  .pseudo label::before { content: ""; flex: none; width: 20px; height: 20px; border: 1px solid #999; margin-right: 12px; }
  ${extra}
</style></head><body><form onsubmit="return false">
  <div id="privacyPolicyCheckbox-checkbox">${consent}</div>
  <button type="submit" disabled>Next</button>
</form><script>
  window.hits = [];
  document.querySelectorAll('a').forEach(a => a.addEventListener('click', e => { hits.push(a.textContent); }));
  const box = document.querySelector('#privacyPolicyCheckbox-checkbox input');
  const next = document.querySelector('button');
  if (box) box.addEventListener('change', () => { next.disabled = !box.checked; });
  next.addEventListener('click', () => hits.push('Next'));
</script></body></html>`;

const cases = [
  ['hidden input, drawn box span in the label (Ticketmaster layout)',
    `<input type="checkbox" id="pp" class="sr"><label for="pp"><span class="box"></span><span>${LINKS}</span></label>`],
  ['box drawn by the label ::before',
    `<div class="pseudo"><input type="checkbox" id="pp" class="sr"><label for="pp"><span>${LINKS}</span></label></div>`],
  ['visible native checkbox inside the label',
    `<label><input type="checkbox" style="width:20px;height:20px;margin-right:12px"><span>${LINKS}</span></label>`],
  ['clicks on the box are swallowed: ticks the control directly',
    `<input type="checkbox" id="pp" class="sr"><label for="pp"><span class="box" onclick="event.preventDefault()"></span><span>${LINKS}</span></label>`],
];

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const run = async (html) => {
      const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
      const popups = [];
      context.on('page', p => popups.push(p.url()));
      await context.route('**/*', route => route.abort());
      const page = await context.newPage();
      await page.setContent(html);
      const logs = [];
      let error;
      try { await runGraph(graph, { page, context, profile: { id: 'fixture' }, inputs: {}, vars: new Map(), log: (level, text) => logs.push({ level, text }), signal: new AbortController().signal }); }
      catch (e) { error = e; }
      const state = await page.evaluate(() => ({ hits: window.hits, checked: document.querySelector('#privacyPolicyCheckbox-checkbox input')?.checked }));
      await context.close();
      return { ...state, popups: popups.length - 1, logs, error };
    };

    for (const [name, consent] of cases) {
      // Repeat: the aim point is jittered.
      for (let i = 0; i < 5; i++) {
        const r = await run(page(consent));
        assert.ifError(r.error);
        assert.equal(r.checked, true, `${name}: ticked`);
        assert.deepEqual(r.hits, ['Next'], `${name}: no link clicked, then Next`);
        assert.equal(r.popups, 0, `${name}: no policy tab opened`);
        const forced = r.logs.some(l => l.level === 'warn' && /ticking the checkbox directly/.test(l.text));
        assert.equal(forced, /swallowed/.test(name), `${name}: direct tick only as the fallback`);
      }
      console.log(`PASS ${name}`);
    }

    const already = await run(page(`<input type="checkbox" id="pp" class="sr" checked><label for="pp"><span class="box"></span><span>${LINKS}</span></label>`).replace('disabled>', '>'));
    assert.ifError(already.error);
    assert.equal(already.checked, true, 'stays ticked');
    assert.deepEqual(already.hits, ['Next']);
    assert.ok(!already.logs.some(l => l.level === 'warn'), 'no fallback when already ticked');
    console.log('PASS already ticked: goes straight to Next');

    const stuck = await run(page(`<input type="checkbox" id="pp" class="sr" onclick="return false"><label for="pp"><span class="box"></span><span>${LINKS}</span></label>`));
    assert.match(String(stuck.error && stuck.error.message), /Terms\/Privacy checkbox could not be ticked/);
    assert.deepEqual(stuck.hits, [], 'never submits or opens a link');
    console.log('PASS a box that cannot be ticked stops before Next');
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
