// Fixture test for the post-names gates in outlook 2.4.1: the risk/verify
// verdict hook (403 riskBlock, 200 continue, Arkose, HumanCaptcha), the Arkose
// blob read from the challenge iframe/challengeUrl, the HumanCaptcha
// press-and-hold + succeeded/failed retry loop, the load-block retry and the
// hotmail-domain guard. Everything is served locally; no Microsoft requests.
// Usage: node scripts/test-outlook-risk-gates.cjs <app-dir> [chrome-exe]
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
const RISK_PATH = '/9188040d-6c67-4c5b-b112-36a304b66dad/api/v1.0/risk/verify';

// Keep only nodes reachable from `start`, treating nodes in `stop` as terminal.
const trim = (g, start, stop) => {
  const stops = new Set(stop);
  const keep = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const id = queue.shift();
    if (stops.has(id)) continue;
    for (const e of g.edges.filter((e) => e.from === id)) {
      if (!keep.has(e.to)) { keep.add(e.to); queue.push(e.to); }
    }
  }
  g.start = start;
  g.nodes = g.nodes.filter((n) => keep.has(n.id));
  g.edges = g.edges.filter((e) => keep.has(e.from) && keep.has(e.to));
  return g;
};
const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const BLOCKED_403 = { error: { code: 'forbidden', message: 'AADSTS7005116: The request was blocked.', innerError: { code: 'riskBlock' } } };

(async () => {
  const framePages = {
    '/inner': '<!doctype html><body style="margin:0"><div id="px-captcha" tabindex="0" style="width:320px;height:102px;margin:0"><iframe title="Human verification challenge" style="width:100%;height:102px;border:0" src="/nested"></iframe></div></body>',
    '/nested': `<!doctype html><html><head><title>Human verification challenge</title></head><body style="margin:0"><div id="wrap" role="button" tabindex="0" style="width:318px;height:100px;display:flex;align-items:center;justify-content:center;background:#eee"><p>Press &amp; Hold</p></div>
      <script>
      var t0 = 0, ups = 0;
      var btn = document.getElementById('wrap');
      btn.addEventListener('pointerdown', function(){ t0 = Date.now(); });
      btn.addEventListener('pointerup', function(){
        var held = Date.now() - t0; ups++;
        if (ups === 1) window.top.postMessage({ type: 'failed' }, '*');
        else if (held >= 300) window.top.postMessage({ type: 'succeeded' }, '*');
      });
      </script></body></html>`,
  };

  const signupHtml = (opts) => `<!doctype html><html><head><title>${opts.title || 'Create your Microsoft account'}</title>
    <script nonce="abc123">window.__main = 1;</script></head>
    <body><h1>${opts.heading || 'Create your Microsoft account'}</h1>${opts.body || ''}${opts.iframe || ''}
    <script nonce="abc123">window.__triggerRisk = function(){ return fetch('https://login.microsoftonline.com${RISK_PATH}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); };</script>
    </body></html>`;

  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const openPage = async (opts) => {
    const context = await browser.newContext();
    await context.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.hostname === 'login.microsoftonline.com' && u.pathname === RISK_PATH) return route.fulfill(opts.risk);
      if (framePages[u.pathname]) return route.fulfill({ contentType: 'text/html', body: framePages[u.pathname] });
      if (u.hostname === 'signup.live.com' || u.hostname === 'outlook.live.com') {
        return route.fulfill({ contentType: 'text/html', body: signupHtml(opts) });
      }
      return route.fulfill({ contentType: 'text/html', body: '<html><body>ok</body></html>' });
    });
    const page = await context.newPage();
    await page.goto(opts.url || 'https://signup.live.com/signup?fluent=2', { waitUntil: 'domcontentloaded' });
    return { context, page };
  };
  const ctxFor = (page, inputs = {}, vars = {}) => ({
    page, context: page.context(),
    profile: { id: 'fixture', fingerprint: {}, persona: { identity: {}, addresses: [] }, proxy: {} },
    inputs, vars: new Map(Object.entries(vars)), log() {}, onNodeEnter() {}, runConfig: {}, proxyIp: '',
    signal: new AbortController().signal, accounts: { save: async () => ({}) }, captcha: { solve: async () => ({}) },
    progress() {}, setProgress() {}, emit() {}, report() {},
  });
  const armAndTrigger = async (page) => {
    const g = structuredClone(graph);
    trim(g, 'n_arm_blob', ['n_arm_blob']);
    await runGraph(g, ctxFor(page));
    await page.evaluate(() => window.__triggerRisk().then(() => 0)).catch(() => 0);
    const deadline = Date.now() + 5000;
    for (;;) {
      const attr = await page.evaluate(() => document.documentElement.getAttribute('data-sc-risk'));
      if (attr || Date.now() >= deadline) return attr;
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const runFromGate = async (page, stop, vars = {}) => {
    const g = structuredClone(graph);
    trim(g, 'n_sms_gate', stop);
    const ctx = ctxFor(page, {}, vars);
    let error = null;
    try {
      await Promise.race([runGraph(g, ctx), new Promise((_, rej) => setTimeout(() => rej(new Error('fixture timeout')), 25000))]);
    } catch (e) { error = e; }
    return { error, vars: Object.fromEntries(ctx.vars), g };
  };

  try {
    // 1. 403 riskBlock: verdict hooked, classified, explicit failure.
    {
      const { context, page } = await openPage({
        risk: json(403, BLOCKED_403),
        title: 'Account creation was blocked',
        body: '<p>We have detected some unusual activity and have blocked the creation of this account.</p>',
      });
      const attr = await armAndTrigger(page);
      assert(attr, 'main-world fetch hook published data-sc-risk');
      const parsed = JSON.parse(attr);
      assert.equal(parsed.status, 403);
      assert.equal(parsed.innerError, 'riskBlock');
      assert.equal(parsed.errorCode, 'forbidden');
      assert(parsed.errorMessage.includes('AADSTS7005116'));
      const r = await runFromGate(page, ['n_risk_block_fail']);
      assert(r.error, 'riskBlock fails the run');
      assert.match(r.error.message, /riskBlock/);
      assert.match(r.error.message, /AADSTS7005116/);
      assert.equal(r.vars.gateState, 'risk-block');
      await context.close();
      console.log('PASS 403 riskBlock: verdict hooked, classified risk-block, explicit failure');
    }

    // 2. 200 continue: skips the challenge, reaches backup/landing check.
    {
      const { context, page } = await openPage({
        risk: json(200, { state: 'continue' }),
        body: '<input type="email" aria-label="Backup email">',
      });
      const attr = await armAndTrigger(page);
      assert.equal(JSON.parse(attr).state, 'continue');
      const r = await runFromGate(page, ['n_backup']);
      assert.equal(r.error, null, 'continue path completes: ' + (r.error && r.error.message));
      assert.equal(r.vars.gateState, 'continue');
      assert.equal(r.vars.backupPage, 'present', 'routed to the backup/landing step');
      await context.close();
      console.log('PASS 200 continue: skips challenge, routes to backup/landing step');
    }

    // 3. Arkose: challengeUrl recorded verbatim; blob read with + / = intact.
    {
      const blob = 'HvgKurW46XzlpIFv.sK2QmE6xWknxt8D+WpeO7L9Ns2D0CYdHzk+CKkxVlGnMbRSnn9ZR0q6ZhPS2g4Q7VhVOHXbb9=';
      const challengeUrl = 'https://iframe.arkoselabs.com/B7D8911C-5CC8-A9A3-35B0-554ACEE604DA/index.html?data=' + blob + '&mkt=en-US&uitheme=sisu_light';
      const { context, page } = await openPage({
        risk: json(200, { state: 'riskChallengeRequired', challengeDetails: { challengeType: 'Arkose', challengeMetadata: { challengeUrl } } }),
        iframe: `<iframe id="enforcementFrame" style="width:320px;height:102px" src="${challengeUrl}"></iframe>`,
      });
      const parsed = JSON.parse(await armAndTrigger(page));
      assert.equal(parsed.challengeType, 'Arkose');
      assert.equal(parsed.challengeUrl, challengeUrl, 'challengeUrl kept verbatim');
      const r = await runFromGate(page, ['n_get_blob']);
      assert.equal(r.error, null, 'arkose path completes: ' + (r.error && r.error.message));
      assert.equal(r.vars.gateState, 'captcha-arkose');
      assert.equal(r.vars.arkoseBlob, blob, 'blob decoded with + / = intact');
      await context.close();
      console.log('PASS Arkose: challengeUrl hooked; blob read with + / = intact');
    }

    // 3b. Arkose fallback from iframe src when risk body carries no challenge metadata.
    {
      const blob = 'GPRxwWjqoM+d8SmW.XOahJFEBtYa+kqozesSaNlQjMCIiCZVREgEmog9rHcTHz+0=';
      const src = 'https://iframe.arkoselabs.com/B7D8911C-5CC8-A9A3-35B0-554ACEE604DA/index.html?data=' + blob + '&mkt=en-US';
      const { context, page } = await openPage({
        risk: json(200, { state: 'riskChallengeRequired' }),
        iframe: `<iframe style="width:320px;height:102px" src="${src}"></iframe>`,
      });
      await armAndTrigger(page);
      const r = await runFromGate(page, ['n_get_blob']);
      assert.equal(r.error, null, 'fallback path completes: ' + (r.error && r.error.message));
      assert.equal(r.vars.gateState, 'captcha-arkose', 'classified from DOM iframe');
      assert.equal(r.vars.arkoseBlob, blob, 'blob read from iframe src with + / = intact');
      await context.close();
      console.log('PASS Arkose fallback: blob read from iframe src, + / = intact');
    }

    // 4. HumanCaptcha: press-and-hold, first hold failed -> retry -> succeeded -> backup.
    {
      const { context, page } = await openPage({
        risk: json(200, { state: 'riskChallengeRequired', challengeDetails: { challengeType: 'HumanCaptcha', challengeMetadata: { challengeUrl: 'https://iframe.hsprotect.net/index.html?app_id=PXzC5j78di&session_id=fixture' } } }),
        title: "Let's prove you're human",
        heading: 'Press and hold the button.',
        body: '<input type="email" aria-label="Backup email">',
        iframe: '<iframe data-testid="humanCaptchaIframe" title="Verification challenge" src="https://signup.live.com/inner" style="width:320px;height:102px;border:0"></iframe>',
      });
      const parsed = JSON.parse(await armAndTrigger(page));
      assert.equal(parsed.challengeType, 'HumanCaptcha');
      const g = structuredClone(graph);
      trim(g, 'n_sms_gate', ['n_backup']);
      g.nodes.find((n) => n.id === 'n_human_click').config.delayMs = 900;
      g.nodes.find((n) => n.id === 'n_human_dwell').config.ms = 400;
      const ctx = ctxFor(page);
      const error = await Promise.race([
        runGraph(g, ctx).then(() => null, (e) => e),
        new Promise((_, rej) => setTimeout(() => rej(new Error('human fixture timeout')), 35000)),
      ]);
      assert.equal(error, null, 'HumanCaptcha retry loop completes: ' + (error && error.message));
      assert.equal(ctx.vars.get('gateState'), 'captcha-human');
      assert.equal(ctx.vars.get('humanState'), 'ok', 'second hold succeeded');
      assert.equal(String(ctx.vars.get('humanTries')), '1', 'one retry used');
      assert.equal(ctx.vars.get('backupPage'), 'present', 'continues to backup/landing');
      const probe = structuredClone(graph);
      probe.nodes = [{ id: 'probe', kind: 'evaluate', position: { x: 0, y: 0 }, config: { into: 'msgs', script: 'return (window.__scMsgs || []).map(function(m){ return m.type; });' } }];
      probe.edges = [];
      probe.start = 'probe';
      const probeCtx = ctxFor(page);
      await runGraph(probe, probeCtx);
      const types = probeCtx.vars.get('msgs') || [];
      assert(types.includes('failed') && types.includes('succeeded'), 'failed then succeeded observed: ' + JSON.stringify(types));
      await context.close();
      console.log('PASS HumanCaptcha: press-and-hold, failed -> retry -> succeeded, continues');
    }

    // 5. SMS gate: classified and fails with an explicit SMS message.
    {
      const { context, page } = await openPage({
        risk: json(200, { state: 'continue' }),
        heading: 'When you need to prove it is you',
        body: '<p>When you need to prove it is you, we text you a code.</p>',
      });
      // No risk hook on this page: classification must come from the DOM.
      const r = await runFromGate(page, ['n_sms_gate_sms_fail']);
      assert(r.error, 'sms gate fails the run');
      assert.equal(r.vars.gateState, 'sms-gate');
      assert.match(r.error.message, /SMS\/phone verification gate/);
      await context.close();
      console.log('PASS sms-gate: DOM classification fails with explicit SMS message');
    }

    // 6. Load block: first load returns blocked for one retry, second throws.
    {
      const { context, page } = await openPage({ risk: json(200, { state: 'continue' }), title: 'Account creation was blocked' });
      const g = structuredClone(graph);
      trim(g, 'n_gate_form', ['n_gate_form']);
      const first = ctxFor(page, {}, { gateTries: '0' });
      await runGraph(g, first);
      const gateVal = first.vars.get('gate') || {};
      assert.equal(gateVal.state || first.vars.get('gate.state'), 'blocked', 'first blocked load asks for a retry');
      assert.equal(String(gateVal.tries || first.vars.get('gate.tries')), '1', 'tries incremented');
      g.variables.find((v) => v.name === 'gateTries').initial = '1';
      const second = ctxFor(page, {}, { gateTries: '1' });
      await assert.rejects(runGraph(g, second), /blocked at load after one retry/);
      await context.close();
      console.log('PASS load gate: blocked title retries once, second block fails');
    }

    // 7. hotmailDomain guard: explicit failure when @hotmail.com is not offered; picks it when offered.
    {
      const { context, page } = await openPage({
        risk: json(200, { state: 'continue' }),
        body: '<input name="email"><button id="domainDropdownId">@outlook.com</button><div role="option">@outlook.com</div><div role="option">@outlook.in</div>',
      });
      const runDomain = async (want) => {
        const g = structuredClone(graph);
        g.nodes = g.nodes.filter((n) => n.id === 'n_domain');
        g.edges = [];
        g.start = 'n_domain';
        const ctx = ctxFor(page, {}, { wantDomain: want });
        await runGraph(g, ctx);
        return ctx.vars.get('pickedDomain');
      };
      await assert.rejects(() => runDomain('hotmail.com'), /hotmail\.com was requested but the dropdown only offered/, 'hotmail guard fails clearly');
      assert.equal(await runDomain('outlook.com'), 'outlook.com', 'outlook.com still selected normally');
      await page.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<div role="option">@hotmail.com</div>'); });
      assert.equal(await runDomain('hotmail.com'), 'hotmail.com', 'hotmail.com picked when offered');
      await context.close();
      console.log('PASS hotmail guard: fails when not offered, picks hotmail.com when offered');
    }

    console.log('\nall outlook risk-gate fixtures OK');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; });
