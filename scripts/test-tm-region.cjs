// Region selection, end to end on the complete-flow fixture served as a
// non-US Ticketmaster site. Domain responses are simulated: no Ticketmaster
// requests, accounts, inboxes, or paid rentals.
// Usage: node scripts/test-tm-region.cjs <app-dir>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appDir = path.resolve(process.argv[2]), dist = path.join(appDir, 'dist-electron');
const { chromium } = require(path.join(appDir, 'node_modules/playwright-core'));
const child = require.resolve(path.join(dist, 'child-registry.js'));
require.cache[child] = { id: child, filename: child, loaded: true, exports: { registerChild() { throw Error('fixture forbids child execution'); } } };
const { runGraph, registerNode } = require(path.join(dist, 'graph-runtime.js'));
require(path.join(dist, 'graph-nodes-core.js'));
const bundle = JSON.parse(fs.readFileSync(path.join(__dirname, '../tasks/tm.arcana-task.json'), 'utf8'));
const graph = bundle.graph;
// Same signup/verification pages as the US complete-flow fixture.
const html = fs.readFileSync(path.join(__dirname, 'test-tm-complete-flow.cjs'), 'utf8').match(/const html=`([\s\S]*?)`;\r?\n/)[1];
for (const node of graph.nodes) {
  if (node.config.timeoutMs) node.config.timeoutMs = node.kind === 'elementExists' ? 80 : 2000;
  if (['fill', 'click'].includes(node.kind)) node.config.instant = true;
  if (node.kind === 'dwell') node.config.meanMs = 1;
}
let calls;
registerNode({ kind: 'accounts.pick', execute: async ({ config, resolve }) => { calls.picks.push(resolve(config)); throw Error('no matching account'); } });
registerNode({ kind: 'accounts.save', execute: async ({ config, resolve }) => { calls.saves.push(resolve(config)); return {}; } });
registerNode({ kind: 'imap.waitForMessage', execute: async () => ({ setVars: { emailCode: '123456' } }) });
registerNode({ kind: 'sms.rent', execute: async () => { calls.rents++; return { setVars: { phoneRent: { provider: 'fixture', activationId: 'fixture', phoneNational: '541122222222' } } }; } });
registerNode({ kind: 'sms.waitForCode', execute: async () => ({ setVars: { smsCode: '654321' } }) });
registerNode({ kind: 'sms.finish', execute: async () => ({}) });
registerNode({ kind: 'sms.cancel', execute: async () => ({}) });

// Schema: the Process tab offers the region, defaulting to the 0.3.23 site.
const input = graph.runSchema.inputs.find(i => i.id === 'region');
assert.equal(input.type, 'select');
assert.equal(input.default, 'US');
assert.deepEqual(input.options.map(o => o.value), ['US', 'CA', 'MX', 'GB', 'IE', 'FR', 'DE', 'NL', 'BE', 'ES', 'IT', 'AT', 'CH', 'DK', 'NO', 'SE', 'FI', 'PL', 'CZ', 'AU', 'NZ', 'AE', 'ZA']);
assert.equal(input.options.find(o => o.value === 'FR').label, 'France (ticketmaster.fr)');
assert.equal(input.options.find(o => o.value === 'FR').group, 'Europe');
for (const o of input.options) assert.ok(graph.nodes.find(n => n.id === 'n_region_pick').config.data[`_${o.value}`], `table has ${o.value}`);
console.log('PASS run schema region select');

(async () => {
  const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const scenario = async ({ region, country, site }) => {
      calls = { picks: [], saves: [], rents: 0, offSite: [] };
      const context = await browser.newContext();
      const page = await context.newPage();
      // Anything outside the fixture site is recorded and refused.
      await page.route('**/*', route => { calls.offSite.push(route.request().url()); return route.abort(); });
      if (site) await page.route(`https://www.${site}/**`, route => route.fulfill({ contentType: 'text/html', body: html }));
      const idToken = `e30.${Buffer.from(JSON.stringify({ email: 'confirmed@example.test', email_verified_at: 1, phone_number_verified_at: 1 })).toString('base64url')}.fixture`;
      await page.addInitScript(token => { window.fixtureIdToken = token; }, idToken);
      const logs = [];
      const task = {
        page, context, signal: new AbortController().signal,
        profile: { id: 'fixture', persona: { identity: { email: 'confirmed@example.test', password: 'fixture-password', firstName: 'Test', lastName: 'Fixture' }, addresses: [{ postalCode: 'SW1A 1AA', country }] } },
        inputs: region === undefined ? { smsRegion: 'AR' } : { smsRegion: 'AR', region },
        vars: new Map(), log: (level, text) => logs.push({ level, text }),
      };
      try { await runGraph(graph, task); return { logs }; }
      catch (error) { return { logs, error }; }
      finally { await context.close(); }
    };

    const uk = await scenario({ region: 'GB', country: 'GB', site: 'ticketmaster.co.uk' });
    assert.ifError(uk.error);
    assert.deepEqual(calls.offSite, [], 'never leaves ticketmaster.co.uk');
    assert.equal(calls.picks[0].site, 'ticketmaster.co.uk');
    assert.equal(calls.saves.length, 1);
    assert.equal(calls.saves[0].site, 'ticketmaster.co.uk');
    assert.equal(calls.saves[0].status, 'verified');
    assert.equal(calls.saves[0].session, true);
    assert.match(calls.saves[0].notes, /ticketmaster\.co\.uk \(United Kingdom\)/);
    assert.ok(uk.logs.some(l => l.text === 'Ticketmaster region: United Kingdom (ticketmaster.co.uk)'));
    assert.ok(!uk.logs.some(l => l.level === 'warn' && /address country/.test(l.text)), 'matching address does not warn');
    console.log('PASS United Kingdom: signup, verification and save all on ticketmaster.co.uk');

    const fr = await scenario({ region: 'FR', country: 'FR', site: 'ticketmaster.fr' });
    assert.ifError(fr.error);
    assert.deepEqual(calls.offSite, [], 'never leaves ticketmaster.fr');
    assert.equal(calls.saves[0].site, 'ticketmaster.fr');
    assert.ok(fr.logs.some(l => l.text === 'Ticketmaster region: France (ticketmaster.fr)'));
    console.log('PASS France: signup, verification and save all on ticketmaster.fr');

    const ca = await scenario({ region: 'CA', country: 'US', site: 'ticketmaster.ca' });
    assert.ifError(ca.error);
    assert.equal(calls.saves[0].site, 'ticketmaster.ca');
    assert.ok(ca.logs.some(l => /address country is 'US'.*ticketmaster\.ca.*country of residence/.test(l.text)), 'mismatched address is noted');
    console.log('PASS Canada with a US address: runs, notes the country of residence');

    const legacy = await scenario({ region: undefined, country: 'United States', site: 'ticketmaster.com' });
    assert.ifError(legacy.error);
    assert.equal(calls.saves[0].site, 'ticketmaster.com');
    assert.ok(!legacy.logs.some(l => l.level === 'warn' && /address country/.test(l.text)), 'non-code country names are not judged');
    console.log('PASS no region input: falls back to ticketmaster.com');

    // Passkey prompt in other languages: dismissed, unrelated buttons untouched.
    {
      const sub = structuredClone(graph);
      sub.start = 'n_post_init';
      sub.nodes = sub.nodes.filter(n => n.id.startsWith('n_post_'));
      sub.edges = sub.edges.filter(e => e.from.startsWith('n_post_') && e.to.startsWith('n_post_'));
      const find = sub.nodes.find(n => n.id === 'n_post_find').config;
      find.script = find.script.replace('Date.now() + 30000', 'Date.now() + 1500');
      const context = await browser.newContext();
      const page = await context.newPage();
      for (const [label, other] of [['Nicht jetzt', 'Weiter'], ['Pas maintenant', 'Continuer'], ['Not Right Now', 'Create passkey'], ['Ahora no', 'Crear clave']]) {
        await page.setContent(`<button id="no">${label}</button><button id="yes">${other}</button><script>window.hits=[];document.querySelectorAll('button').forEach(b=>b.onclick=()=>{hits.push(b.id);b.remove();});</script>`);
        await runGraph(sub, { page, context, profile: { id: 'fixture' }, inputs: {}, vars: new Map(), log() {}, signal: new AbortController().signal });
        assert.deepEqual(await page.evaluate(() => window.hits), ['no'], label);
      }
      await context.close();
      console.log('PASS passkey prompt dismissed in English, German, French and Spanish only');
    }

    const bad = await scenario({ region: 'ZZ', country: 'US', site: null });
    assert.match(String(bad.error && bad.error.message), /Unsupported Ticketmaster region 'ZZ'/);
    assert.equal(calls.picks.length, 0);
    assert.deepEqual(calls.offSite, [], 'stops before opening any page');
    console.log('PASS unsupported region stops before any request');
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
