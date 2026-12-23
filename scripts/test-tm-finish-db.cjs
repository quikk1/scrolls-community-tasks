// "Only finish unverified accounts" works through the Database (0.4.7, 0.4.8).
// The Database is an in-memory fixture with the app's pick/save rules (filter
// by id or site/status/email LIKE, newest createdAt first; save by id merges
// and stamps updatedAt and the running profile). No Ticketmaster requests.
// - The run's own unverified account first; otherwise the newest unverified
//   account for the region, whatever its email; it moves to "<site>
//   (finishing)" and the run types that account's email.
// - Two runs at once take different accounts; a claimed account is skipped.
// - "(finishing)" over 30 min old is taken over; a fresh one is not.
// - Nothing left: the run ends with "No unverified Ticketmaster account left".
// - Own account verified + only finish: takes another; create: skipped as before.
// - No saved password: set aside, run stops, the next run moves on.
// - Kept as unverified while claimed: stays "(finishing)"; create mode: "<site>".
// - Email code needed with another run's inbox: stops with the Email tab hint.
// - Never created on Ticketmaster: another email moves to "<site> (not created)"
//   and the run takes the next; a run with that email picks the row up again.
// Usage: node scripts/test-tm-finish-db.cjs <app-dir>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appDir = path.resolve(process.argv[2]), dist = path.join(appDir, 'dist-electron');
const child = require.resolve(path.join(dist, 'child-registry.js'));
require.cache[child] = { id: child, filename: child, loaded: true, exports: { registerChild() { throw Error('fixture forbids child execution'); } } };
const { runGraph, registerNode } = require(path.join(dist, 'graph-runtime.js'));
require(path.join(dist, 'graph-nodes-core.js'));
const original = JSON.parse(fs.readFileSync(path.join(__dirname, '../tasks/tm.arcana-task.json'), 'utf8')).graph;
const ids = (prefix) => original.nodes.filter(n => n.id.startsWith(prefix)).map(n => n.id);

// ---- Fixture Database.
let rows = [], clock = Date.parse('2026-12-18T12:00:00Z');
const iso = (t) => new Date(t).toISOString();
const like = (value, pattern) => new RegExp('^' + pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', 'i').test(value);
const pick = (c) => {
  if (c.id) return rows.find(r => r.id === c.id) || null;
  return rows
    .filter(r => (!c.site || r.site === c.site.toLowerCase()) && (!c.status || r.status === c.status) && (!c.emailLike || like(r.email, c.emailLike)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null;
};
registerNode({ kind: 'accounts.pick', execute: async ({ config, resolve }) => {
  const c = resolve(config);
  await new Promise(r => setImmediate(r));
  const rec = pick({ id: String(c.id || '').trim(), site: String(c.site || '').trim(), status: String(c.status || '').trim(), emailLike: String(c.emailLike || '').trim() });
  if (!rec) throw new Error('accounts.pick: no matching account');
  return { setVars: { [c.into || 'account']: structuredClone(rec) } };
} });
registerNode({ kind: 'accounts.save', execute: async ({ config, resolve, task }) => {
  const c = resolve(config);
  await new Promise(r => setImmediate(r));
  const id = String(c.id || '').trim();
  let row = id ? rows.find(r => r.id === id) : rows.find(r => r.site === String(c.site).toLowerCase() && r.email.toLowerCase() === String(c.email).toLowerCase());
  clock += 1000;
  if (!row) { row = { id: id || `new-${rows.length}`, createdAt: iso(clock), password: '' }; rows.push(row); }
  Object.assign(row, { email: c.email, site: String(c.site).toLowerCase(), status: c.status || 'active', profileId: task.profile.id, updatedAt: iso(clock) });
  if (c.password) row.password = c.password;
  return {};
} });
registerNode({ kind: 'test.mark', execute: async ({ config }) => ({ setVars: { reached: config.name } }) });
// The age check runs in Node with the real clock; the fixture's clock is fixed.
const RealNow = Date.now;

const sub = (start, keep, markers) => {
  const graph = structuredClone(original);
  graph.start = start;
  graph.nodes = graph.nodes.filter(n => keep.has(n.id));
  for (const name of new Set(Object.values(markers))) graph.nodes.push({ id: `mark_${name}`, kind: 'test.mark', config: { name }, position: { x: 0, y: 0 } });
  graph.edges = graph.edges
    .filter(e => keep.has(e.from) && (keep.has(e.to) || markers[e.to]))
    .map(e => (markers[e.to] ? { ...e, to: `mark_${markers[e.to]}` } : e));
  return graph;
};
const pre = sub('n_acct_id0', new Set([...ids('n_acct_'), 'n_email_tries0', 'n_pre_tc', 'n_pre_pick', 'n_pre_branch', 'n_pre_fail', ...ids('n_rs_'), ...ids('n_fin_'), ...ids('n_nc_')]), { n_region_pick: 'region', n_2: 'open' });
pre.edges = pre.edges.map(e => (e.to === 'mark_region' ? { ...e, to: 'n_pre_tc' } : e));

const run = async (graph, { email = 'run@example.test', task = 'finish', profile = 'p1', vars = {} } = {}) => {
  const logs = [];
  const t = {
    page: {}, signal: new AbortController().signal, inputs: { task }, log: (level, text) => logs.push({ level, text }),
    profile: { id: profile, persona: { identity: { email, password: 'new-password' } } },
    vars: new Map([['tmRegion', { site: 'ticketmaster.com', name: 'United States' }], ...Object.entries(vars)]),
  };
  let error;
  try { await runGraph(graph, t); } catch (e) { error = e; }
  return { error, reached: t.vars.get('reached'), vars: t.vars, logs };
};
const row = (id, email, site, status, createdAt, extra = {}) => ({ id, email, site, status, createdAt, updatedAt: createdAt, password: `pw-${id}`, ...extra });
const seed = () => {
  clock = RealNow();
  rows = [
    row('old', 'old@gmx.test', 'ticketmaster.com', 'unverified', '2026-12-06T10:00:00.000Z'),
    row('new', 'new@gmx.test', 'ticketmaster.com', 'unverified', '2026-12-11T10:00:00.000Z'),
    row('ver', 'verified@gmx.test', 'ticketmaster.com', 'verified', '2026-12-12T10:00:00.000Z'),
    row('de', 'de@gmx.test', 'ticketmaster.de', 'unverified', '2026-12-18T10:00:00.000Z'),
  ];
};

(async () => {
  // ---- Takes the newest unverified account for the region and claims it.
  seed();
  let r = await run(pre);
  assert.ifError(r.error);
  assert.equal(r.reached, 'open');
  assert.equal(r.vars.get('tmAccountId'), 'new');
  assert.equal(r.vars.get('tmEmail'), 'new@gmx.test');
  assert.equal(r.vars.get('tmPassword'), 'pw-new');
  assert.equal(r.vars.get('tmResume'), 'yes');
  assert.equal(r.vars.get('tmKeepSuffix'), ' (finishing)');
  assert.equal(rows.find(x => x.id === 'new').site, 'ticketmaster.com (finishing)');
  assert.equal(rows.find(x => x.id === 'new').status, 'unverified');
  assert.ok(r.logs.some(l => /Taking the unverified account new@gmx.test from the Database/.test(l.text)));
  assert.ok(!r.logs.some(l => /creating a new one|Step failed/.test(l.text)), JSON.stringify(r.logs));
  // The next run skips it; then nothing is left (the .de account is another region).
  r = await run(pre, { profile: 'p2' });
  assert.equal(r.vars.get('tmAccountId'), 'old');
  r = await run(pre, { profile: 'p3' });
  assert.match(String(r.error && r.error.message), /No unverified Ticketmaster account left to finish on ticketmaster.com; skipped/);
  console.log('PASS takes the newest unverified account, marks it (finishing), the next run skips it, then nothing is left');

  // ---- Two runs at once.
  seed();
  const [a, b] = await Promise.all([run(pre, { profile: 'p1' }), run(pre, { profile: 'p2' })]);
  assert.ifError(a.error); assert.ifError(b.error);
  assert.notEqual(a.vars.get('tmAccountId'), b.vars.get('tmAccountId'), 'two runs, two accounts');
  assert.deepEqual([a.vars.get('tmAccountId'), b.vars.get('tmAccountId')].sort(), ['new', 'old']);
  console.log(`PASS two runs at once take different accounts (${a.vars.get('tmAccountId')}, ${b.vars.get('tmAccountId')})`);

  // ---- Own email first.
  seed();
  r = await run(pre, { email: 'old@gmx.test' });
  assert.equal(r.vars.get('tmAccountId'), 'old');
  assert.equal(r.vars.get('tmEmail'), 'old@gmx.test');
  console.log('PASS the run\'s own unverified account comes first');

  // ---- Stale "(finishing)".
  seed();
  for (const x of rows) if (x.site === 'ticketmaster.com' && x.status === 'unverified') { x.site = 'ticketmaster.com (finishing)'; x.updatedAt = iso(RealNow() - 5 * 60 * 1000); }
  r = await run(pre);
  assert.match(String(r.error && r.error.message), /No unverified Ticketmaster account left/, 'claimed 5 min ago: not taken');
  rows.find(x => x.id === 'new').updatedAt = iso(RealNow() - 45 * 60 * 1000);
  r = await run(pre);
  assert.ifError(r.error);
  assert.equal(r.vars.get('tmAccountId'), 'new');
  assert.ok(r.logs.some(l => /Taking over new@gmx.test: a run marked it 'finishing' over 30 min ago/.test(l.text)));
  rows.find(x => x.id === 'old').updatedAt = iso(RealNow() - 45 * 60 * 1000);
  r = await run(pre, { email: 'old@gmx.test' });
  assert.equal(r.vars.get('tmAccountId'), 'old', 'own email left finishing by a stopped run');
  console.log('PASS (finishing) for over 30 min is taken over; a fresh claim is left alone');

  // ---- Own verified account.
  seed();
  r = await run(pre, { email: 'verified@gmx.test' });
  assert.equal(r.vars.get('tmAccountId'), 'new', 'only finish: takes another');
  seed();
  r = await run(pre, { email: 'verified@gmx.test', task: 'create' });
  assert.match(String(r.error && r.error.message), /Already registered/);
  r = await run(pre, { email: 'fresh@gmx.test', task: 'create' });
  assert.equal(r.reached, 'open');
  assert.equal(r.vars.get('tmResume'), '');
  assert.equal(r.vars.get('tmEmail'), 'fresh@gmx.test');
  assert.equal(r.vars.get('tmKeepSuffix'), '');
  assert.equal(rows.find(x => x.id === 'new').site, 'ticketmaster.com', 'create claims nothing');
  console.log('PASS own verified account: only finish takes another, create skips; create signs up and claims nothing');

  // ---- No saved password.
  seed();
  rows.find(x => x.id === 'new').password = '';
  r = await run(pre);
  assert.match(String(r.error && r.error.message), /new@gmx.test on ticketmaster.com has no saved password/);
  assert.equal(rows.find(x => x.id === 'new').site, 'ticketmaster.com (finishing)');
  r = await run(pre, { profile: 'p2' });
  assert.equal(r.vars.get('tmAccountId'), 'old');
  console.log('PASS no saved password: set aside, the next run moves on');

  // ---- Changed by another run between pick and claim.
  seed();
  {
    const g = structuredClone(pre);
    // Another run claims "new" right after this run picked it.
    g.nodes.push({ id: 'race', kind: 'test.race', config: {}, position: { x: 0, y: 0 } });
    registerNode({ kind: 'test.race', execute: async () => { const x = rows.find(y => y.id === 'new'); if (x.site === 'ticketmaster.com') { x.site = 'ticketmaster.com (finishing)'; x.updatedAt = iso(RealNow()); x.profileId = 'other'; } return {}; } });
    const e = g.edges.find(x => x.from === 'n_fin_claim_mode' && x.fromPort === 'true');
    g.edges.push({ id: 'race_next', from: 'race', fromPort: 'next', to: e.to });
    e.to = 'race';
    r = await run(g);
    assert.ifError(r.error);
    assert.equal(r.vars.get('tmAccountId'), 'old');
    assert.equal(rows.find(x => x.id === 'new').profileId, 'other');
    assert.ok(r.logs.some(l => /Another run just took new@gmx.test; picking another account/.test(l.text)));
  }
  console.log('PASS an account another run took after the pick is left to it; the run picks another');

  // ---- Kept as unverified: site.
  for (const id of ['n_sms_keep', 'n_bap_keep']) assert.equal(original.nodes.find(n => n.id === id).config.site, '{{tmRegion.site}}{{tmKeepSuffix}}');
  console.log('PASS accounts kept as unverified stay (finishing) when claimed, and <site> otherwise');

  // ---- Email code with another run's inbox.
  {
    const g = sub('n_rs_to_email', new Set(['n_rs_to_email', 'n_fin_inbox', 'n_fin_inbox_fail']), { n_ve_tc: 'email', n_rs_is_phone: 'other' });
    r = await run(g, { vars: { tmScreen: { kind: 'email' }, tmEmail: 'new@gmx.test' } });
    assert.match(String(r.error && r.error.message), /new@gmx.test still needs its email code, and this run's inbox is run@example.test\. Put new@gmx.test on the Email tab/);
    r = await run(g, { email: 'New@gmx.test', vars: { tmScreen: { kind: 'code' }, tmEmail: 'new@gmx.test' } });
    assert.equal(r.reached, 'email');
  }
  console.log('PASS email code: only with this run\'s inbox; otherwise stops with the Email tab hint');

  // ---- Ticketmaster never created it (0.4.8): another email is set aside, the next run moves on;
  // a run with that email later picks the same row up again.
  {
    seed();
    let r1 = await run(pre);
    assert.equal(r1.vars.get('tmAccountId'), 'new');
    const gone = sub('n_rs_is_signup', new Set([...ids('n_rs_'), ...ids('n_fin_')]), { n_ar_check: 'signup', n_2: 'open' });
    r1 = await run(gone, { vars: Object.fromEntries([...r1.vars].filter(([k]) => /^(tm|fin)/.test(k)).concat([['tmScreen', { kind: 'signup' }]])) });
    assert.ifError(r1.error);
    assert.equal(r1.reached, 'open');
    assert.equal(rows.find(x => x.id === 'new').site, 'ticketmaster.com (not created)');
    assert.equal(r1.vars.get('tmAccountId'), 'old', 'the same run goes on with the next account');
    assert.ok(r1.logs.some(l => /Ticketmaster has no account for new@gmx.test; .*Moved it to 'ticketmaster.com \(not created\)'/.test(l.text)), JSON.stringify(r1.logs));
    // Only finish never takes a set-aside account of another email.
    let r2 = await run(pre, { profile: 'p3' });
    assert.match(String(r2.error && r2.error.message), /No unverified Ticketmaster account left/);
    // A run with that email (create) picks it up on the same row, with its saved password.
    r2 = await run(pre, { email: 'new@gmx.test', task: 'create', profile: 'p4' });
    assert.ifError(r2.error);
    assert.equal(r2.reached, 'open');
    assert.equal(r2.vars.get('tmAccountId'), 'new');
    assert.equal(r2.vars.get('tmPassword'), 'pw-new');
    assert.equal(r2.vars.get('tmResume'), 'yes');
    assert.ok(r2.logs.some(l => /new@gmx.test was set aside because Ticketmaster never created it/.test(l.text)));
    // Its sign-in shows the sign-up form again: the run signs it up (own email).
    const r3 = await run(gone, { email: 'new@gmx.test', task: 'create', vars: { tmScreen: { kind: 'signup' }, tmEmail: 'new@gmx.test', tmAccountId: 'new', tmPassword: 'pw-new', tmResume: 'yes', finGone: 0 } });
    assert.ifError(r3.error);
    assert.equal(r3.reached, 'signup');
    assert.equal(r3.vars.get('tmResume'), '');
    assert.ok(!r2.logs.concat(r3.logs).some(l => /Step failed/.test(l.text)));
  }
  console.log('PASS an account Ticketmaster never created: other email set aside and the next taken; own email signed up again on the same row');

  // ---- Every typed/saved email is the account's.
  for (const n of original.nodes) {
    if (['n_pre_tc', 'n_pre_pick', 'n_fin_own_pick', 'n_fin_inbox', 'n_fin_inbox_fail', 'n_acct_email0', 'n_rs_remake_own', 'n_nc_pick', 'n_nc_log'].includes(n.id)) continue;
    assert.ok(!JSON.stringify(n.config).includes('{{identity.email}}'), `${n.id} still uses {{identity.email}}`);
  }
  console.log('PASS the account email ({{tmEmail}}) is typed, read and saved everywhere else');
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
