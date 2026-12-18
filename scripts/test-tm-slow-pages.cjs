// Slow pages and redirects, on local fixtures, with the Scrolls Browser's limit
// reproduced: a page script that runs over 6 s fails with "sx-bridge timeout:
// dom.eval", and a navigation during a script fails it as well.
// - Sign-in wait: the form showing after 15 s, after a redirect, and the pause
//   page after a redirect are all found; no form within the wait gives "none".
// - Email field: shown late, it is tried again after waiting for the page; if
//   it never shows, the run stops with a clear message.
// - Postal code: filled when open; skipped at once when switched off or absent.
// No Ticketmaster requests. Usage: node scripts/test-tm-slow-pages.cjs <app-dir> [chrome-exe]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const appDir = path.resolve(process.argv[2]), dist = path.join(appDir, 'dist-electron');
const { chromium } = require(path.join(appDir, 'node_modules/playwright-core'));
const child = require.resolve(path.join(dist, 'child-registry.js'));
require.cache[child] = { id: child, filename: child, loaded: true, exports: { registerChild() { throw Error('fixture forbids child execution'); } } };
const { runGraph, registerNode } = require(path.join(dist, 'graph-runtime.js'));
require(path.join(dist, 'graph-nodes-core.js'));
const original = JSON.parse(fs.readFileSync(path.join(__dirname, '../tasks/tm.arcana-task.json'), 'utf8')).graph;
const ids = (prefix) => original.nodes.filter(n => n.id.startsWith(prefix)).map(n => n.id);

// The Scrolls Browser's page-script limit.
const EVAL_LIMIT_MS = 6000;
let evalCalls = 0;
// The runtime's evaluate cannot be replaced; the subgraphs use this one.
registerNode({ kind: 'test.evaluate', execute: async ({ config, task, resolve }) => {
  const c = resolve(config);
  evalCalls++;
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('cdpSession.send: Protocol error (Runtime.evaluate): sx-bridge timeout: dom.eval')), EVAL_LIMIT_MS); });
  try {
    const result = await Promise.race([task.page.evaluate(`(async () => { ${c.script} })()`), limit]);
    return { setVars: c.into ? { [c.into]: result } : {} };
  } catch (e) {
    if (/Execution context was destroyed|navigat/i.test(String(e && e.message))) throw new Error('cdpSession.send: Protocol error (Runtime.evaluate): dom.eval: eval world reset');
    throw e;
  } finally { clearTimeout(timer); }
} });
registerNode({ kind: 'test.mark', execute: async ({ config }) => ({ setVars: { reached: config.name } }) });

const sub = (start, keep, markers, edit) => {
  const graph = structuredClone(original);
  graph.start = start;
  graph.nodes = graph.nodes.filter(n => keep.has(n.id));
  for (const n of graph.nodes) if (n.kind === 'evaluate') n.kind = 'test.evaluate';
  for (const name of new Set(Object.values(markers))) graph.nodes.push({ id: `mark_${name}`, kind: 'test.mark', config: { name }, position: { x: 0, y: 0 } });
  graph.edges = graph.edges
    .filter(e => keep.has(e.from) && (keep.has(e.to) || markers[e.to]))
    .map(e => (markers[e.to] ? { ...e, to: `mark_${markers[e.to]}` } : e));
  if (edit) edit(new Map(graph.nodes.map(n => [n.id, n])));
  return graph;
};

// Pages: /slow (form after 15 s), /hop (redirect after 3 s to /form, form
// after 2 s there), /hop-bap (redirect to the pause page), /late-email (email
// field after 5 s), /blank.
const PAGES = {
  '/slow': '<p>Loading…</p><script>setTimeout(() => { document.body.innerHTML = \'<h1>Anmelden</h1><input id="email-input">\'; }, 15000)</script>',
  '/hop': '<p>Redirecting…</p><script>setTimeout(() => { location.href = "/form"; }, 3000)</script>',
  '/form': '<p>Loading…</p><script>setTimeout(() => { document.body.innerHTML = \'<h1>Anmelden</h1><input id="email-input">\'; }, 2000)</script>',
  '/hop-bap': '<p>Redirecting…</p><script>setTimeout(() => { location.href = "/bap"; }, 3000)</script>',
  '/bap': '<h1>Your browsing activity has been paused</h1><p>We\'ve detected unusual behavior.</p>',
  '/late-email': '<h1>Anmelden</h1><script>setTimeout(() => { document.body.insertAdjacentHTML("beforeend", \'<input id="email-input">\'); }, 5000)</script>',
  '/blank': '<h1>Anmelden</h1>',
};

(async () => {
  const server = http.createServer((req, res) => {
    const body = PAGES[req.url.split('?')[0]];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><body>${body || 'not found'}</body></html>`);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage();
    const run = async (graph, url, vars = {}) => {
      if (url) await page.goto(base + url);
      const logs = [];
      const task = {
        page, context: page.context(), signal: new AbortController().signal, inputs: {}, log: (level, text) => logs.push({ level, text }),
        profile: { id: 'fixture', persona: { identity: { email: 'fixture@example.test', password: 'pw' }, addresses: [{ postalCode: '10115' }] } },
        vars: new Map([['tmRegion', { site: 'ticketmaster.de', name: 'Germany' }], ['emailFillTries', 0], ['identity', { email: 'fixture@example.test' }], ['addresses', [{ postalCode: '10115' }]], ...Object.entries(vars)]),
      };
      const started = Date.now();
      let error;
      try { await runGraph(graph, task); } catch (e) { error = e; }
      return { error, ms: Date.now() - started, reached: task.vars.get('reached'), vars: task.vars, logs };
    };

    // ---- The 0.4.5 single script cannot outlast the limit.
    const single = original.nodes.find(n => n.id === 'n_anti2_check').config.script;
    assert.match(single, /Date\.now\(\) \+ 4000/, 'the sign-in check polls 4 s at a time');

    // ---- Sign-in wait.
    const wait = sub('n_anti2_check_w0', new Set([...ids('n_anti2_check'), 'n_anti2_branch', 'n_anti2_evidence', 'n_anti_fail']), { n_cmp_email_find: 'form' });
    let r = await run(wait, '/slow');
    assert.ifError(r.error);
    assert.equal(r.reached, 'form', 'form after 15 s');
    assert.equal(r.vars.get('tmScreen').kind, 'email');
    assert.ok(r.ms > 14000 && r.ms < 22000, `found ${r.ms} ms after start`);
    console.log(`PASS sign-in form after 15 s found (${r.ms} ms, ${evalCalls} checks so far)`);

    r = await run(wait, '/hop');
    assert.ifError(r.error);
    assert.equal(r.reached, 'form', 'form after a redirect');
    console.log(`PASS sign-in form after a redirect found (${r.ms} ms)`);

    r = await run(wait, '/hop-bap');
    assert.match(String(r.error && r.error.message), /Page evidence:.*browsing activity/i);
    console.log(`PASS pause page after a redirect stops the run (${r.ms} ms)`);

    const shortWait = sub('n_anti2_check_w0', new Set([...ids('n_anti2_check'), 'n_anti2_branch', 'n_anti2_evidence', 'n_anti_fail']), { n_cmp_email_find: 'form' }, (m) => { m.get('n_anti2_check_wleft').config.right = 2; });
    r = await run(shortWait, '/blank');
    assert.ifError(r.error);
    assert.equal(r.reached, 'form');
    assert.equal(r.vars.get('tmScreen').kind, 'none');
    assert.equal(r.vars.get('n_anti2_check_polls'), 2);
    console.log('PASS no form within the wait ends with "none" after the set number of checks');

    // ---- Email field tried again.
    const email = sub('n_email_tc', new Set([...ids('n_email_'), 'n_4ztsjjj0', ...ids('n_anti2_check'), 'n_anti2_branch', 'n_anti2_evidence', 'n_anti_fail', ...ids('n_cmp_email_')]), { n_tzhd7i6s: 'typed' }, (m) => {
      m.get('n_4ztsjjj0').config.timeoutMs = 3000;
      m.get('n_4ztsjjj0').config.cadenceMs = 0;
      m.get('n_anti2_check_wleft').config.right = 2;
    });
    r = await run(email, '/late-email');
    assert.ifError(r.error);
    assert.equal(r.reached, 'typed');
    assert.equal(await page.inputValue('#email-input'), 'fixture@example.test');
    assert.equal(r.vars.get('emailFillTries'), 1);
    assert.ok(r.logs.some(l => /Waiting for the sign-in page again/.test(l.text)));
    console.log(`PASS email field shown late is typed on the second go (${r.ms} ms)`);

    r = await run(email, '/blank');
    assert.match(String(r.error && r.error.message), /The sign-in page did not show the email field/);
    console.log(`PASS email field that never shows stops the run (${r.ms} ms)`);

    // ---- Postal code.
    const zip = sub('n_zip_check', new Set(['n_zip_check', 'n_zip_open', 'n_zip_skip_log', 'n_tgnrdtny']), { n_v4hxs2nq: 'terms' }, (m) => { m.get('n_tgnrdtny').config.cadenceMs = 0; });
    for (const [name, html, typed] of [
      ['open', '<input id="postalCode-input">', true],
      ['switched off (France on .de)', '<input id="postalCode-input" disabled>', false],
      ['absent', '<p>no postal code</p>', false],
    ]) {
      await page.setContent(`<body>${html}</body>`);
      r = await run(zip, null);
      assert.ifError(r.error);
      assert.equal(r.reached, 'terms', name);
      if (typed) assert.equal(await page.inputValue('#postalCode-input'), '10115');
      else {
        assert.ok(r.ms < 5000, `${name}: skipped after ${r.ms} ms`);
        assert.ok(r.logs.some(l => /Postal code: the field is .* skipping it/.test(l.text)), name);
      }
      console.log(`PASS postal code ${name}: ${typed ? 'typed' : `skipped in ${r.ms} ms`}`);
    }
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
