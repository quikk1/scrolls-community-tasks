// Real browser + app graph-node implementations, on a local fixture only.
// Usage: node scripts/test-tm-phone-country.cjs <app-dir> [chrome-exe]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appDir = path.resolve(process.argv[2]);
const dist = path.join(appDir, 'dist-electron');
const { chromium } = require(path.join(appDir, 'node_modules/playwright-core'));
// These graph paths must never start a process or invoke a service.
const childRegistry = require.resolve(path.join(dist, 'child-registry.js'));
require.cache[childRegistry] = { id: childRegistry, filename: childRegistry, loaded: true, exports: { registerChild() { throw Error('fixture forbids child registration'); } } };
const { runGraph, registerNode } = require(path.join(dist, 'graph-runtime.js'));
require(path.join(dist, 'graph-nodes-core.js'));
const original = JSON.parse(fs.readFileSync(path.join(__dirname, '../tasks/tm.arcana-task.json'), 'utf8')).graph;
const table = original.nodes.find(node => node.id === 'n_region_pick').config.data;
let rentals = 0;
registerNode({ kind: 'sms.rent', execute: async () => { rentals++; return {}; } });
const graph = structuredClone(original);
graph.start = 'n_phone_menu_check';
graph.nodes = graph.nodes.filter(node => node.id.startsWith('n_phone_') || ['n_sms_numbers', 'n_t44xz7he'].includes(node.id));
const ids = new Set(graph.nodes.map(node => node.id));
graph.edges = graph.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to) && edge.from !== 'n_t44xz7he');
for (const node of graph.nodes) if (node.config.timeoutMs) node.config.timeoutMs = 500;
// The phone widget as each market renders it: the default country on the
// toggle, and the options its menu offers.
const fixture = (current, options, lang = 'en') => `<!doctype html><html lang="${lang}"><body>
  <span hidden>Other</span><span hidden>Canada</span><span hidden>Ireland</span>
  <div role="dialog"><label>Phone Number <input type="tel"></label>
    ${current ? `<button aria-haspopup="listbox" aria-expanded="false">${current}</button>` : ''}
  </div>
  <!-- The real widget portals its list outside the phone dialog. -->
  <div role="listbox" hidden><input placeholder="Dial code">
    ${options.map(option => `<div role="option">${option}</div>`).join('')}
  </div>
  <script>(() => {
    const toggle = document.querySelector('button');
    const menu = document.querySelector('[role=listbox]');
    if (!toggle) return;
    toggle.onclick = () => { toggle.setAttribute('aria-expanded', 'true'); menu.hidden = false; };
    document.querySelectorAll('[role=option]').forEach(option => option.onclick = () => {
      if (location.hash === '#stuck') return;
      toggle.textContent = option.textContent; toggle.setAttribute('aria-expanded', 'false'); menu.hidden = true;
    });
  })();</script></body></html>`;
const US_MENU = ['United States +1', 'Canada +1', 'Other +'];
const UK_MENU = ['United Kingdom +44', 'Ireland +353', 'Other +'];
const DE_MENU = ['Deutschland +49', 'Österreich +43', 'Schweiz +41', 'Andere +'];
const FR_MENU = ['France +33', 'Belgique +32', 'Suisse +41', 'Autre +'];
const cases = [
  // [site region, toggle default, options, SMS region, expected toggle, opens menu, page language]
  ['US', 'United States +1', US_MENU, 'US', 'United States +1', false],
  ['US', 'United States +1', US_MENU, 'CA', 'Canada +1', true],
  ['US', 'United States +1', US_MENU, 'AR', 'Other +', true],
  ['GB', 'United Kingdom +44', UK_MENU, 'GB', 'United Kingdom +44', false],
  ['GB', 'United Kingdom +44', UK_MENU, 'IE', 'Ireland +353', true],
  ['GB', 'United Kingdom +44', UK_MENU, 'US', 'Other +', true],
  ['AU', '', [], 'AU', null, false],
  ['DE', 'Deutschland +49', DE_MENU, 'DE', 'Deutschland +49', false, 'de'],
  ['DE', 'Deutschland +49', DE_MENU, 'AT', 'Österreich +43', true, 'de'],
  ['DE', 'Deutschland +49', DE_MENU, 'US', 'Andere +', true, 'de'],
  ['FR', 'France +33', FR_MENU, 'FR', 'France +33', false, 'fr'],
  ['FR', 'France +33', FR_MENU, 'BE', 'Belgique +32', true, 'fr'],
  ['FR', 'France +33', FR_MENU, 'GB', 'Autre +', true, 'fr'],
];
(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage();
    const run = async (site, smsRegion) => {
      const logs = [];
      rentals = 0;
      const vars = new Map([['tmRegion', table[`_${site}`]]]);
      const context = { page, context: page.context(), profile: { id: 'fixture' }, inputs: { smsRegion }, vars, log: (_, text) => logs.push(text), signal: new AbortController().signal };
      await runGraph(graph, context);
      return logs;
    };
    for (const [site, current, options, smsRegion, expected, opens, lang] of cases) {
      await page.setContent(fixture(current, options, lang));
      let logs;
      try { logs = await run(site, smsRegion); }
      catch (error) {
        console.error(JSON.stringify({ site, smsRegion, dom: await page.locator('body').innerHTML() }));
        throw error;
      }
      if (expected) assert.equal(await page.locator('button').innerText(), expected);
      assert.equal(rentals, 1, 'one rental after the country is settled');
      const listed = logs.some(text => text.includes(`visible options: ${JSON.stringify(options)}`));
      assert.equal(listed, opens, opens ? 'logs the menu it chose from' : 'keeps the default without opening the menu');
      console.log(`PASS ${site} site, SMS ${smsRegion}: ${expected ?? 'no country menu'}${opens ? '' : ' (default kept)'}`);
    }
    await page.setContent(fixture('United States +1', US_MENU));
    await page.evaluate(() => { location.hash = 'stuck'; });
    await assert.rejects(run('US', 'AR'), /Timeout/);
    assert.equal(rentals, 0, 'never rent before country selection is confirmed');
    console.log('PASS failed selection blocks rental');
    await page.setContent(fixture('Deutschland +49', ['Deutschland +49', 'Österreich +43'], 'de'));
    await assert.rejects(run('DE', 'US'), /neither United States nor a catch-all option/);
    assert.equal(rentals, 0, 'no rental when the menu cannot take the number');
    console.log('PASS menu without the country or a catch-all stops before renting');
  } finally { await browser.close(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
