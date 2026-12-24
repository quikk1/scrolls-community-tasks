// tm 0.4.10 on local fixtures (no Ticketmaster requests):
// - US postal codes that lost their leading zero are padded to 5 digits;
//   other countries and full codes are typed as they are.
// - A postal code Ticketmaster marks invalid stops the run before Next.
// - "Your session was interrupted, please wait 60 seconds ..." on the email
//   code: the run waits, clicks "Request a new code" and checks again (3
//   times at most), then waits for the code.
// - Chrome's "Your connection is not private" page counts as a block page,
//   and its stop names the proxy certificate.
// Usage: node scripts/test-tm-zip-interrupt-cert.cjs <app-dir> [chrome-exe]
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
const byId = new Map(original.nodes.map(n => [n.id, n]));
const ids = (prefix) => original.nodes.filter(n => n.id.startsWith(prefix)).map(n => n.id);
registerNode({ kind: 'test.mark', execute: async ({ config }) => ({ setVars: { reached: config.name } }) });

const sub = (start, keep, markers, tweak) => {
  const graph = structuredClone(original);
  graph.start = start;
  graph.nodes = graph.nodes.filter(n => keep.has(n.id));
  for (const name of new Set(Object.values(markers))) graph.nodes.push({ id: `mark_${name}`, kind: 'test.mark', config: { name }, position: { x: 0, y: 0 } });
  graph.edges = graph.edges
    .filter(e => keep.has(e.from) && (keep.has(e.to) || markers[e.to]))
    .map(e => (markers[e.to] ? { ...e, to: `mark_${markers[e.to]}` } : e));
  if (tweak) tweak(graph);
  return graph;
};
const run = async (graph, page, vars = {}, addresses) => {
  const logs = [];
  const task = {
    page, context: page && page.context(), signal: new AbortController().signal, inputs: {}, log: (level, text) => logs.push({ level, text }),
    profile: { id: 'fixture', persona: { identity: { email: 'fixture@example.test', password: 'pw' }, ...(addresses ? { addresses } : {}) } },
    vars: new Map([['tmRegion', { site: 'ticketmaster.com', name: 'United States' }], ['tmEmail', 'fixture@example.test'], ...Object.entries(vars)]),
  };
  let error;
  try { await runGraph(graph, task); } catch (e) { error = e; }
  return { error, reached: task.vars.get('reached'), vars: task.vars, logs };
};

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage();

    // ---- Postal code value.
    const zip = sub('n_zip_raw', new Set([...ids('n_zip_raw'), ...ids('n_zip_cc'), ...ids('n_zip_fix'), ...ids('n_zip_set'), ...ids('n_zip_pad'), 'n_tgnrdtny']), { n_v4hxs2nq: 'terms' });
    const CASES = [
      ['US', '8062', '08062', true],
      ['US', 8062, '08062', true],
      ['United States', '501', '00501', true],
      ['US', '2108-1234', '02108-1234', true],
      ['US', '80634', '80634', false],
      ['US', '80634-0001', '80634-0001', false],
      ['AU', '2000', '2000', false],
      ['DK', '8000', '8000', false],
      ['GB', 'SW1A 1AA', 'SW1A 1AA', false],
    ];
    for (const [country, postalCode, want, padded] of CASES) {
      await page.setContent('<input id="postalCode-input">');
      const r = await run(zip, page, {}, [{ country, postalCode }]);
      assert.ifError(r.error);
      assert.equal(r.reached, 'terms');
      assert.equal(await page.inputValue('#postalCode-input'), want, `${country} ${postalCode}`);
      assert.equal(r.logs.some(l => /had lost its leading zero/.test(l.text)), padded, `${country} ${postalCode} log`);
    }
    console.log('PASS US postal codes get their leading zero back; others are typed as they are');

    // ---- Postal code refused before Next.
    const zipv = sub('n_zipv_check', new Set(ids('n_zipv_')), { n_cmp_signup_find: 'next' });
    const FORM = (extra, invalid) => `<div><label>Zip/Postal Code</label><div><input id="postalCode-input" value="8062" ${invalid ? 'aria-invalid="true"' : ''}>${extra}</div></div><div>Country of Residence</div>`;
    await page.setContent(FORM('<div><span>Please enter a valid zip code. Country zip code standards apply.</span></div>'));
    let r = await run(zipv, page, { tmZipCountry: 'US' });
    assert.match(String(r.error && r.error.message), /refused the postal code '8062' \(Please enter a valid zip code\. Country zip code standards apply\.\); the profile's address is in 'US'/);
    await page.setContent(FORM('', true));
    r = await run(zipv, page, { tmZipCountry: 'US' });
    assert.match(String(r.error && r.error.message), /refused the postal code '8062' \(marked invalid\)/);
    await page.setContent(FORM(''));
    r = await run(zipv, page, {});
    assert.ifError(r.error);
    assert.equal(r.reached, 'next');
    await page.setContent('<div>No postal code on this form</div>');
    r = await run(zipv, page, {});
    assert.equal(r.reached, 'next');
    console.log('PASS a postal code Ticketmaster marks invalid stops the run before Next; a valid or missing one goes on');

    // ---- Session interrupted on the email code.
    const ei = sub('n_ei0', new Set(ids('n_ei')), { n_hsne8h0q: 'wait-code' }, (g) => {
      g.nodes.find(n => n.id === 'n_ei_wait').config.ms = 50;
      g.nodes.find(n => n.id === 'n_ei_settle').config.ms = 50;
    });
    assert.equal(byId.get('n_ei_wait').config.ms, 65000);
    const MODAL = (fixes) => `<div id="m"><h2>Verify Your Email</h2><p>Please enter the code sent to x@example.test.</p><input id="otp-input-input">
      <div id="err">Your session was interrupted, please wait 60 seconds and click 'Request a new code' below.</div>
      <p>Haven't received your code? <a href="#" id="resend">Request a new code.</a></p></div>
      <script>window.clicks = 0; document.getElementById('resend').addEventListener('click', (e) => { e.preventDefault(); window.clicks++; if (${fixes}) document.getElementById('err').remove(); });</script>`;
    await page.setContent(MODAL(true));
    r = await run(ei, page);
    assert.ifError(r.error);
    assert.equal(r.reached, 'wait-code');
    assert.equal(Number(r.vars.get('eiTries')), 1);
    assert.equal(await page.evaluate(() => window.clicks), 1);
    assert.ok(r.logs.some(l => l.level === 'warn' && /Your session was interrupted.*waiting 65 s, then requesting a new code/.test(l.text)), JSON.stringify(r.logs));
    await page.setContent(MODAL(false));
    r = await run(ei, page);
    assert.match(String(r.error && r.error.message), /kept interrupting the email code step for fixture@example.test .*after 3 new codes/);
    assert.equal(await page.evaluate(() => window.clicks), 3);
    await page.setContent('<h2>Verify Your Email</h2><input id="otp-input-input"><a href="#">Request a new code.</a>');
    r = await run(ei, page);
    assert.equal(r.reached, 'wait-code');
    assert.equal(Number(r.vars.get('eiTries')), 0);
    assert.ok(!r.logs.some(l => /Step failed/.test(l.text)));
    await page.setContent('<div>Ihre Sitzung wurde unterbrochen. Bitte warten Sie 60 Sekunden.</div><button onclick="this.previousElementSibling.remove()">Neuen Code anfordern</button>');
    r = await run(ei, page);
    assert.equal(r.reached, 'wait-code');
    assert.equal(Number(r.vars.get('eiTries')), 1);
    console.log('PASS session interrupted: waits, requests a new code, checks again (3 at most), then waits for the code');

    // ---- Chrome's certificate error page.
    const INTERSTITIAL = '<title>Privacy error</title><h1>Your connection is not private</h1><p>Attackers might be trying to steal your information from <b>auth.ticketmaster.com</b>.</p><button>Advanced</button><button>Back to safety</button>';
    for (const id of ['n_anti_check', 'n_anti2_check', 'n_anti3_check', 'n_bap_email_screen', 'n_bap_signup_screen', 'n_bap_code_screen', 'n_rs_screen']) {
      const src = byId.get(id).config.script.match(/const BLOCK = (\/.*\/i);/)[1];
      const re = eval(src);
      assert.ok(re.test('Your connection is not private') && re.test('Privacy error') && re.test('Your Browsing Activity Has Been Paused'), id);
      assert.ok(!re.test('Create your account'), id);
    }
    await page.setContent(INTERSTITIAL);
    const screen = byId.get('n_bap_email_screen').config.script.replace(/Date\.now\(\) \+ \d+/, 'Date.now() + 1500').replace(/\{\{[^}]+\}\}/g, '');
    const found = await page.evaluate(`(async () => { ${screen} })()`);
    assert.equal(found.kind, 'blocked');
    assert.match(found.text, /Your connection is not private/);
    const bapStop = sub('n_cert_bap', new Set(['n_cert_bap', 'n_cert_bap_fail', 'n_bap_fail']), {});
    r = await run(bapStop, page, { tmScreen: { kind: 'blocked', step: 'after the email address was entered', text: found.text } });
    assert.match(String(r.error && r.error.message), /proxy served a bad security certificate for Ticketmaster \(Chrome showed "Your connection is not private" after the email address was entered\).*Check or replace the proxy/);
    r = await run(bapStop, page, { tmScreen: { kind: 'blocked', step: 'after the email address was entered', text: 'Your Browsing Activity Has Been Paused' } });
    assert.match(String(r.error && r.error.message), /browsing activity has been paused/);
    const antiStop = sub('n_cert_anti', new Set(['n_cert_anti', 'n_cert_anti_fail', 'n_anti_fail']), {});
    r = await run(antiStop, page, { blockMessage: 'Your connection is not private | Attackers might be trying' });
    assert.match(String(r.error && r.error.message), /bad security certificate/);
    r = await run(antiStop, page, { blockMessage: 'Access Denied' });
    assert.match(String(r.error && r.error.message), /displayed a visible blocking message/);
    for (const id of ['n_anti_fail', 'n_bap_fail']) assert.ok(original.edges.filter(e => e.to === id).every(e => e.from.startsWith('n_cert_')), `${id} only through the certificate check`);
    console.log('PASS Chrome\'s certificate error page is a block page; its stop names the proxy certificate');
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
