// After the phone step: the passkey prompt is dismissed whichever screen comes
// first (straight to "Add a Passkey", a "next" screen first, or no prompt), and
// "Add Passkey" is never clicked. Local fixtures only.
// Usage: node scripts/test-tm-passkey.cjs <app-dir> [chrome-exe]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appDir = path.resolve(process.argv[2]);
const dist = path.join(appDir, 'dist-electron');
const { chromium } = require(path.join(appDir, 'node_modules/playwright-core'));
const childRegistry = require.resolve(path.join(dist, 'child-registry.js'));
require.cache[childRegistry] = { id: childRegistry, filename: childRegistry, loaded: true, exports: { registerChild() { throw Error('fixture forbids children'); } } };
const { runGraph, registerNode } = require(path.join(dist, 'graph-runtime.js'));
require(path.join(dist, 'graph-nodes-core.js'));
let saves;
registerNode({ kind: 'accounts.save', execute: async ({ config, resolve }) => { saves.push(resolve(config)); return {}; } });
const graph = JSON.parse(fs.readFileSync(path.join(__dirname, '../tasks/tm.arcana-task.json'), 'utf8')).graph;
const US_REGION = graph.nodes.find(n => n.id === 'n_region_pick').config.data._US;
for (const id of ['n_p39zycof', 'n_pk_tc', 'n_n5bxd4po']) assert.ok(!graph.nodes.some(n => n.id === id), `${id} removed`);
graph.start = 'n_post_init';
const keep = new Set(['n_home_tc', 'n_home_wait', 'n_glvj5zbl', 'n_oxam0g94', 'n_xqa6szaz', 'n_3p7ytqzv', 'n_gpectape', 'n_saved_log', 'n_dw22rs3k', 'n_unconf_branch', 'n_unconf_log']);
for (const n of graph.nodes) if (n.id.startsWith('n_post_')) keep.add(n.id);
graph.nodes = graph.nodes.filter(n => keep.has(n.id));
graph.edges = graph.edges.filter(e => keep.has(e.from) && keep.has(e.to));
const jwt = `e30.${Buffer.from(JSON.stringify({ email: 'confirmed@example.test', email_verified_at: 1, phone_number_verified_at: 1 })).toString('base64url')}.fixture`;

const EXCHANGE = "location.href='https://identity.ticketmaster.com/exchange?code=fixture'";
const hit = id => `fetch('/hit?${id}')`;
const PASSKEY = (dismiss) => `<h1>ADD A PASSKEY</h1><p>Sign in quickly and securely without entering your password</p>
  <button id="add" data-bdd="next-button" onclick="${hit('add')}">Add Passkey</button>${dismiss}`;
const pages = {
  // The reported case: the code is accepted and "Add a Passkey" shows at once.
  direct: PASSKEY(`<button id="no" onclick="${hit('no')};setTimeout(()=>{${EXCHANGE}},1500)"><span>
      Not Right Now </span></button>`),
  // Dismiss rendered as a link-styled role=button, shown after a delay.
  link: `<div id="slot"></div><script>setTimeout(()=>{slot.innerHTML=${JSON.stringify(PASSKEY(`<a href="#" role="button" id="no" onclick="event.preventDefault();${hit('no')};setTimeout(()=>{${EXCHANGE}},800)">Not right now</a>`))}},2500)</script>`,
  // A confirmation screen with a "next" button first, then the prompt.
  next: `<button data-bdd="next-button" id="next">Continue</button><script>
    next.onclick=()=>{${hit('next')};document.body.innerHTML=${JSON.stringify(PASSKEY(`<button id="no" onclick="${hit('no')};setTimeout(()=>{${EXCHANGE}},4000)">Not Right Now</button>`))};};</script>`,
  // No prompt at all: the site signs in on its own.
  none: `<p>Signing you in</p><script>setTimeout(()=>{${EXCHANGE}},1000)</script>`,
};

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const run = async (name) => {
      const hits = [];
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.route('https://auth.ticketmaster.com/**', route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/hit') { hits.push(url.search.slice(1)); return route.fulfill({ body: '' }); }
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${pages[name]}</body></html>` });
      });
      await page.route('https://identity.ticketmaster.com/exchange**', route => route.fulfill({ status: 302, headers: { location: 'https://www.ticketmaster.com/', 'set-cookie': `id-token=${jwt}; Domain=ticketmaster.com; Path=/; Secure; SameSite=None` } }));
      await page.route('https://identity.ticketmaster.com/json/**', route => route.fulfill({ contentType: 'application/json', body: '{}' }));
      await page.route('https://www.ticketmaster.com/**', route => route.fulfill({ contentType: 'text/html', body: '<main>home</main>' }));
      await page.goto('https://auth.ticketmaster.com/');
      saves = [];
      const logs = [];
      const task = { page, context, profile: { id: 'fixture', persona: { identity: { email: 'confirmed@example.test', password: 'fixture-password' }, addresses: [] } }, inputs: {}, vars: new Map([['tmRegion', US_REGION], ['tmEmail', 'confirmed@example.test']]), log(level, text) { logs.push({ level, text }); }, signal: new AbortController().signal };
      const started = Date.now();
      await runGraph(graph, task);
      const seconds = (Date.now() - started) / 1000;
      await context.close();
      assert.equal(saves.length, 1, name);
      assert.equal(saves[0].status, 'verified', name);
      assert.ok(!logs.some(l => /did not return to the homepage/.test(l.text)), `${name}: reached the home page by itself`);
      assert.ok(!hits.includes('add'), `${name}: Add Passkey never clicked`);
      return { hits, seconds };
    };

    const direct = await run('direct');
    assert.deepEqual(direct.hits, ['no']);
    assert.ok(direct.seconds < 25, `direct took ${direct.seconds}s`);
    console.log(`PASS straight to "Add a Passkey": Not Right Now clicked, account saved (${direct.seconds.toFixed(1)}s)`);

    const link = await run('link');
    assert.deepEqual(link.hits, ['no']);
    console.log('PASS dismiss shown later as a role=button link: clicked, not Add Passkey');

    const next = await run('next');
    assert.deepEqual(next.hits, ['next', 'no']);
    console.log('PASS "next" screen first, then the prompt');

    const none = await run('none');
    assert.deepEqual(none.hits, []);
    console.log('PASS no prompt: goes on once the site signs in');
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
