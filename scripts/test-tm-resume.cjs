// Finishing accounts saved as unverified, on local fixtures. The Database is a
// fixture and no Ticketmaster requests are made.
// - Database check: a new email signs up (unless Task = only finish), an
//   unverified account is resumed with its id and saved password, an active or
//   verified one is still skipped, one without a password stops.
// - After the email page: a resumed account signs in with the saved password
//   and goes to email verification, phone verification or the open phone form;
//   a refused password, the pause page and "no verification step" stop the run.
// - Every save names the resumed account's id and password.
// Usage: node scripts/test-tm-resume.cjs <app-dir> [chrome-exe]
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

let dbRow, saves;
registerNode({ kind: 'accounts.pick', execute: async ({ config, resolve }) => {
  const c = resolve(config);
  if (!dbRow || (dbRow.site && c.site && c.site !== dbRow.site)) throw new Error('accounts.pick: no matching account');
  return { setVars: { [c.into]: dbRow } };
} });
registerNode({ kind: 'accounts.save', execute: async ({ config, resolve }) => { saves.push(resolve(config)); return {}; } });
registerNode({ kind: 'test.mark', execute: async ({ config }) => ({ setVars: { reached: config.name } }) });

// Part of the graph: the kept nodes, with edges to `markers` ending at a mark.
const sub = (start, keep, markers) => {
  const graph = structuredClone(original);
  graph.start = start;
  graph.nodes = graph.nodes.filter(n => keep.has(n.id));
  for (const name of Object.values(markers)) graph.nodes.push({ id: `mark_${name}`, kind: 'test.mark', config: { name }, position: { x: 0, y: 0 } });
  graph.edges = graph.edges
    .filter(e => keep.has(e.from) && (keep.has(e.to) || markers[e.to]))
    .map(e => (markers[e.to] ? { ...e, to: `mark_${markers[e.to]}` } : e));
  for (const n of graph.nodes) if (n.kind === 'evaluate' && n.config.script) n.config.script = n.config.script.replace(/Date\.now\(\) \+ \d+/, 'Date.now() + 2500');
  return graph;
};
const ids = (prefix) => original.nodes.filter(n => n.id.startsWith(prefix)).map(n => n.id);
const makeTask = (page, inputs, vars) => ({
  page, context: page && page.context(), signal: new AbortController().signal, inputs, log() {},
  profile: { id: 'fixture', persona: { identity: { email: 'fixture@example.test', password: 'new-password' } } },
  vars: new Map([['tmRegion', { site: 'ticketmaster.de', name: 'Germany' }], ...Object.entries(vars || {})]),
});
const run = async (graph, task) => {
  saves = [];
  let error;
  try { await runGraph(graph, task); } catch (e) { error = e; }
  return { error, reached: task.vars.get('reached'), vars: task.vars };
};

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
  const page = await browser.newPage();
  // ---- Saves name the account.
  for (const id of ['n_gpectape', 'n_sms_keep', 'n_bap_keep']) {
    assert.equal(byId.get(id).config.id, '{{tmAccountId}}', `${id} id`);
    assert.equal(byId.get(id).config.password, '{{tmPassword}}', `${id} password`);
  }
  const task = original.runSchema.inputs.find(i => i.id === 'task');
  assert.deepEqual(task.options.map(o => o.value), ['create', 'finish']);
  assert.equal(task.default, 'create');
  for (const n of original.nodes) assert.ok(!/\{\{/.test(n.config.statusText || ''), `${n.id} status text has a placeholder`);
  console.log('PASS saves use the account id and its password; Task option; status texts are plain');

  // ---- Database check.
  const pre = sub('n_acct_id0', new Set([...ids('n_acct_'), ...ids('n_email_tries0'), 'n_pre_tc', 'n_pre_pick', 'n_pre_branch', 'n_pre_fail', ...ids('n_rs_'), ...ids('n_fin_'), ...ids('n_nc_')]), { n_region_pick: 'region', n_2: 'open' });
  pre.edges = pre.edges.map(e => (e.to === 'mark_region' ? { ...e, to: 'n_pre_tc' } : e));
  const check = async (row, taskValue) => { dbRow = row; return run(pre, makeTask(page, { task: taskValue }, {})); };

  let r = await check(null, 'create');
  assert.ifError(r.error);
  assert.equal(r.reached, 'open');
  assert.equal(r.vars.get('tmResume'), '');
  assert.equal(r.vars.get('tmAccountId'), '');
  assert.equal(r.vars.get('tmPassword'), 'new-password');
  r = await check(null, undefined);
  assert.equal(r.reached, 'open', 'no Task value (older saved runs) signs up');
  r = await check(null, 'finish');
  assert.match(String(r.error && r.error.message), /No unverified Ticketmaster account left to finish on ticketmaster.de; skipped/);
  for (const status of ['active', 'verified']) {
    r = await check({ id: 'acc-1', status, password: 'old-password' }, 'create');
    assert.match(String(r.error && r.error.message), /Already registered - email already used/, status);
  }
  for (const taskValue of ['create', 'finish']) {
    // Only finish claims it; this stub Database keeps the fixture profile on the row.
    r = await check({ id: 'acc-7', email: 'fixture@example.test', status: 'unverified', password: 'old-password', profileId: 'fixture' }, taskValue);
    assert.ifError(r.error);
    assert.equal(r.reached, 'open');
    assert.equal(r.vars.get('tmResume'), 'yes');
    assert.equal(r.vars.get('tmAccountId'), 'acc-7');
    assert.equal(r.vars.get('tmPassword'), 'old-password');
    assert.equal(r.vars.get('tmEmail'), 'fixture@example.test');
    assert.equal(r.vars.get('tmKeepSuffix'), taskValue === 'finish' ? ' (finishing)' : '');
    if (taskValue === 'finish') assert.equal(saves.find(x => x.id === 'acc-7').site, 'ticketmaster.de (finishing)');
    else assert.deepEqual(saves, []);
  }
  // Set aside earlier as "(not created)": the run's own email is tried again on that row.
  for (const taskValue of ['create', 'finish']) {
    r = await check({ id: 'acc-9', email: 'fixture@example.test', site: 'ticketmaster.de (not created)', status: 'unverified', password: 'kept-password', profileId: 'fixture' }, taskValue);
    assert.ifError(r.error);
    assert.equal(r.reached, 'open', taskValue);
    assert.equal(r.vars.get('tmResume'), 'yes');
    assert.equal(r.vars.get('tmAccountId'), 'acc-9');
    assert.equal(r.vars.get('tmPassword'), 'kept-password');
  }
  r = await check({ id: 'acc-8', status: 'unverified', password: '' }, 'create');
  assert.match(String(r.error && r.error.message), /has no saved password/);
  console.log('PASS Database check: new emails sign up (not with only finish), unverified and set-aside resumed, active/verified skipped');

  // ---- Signing in to the resumed account.
  {
    const signin = sub('n_rs_resuming', new Set([...ids('n_rs_'), ...ids('n_fin_gone_'), 'n_fin_inbox', 'n_bap_fail', 'n_cert_bap', 'n_cert_bap_fail']), {
      n_ar_check: 'signup', n_ve_tc: 'email', n_1m6xjm70: 'phone', n_sms_init: 'tel', n_fin_tc: 'next-account',
    });
    const resume = async (after, opts = {}) => {
      await page.setContent(`<body><form onsubmit="return false"><input id="password-input" type="password"><button type="submit">Weiter</button></form></body>`);
      await page.evaluate((h) => {
        document.querySelector('button').addEventListener('click', () => {
          window.__typed = document.querySelector('input').value;
          setTimeout(() => { document.body.innerHTML = h; }, 600);
        });
      }, after);
      const result = await run(signin, makeTask(page, { task: opts.task }, {
        tmResume: opts.resume ?? 'yes', tmPassword: 'old-password', tmAccountId: 'acc-7', tmEmail: opts.email || 'fixture@example.test', finGone: opts.gone ?? 0,
        tmScreen: { kind: opts.screen || 'password', step: 'after the email address was entered' },
      }));
      result.typed = await page.evaluate(() => window.__typed);
      return result;
    };

    r = await resume('', { resume: '' });
    assert.equal(r.reached, 'signup', 'a new account goes on to the sign-up form');
    // Ticketmaster did not keep the account: its own email signs up again (same row, saved password).
    for (const taskValue of ['create', 'finish']) {
      r = await resume('', { screen: 'signup', task: taskValue });
      assert.ifError(r.error);
      assert.equal(r.reached, 'signup', taskValue);
      assert.equal(r.vars.get('tmResume'), '');
      assert.equal(r.vars.get('tmAccountId'), 'acc-7');
      assert.equal(r.vars.get('tmPassword'), 'old-password');
      assert.deepEqual(saves, []);
    }
    assert.equal(byId.get('n_ufo7cetl').config.value, '{{tmPassword}}', 'the sign-up form types the account password');
    // Another email (only finish): set aside as "(not created)", then the next account.
    r = await resume('', { screen: 'signup', task: 'finish', email: 'other@example.test' });
    assert.ifError(r.error);
    assert.equal(r.reached, 'next-account');
    assert.equal(Number(r.vars.get('finGone')), 1);
    assert.equal(saves.length, 1);
    assert.equal(saves[0].id, 'acc-7');
    assert.equal(saves[0].email, 'other@example.test');
    assert.equal(saves[0].site, 'ticketmaster.de (not created)');
    assert.equal(saves[0].status, 'unverified');
    r = await resume('', { screen: 'signup', task: 'finish', email: 'other@example.test', gone: 4 });
    assert.match(String(r.error && r.error.message), /5 unverified accounts in a row had never been created on Ticketmaster/);
    // Create never resumes another email; if it did, it still stops with the old message.
    r = await resume('', { screen: 'signup', task: 'create', email: 'other@example.test' });
    assert.match(String(r.error && r.error.message), /did not ask for the password of the saved account other@example.test .*showed: signup/);
    assert.deepEqual(saves, []);

    const CASES = [
      ['email', '<h1>Konto verifizieren</h1><button data-bdd="verify-email-button">Meine Emailadresse verifizieren</button><button data-bdd="verify-phone-button">Mein Telefon hinzufügen</button>'],
      ['email', '<input id="otp-input-input">'],
      ['phone', '<h1>Konto verifizieren</h1><button data-bdd="verify-phone-button">Mein Telefon hinzufügen</button>'],
      ['tel', '<input type="tel">'],
    ];
    for (const [want, html] of CASES) {
      r = await resume(html);
      assert.ifError(r.error);
      assert.equal(r.reached, want, html);
      assert.equal(r.typed, 'old-password');
    }
    r = await resume('<div data-bdd="error-banner">Falsches Passwort. Bitte versuche es erneut.</div>');
    assert.match(String(r.error && r.error.message), /refused the saved password for fixture@example.test on ticketmaster.de: .*Falsches Passwort/);
    r = await resume('<h1>Your browsing activity has been paused</h1>');
    assert.match(String(r.error && r.error.message), /paused.*after signing in to the unverified account/);
    r = await resume('<h1>Willkommen</h1><div role="alert"></div>');
    assert.match(String(r.error && r.error.message), /showed no email or phone verification step .*left as unverified/);
    assert.deepEqual(saves, []);
    console.log('PASS sign-in with the saved password: email, code, phone and phone form continue; a missing account is signed up again (own email) or set aside (other email); refused password, pause page and no step stop');
  }
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
