// Ticketmaster's "browsing activity has been paused" page at each sign-up
// step, on local fixtures: the run stops as soon as the page shows (also when
// it renders late), keeps a created account as unverified, and carries on
// when the step's own control shows. Consent copy that mentions browsing
// activity does not count. The Database is a fixture; no Ticketmaster requests.
// Usage: node scripts/test-tm-bap.cjs <app-dir> [chrome-exe]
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

let saves;
registerNode({ kind: 'accounts.save', execute: async ({ config, resolve }) => { saves.push(resolve(config)); return {}; } });

// One screen check: from its evaluate node to the stop nodes; the step that
// would follow it is replaced by a "passed" marker.
const sub = (screen, branch, next) => {
  const graph = structuredClone(original);
  // 0.4.6: each wait is a loop of short checks (screen_w*).
  const loop = original.nodes.map(n => n.id).filter(id => id.startsWith(`${screen}_w`));
  const keep = new Set([screen, ...loop, branch, 'n_bap_fail', 'n_bap_keep', 'n_bap_keep_log', 'n_anti2_evidence', 'n_anti_fail', 'n_cert_anti', 'n_cert_anti_fail', 'n_cert_bap', 'n_cert_bap_fail']);
  graph.start = loop.length ? `${screen}_w0` : screen;
  graph.nodes = graph.nodes.filter(n => keep.has(n.id));
  graph.nodes.push({ id: 'passed', kind: 'noop', config: {}, position: { x: 0, y: 0 } });
  graph.edges = graph.edges.filter(e => keep.has(e.from) && (keep.has(e.to) || e.to === next)).map(e => e.to === next ? { ...e, to: 'passed' } : e);
  for (const n of graph.nodes) if (n.kind === 'evaluate') n.config.script = n.config.script.replace(/Date\.now\(\) \+ \d+/, 'Date.now() + 4000');
  return graph;
};
const STEPS = [
  { name: 'sign-in', screen: 'n_anti2_check', branch: 'n_anti2_branch', next: 'n_4ztsjjj0', ok: '<input id="email-input">', keeps: false, error: /Page evidence:.*browsing activity/ },
  { name: 'after email', screen: 'n_bap_email_screen', branch: 'n_bap_email_blocked', next: 'n_ar_check', ok: '<input id="firstName-input"><input id="password-input" type="password">', keeps: false, error: /paused.*after the email address was entered/ },
  { name: 'after sign-up', screen: 'n_bap_signup_screen', branch: 'n_bap_signup_blocked', next: 'n_ve_tc', ok: '<button data-bdd="verify-email-button">Meine Emailadresse verifizieren</button>', keeps: true, error: /paused.*after the sign-up form was submitted/ },
  { name: 'after email code', screen: 'n_bap_code_screen', branch: 'n_bap_code_blocked', next: 'n_1m6xjm70', ok: '<button data-bdd="verify-phone-button">Mein Telefon hinzufügen</button>', keeps: true, error: /paused.*after the email code was submitted/ },
];
const BAP = '<div class="right"><h1>Your browsing activity has been paused</h1><p>We\'ve detected unusual behavior on either your network or your browser.</p><p>78.43.49.61</p></div>';
const CONSENT = '<p>We and our partners use cookies to understand your browsing activity and improve the site.</p>';

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage();
    for (const step of STEPS) {
      const graph = sub(step.screen, step.branch, step.next);
      const run = async (html, lateHtml) => {
        saves = [];
        await page.setContent(`<body>${html}</body>`);
        if (lateHtml) await page.evaluate(h => setTimeout(() => { document.body.innerHTML = h; }, 1500), lateHtml);
        const task = {
          page, context: page.context(), signal: new AbortController().signal, inputs: {}, log() {},
          profile: { id: 'fixture', persona: { identity: { email: 'fixture@example.test', password: 'fixture-password' } } },
          vars: new Map([['tmRegion', { site: 'ticketmaster.de', name: 'Germany' }]]),
        };
        const started = Date.now();
        let error;
        try { await runGraph(graph, task); } catch (e) { error = e; }
        return { error, ms: Date.now() - started, task };
      };

      const ok = await run(CONSENT + step.ok);
      assert.ifError(ok.error);
      assert.equal(ok.task.vars.get('tmScreen').kind === 'blocked', false);
      assert.deepEqual(saves, []);

      const late = await run('<p>Loading…</p>', BAP);
      assert.match(String(late.error && late.error.message), step.error);
      assert.ok(late.ms < 3500, `${step.name}: stopped ${late.ms} ms after start, soon after the late page`);
      assert.equal(saves.length, step.keeps ? 1 : 0);
      if (step.keeps) {
        assert.equal(saves[0].status, 'unverified');
        assert.equal(saves[0].site, 'ticketmaster.de');
        assert.equal(saves[0].session, true);
        assert.match(saves[0].notes, /paused the browser after .*browsing activity has been paused/);
      }

      const denied = await run('<h1>Access Denied</h1><p>Reference #18.4f3e1002.1797566053.1a2b3c</p>');
      assert.match(String(denied.error && denied.error.message), step.name === 'sign-in' ? /Access Denied/ : /Page: Access Denied/);
      console.log(`PASS ${step.name}: control passes, late pause page and Access Denied stop the run${step.keeps ? ' (account kept)' : ''}`);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
