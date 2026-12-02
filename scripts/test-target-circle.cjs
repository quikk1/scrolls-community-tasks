// Fixture test for Target's "Join Target Circle" interstitial in n_waitotp.
// All content is a local fixture; there are no Target requests.
// Usage: node scripts/test-target-circle.cjs <app-dir> [chrome-exe]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(path.join(path.resolve(process.argv[2]), 'node_modules/playwright-core'));
const graph = JSON.parse(fs.readFileSync(path.join(__dirname, '../tasks/target.arcana-task.json'), 'utf8')).graph;
const script = graph.nodes.find((n) => n.id === 'n_waitotp').config.script.replace('{{identity.dob}}', '1990-11-04');

const circle = (joinWorks) => `
<h2>Access to automatic deals</h2>
<label for="bday">Birthday (MM/DD) (Optional)</label><input id="bday" name="birthday">
<p>Enter your birthday to get a 5% off gift every year!</p>
<button id="join">Join for free</button><button id="dont">Don't join</button><button id="later">Maybe later</button>
<script>
  window.joinWorks=${joinWorks}; window.clicks=[];
  function next(){ document.body.innerHTML='<h1>We sent your code</h1><input id="otp" name="code">'; }
  document.getElementById('join').onclick=function(){ clicks.push('join'); window.bdayAtJoin=document.getElementById('bday').value; if(joinWorks) setTimeout(next,300); };
  document.getElementById('later').onclick=function(){ clicks.push('later'); setTimeout(next,300); };
  document.getElementById('dont').onclick=function(){ clicks.push('dont'); setTimeout(next,300); };
</script>`;

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage();
    const run = () => page.evaluate(`(async () => { ${script} })()`);

    // Birthday filled as MM/DD from the identity DOB, then Join for free, then the OTP screen.
    await page.setContent(circle(true));
    assert.equal(await run(), 'otp');
    assert.deepEqual(await page.evaluate('window.clicks'), ['join']);
    assert.equal(await page.evaluate('window.bdayAtJoin'), '11/04');
    console.log('join path: join (birthday 11/04)');

    // Join does nothing (e.g. validation) -> falls back to Maybe later after two tries.
    await page.setContent(circle(false));
    assert.equal(await run(), 'otp');
    assert.deepEqual(await page.evaluate('window.clicks'), ['join', 'join', 'later']);
    console.log('fallback path: join, join, later');
    console.log('ok');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
