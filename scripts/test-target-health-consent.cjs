// Fixture test for Target's "Health Data Consent" pop-up (shown to visitors
// Target places in Virginia). Runs the published scripts and selectors against
// a local page served as www.target.com; nothing reaches Target.
// Usage: node scripts/test-target-health-consent.cjs <app-dir> [chrome-exe]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(path.join(path.resolve(process.argv[2]), 'node_modules/playwright-core'));
const graph = JSON.parse(fs.readFileSync(path.join(__dirname, '../tasks/target.arcana-task.json'), 'utf8')).graph;
const EMAIL = 'fixture.person@example.com';
const config = (id) => graph.nodes.find((n) => n.id === id).config;
const script = (id) => config(id).script.replaceAll('{{identity.email}}', EMAIL).replaceAll('{{identity.dob}}', '1990-11-04');

const token = (st) => `h.${Buffer.from(JSON.stringify({ sut: 'G', pro: { st } })).toString('base64url')}.s`;
// popupAfter: ms until the pop-up opens, null = never. The dialog comes first in
// the document, so a loose "Continue" selector would find its button first.
const pageHtml = ({ popupAfter }) => `<!doctype html><title>Login: Target</title><div id="portal"></div>
<h1>Sign in or create account</h1><input name="username"><button id="go">Continue</button>
<script>
  window.clicks=[];
  document.getElementById('go').onclick=()=>{clicks.push('go');setTimeout(()=>{document.querySelector('h1').insertAdjacentHTML('afterend','<input name="firstnamecreateaccount">');},200);};
  const KEY='app.store.@web/privacy-engine';
  window.openPopup=()=>{ if(localStorage.getItem(KEY)) return;
    document.getElementById('portal').innerHTML='<div role="dialog" style="position:fixed;inset:0;background:#0008"><h2>Health Data Consent</h2><p>Some information may be health data.</p><button id="VA_HEALTH_CONSENT_BUTTON">Continue shopping</button></div>';
    const b=document.getElementById('VA_HEALTH_CONSENT_BUTTON'); b.focus();
    b.onclick=()=>{clicks.push('health');localStorage.setItem(KEY,JSON.stringify({value:{approvedBanners:['va-health-law']}}));setTimeout(()=>{document.getElementById('portal').innerHTML='';},250);};
  };
  ${popupAfter === null ? '' : `setTimeout(openPopup, ${popupAfter});`}
</script>`;

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const open = async (state, popupAfter) => {
    const context = await browser.newContext();
    if (state) await context.addCookies([{ name: 'idToken', value: token(state), domain: '.target.com', path: '/' }]);
    await context.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: pageHtml({ popupAfter }) }));
    const page = await context.newPage();
    await page.goto('https://www.target.com/login');
    const run = async (id) => { const t = Date.now(); const value = await page.evaluate(`(async () => { ${script(id)} })()`); return { value, ms: Date.now() - t }; };
    const clicks = () => page.evaluate('window.clicks');
    return { page, run, clicks };
  };
  const input = 'input[name="username"]';
  try {
    // Virginia, pop-up arrives 3 s after the page: wait for it, close it, and Continue submits.
    let t = await open('VA', 3000);
    assert.equal((await t.run('n_health')).value, 'dismissed');
    await t.page.fill(input, EMAIL);
    assert.equal((await t.run('n_healthemail')).value, 'clear');
    await t.page.click(config('n_continue').selector, { timeout: 3000 });
    assert.equal((await t.run('n_emailcheck')).value, 'profile');
    assert.deepEqual(await t.clicks(), ['health', 'go']);
    // Already accepted in this browser: no second wait.
    await t.page.reload();
    const again = await t.run('n_health');
    assert.equal(again.value, 'already-dismissed');
    assert.ok(again.ms < 1000, `${again.ms} ms`);
    console.log('virginia: closed, Continue submitted, not repeated');

    // Opens while the address is being typed: close it and restore the address.
    t = await open('VA', null);
    await t.page.fill(input, EMAIL.slice(0, 6));
    await t.page.evaluate('openPopup()');
    assert.equal((await t.run('n_healthemail')).value, 'dismissed-email-retyped');
    assert.equal(await t.page.inputValue(input), EMAIL);
    console.log('mid-typing: closed, address restored');

    // Opens after Continue, or on the earlier and later steps: their loops close it.
    for (const [id, expected] of [['n_consent', 'consent-done'], ['n_signin', 'signin']]) {
      t = await open('VA', 0);
      await t.page.waitForSelector('#VA_HEALTH_CONSENT_BUTTON');
      assert.equal((await t.run(id)).value, expected);
      assert.ok((await t.clicks()).includes('health'), id);
    }
    for (const [id, next, expected] of [['n_emailcheck', '<input name="firstnamecreateaccount">', 'profile'], ['n_waitotp', '<p>We sent your code</p>', 'otp']]) {
      t = await open('VA', 0);
      await t.page.waitForSelector('#VA_HEALTH_CONSENT_BUTTON');
      await t.page.evaluate((html) => document.body.insertAdjacentHTML('beforeend', html), next);
      assert.equal((await t.run(id)).value, expected);
      assert.deepEqual(await t.clicks(), ['health'], id);
    }
    console.log('other steps: closed');

    // Everyone else is not slowed down.
    t = await open('TX', null);
    const texas = await t.run('n_health');
    assert.equal(texas.value, 'not-needed');
    assert.ok(texas.ms < 1000, `${texas.ms} ms`);
    t = await open(null, null);
    const unknown = await t.run('n_health');
    assert.equal(unknown.value, 'not-shown');
    assert.ok(unknown.ms < 4000, `${unknown.ms} ms`);
    console.log(`no pop-up: ${texas.ms} ms with a known state, ${unknown.ms} ms without`);
    console.log('ok');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
