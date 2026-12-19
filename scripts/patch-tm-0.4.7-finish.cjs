#!/usr/bin/env node
// tm 0.4.7 (part 2, after patch-tm-0.4.7.cjs): "Only finish unverified
// accounts" takes the accounts from the Database.
//
// Report (12-18): with Task = only finish, every run looked only at its own
// email from the run's email list; list emails without a saved account were
// "skipped" (and retried), while the Database held unverified accounts that
// no run touched.
//
// With Task = only finish, a run now:
//   1. uses its own email's unverified account when there is one (as before);
//   2. otherwise takes the newest unverified account for the region from the
//      Database, whatever its email;
//   3. otherwise takes an account a run marked "finishing" over 30 min ago
//      (a stopped or failed run);
//   4. otherwise ends: nothing left to finish.
// The account it takes moves to the site group "<site> (finishing)" (status
// unchanged), so the next run skips it. Verified -> back to "<site>",
// verified. Not finished (SMS refused, pause page, wrong password, stopped
// run) -> stays "(finishing)" and is retried after 30 min, after the fresh
// ones. Before claiming, the run re-reads the account: if another run changed
// it since it was picked, it picks again (up to 3 times); after claiming, it
// re-reads once more 1.5 s later and backs off if another run's save landed.
// The run signs in and types the ACCOUNT's email ({{tmEmail}}). The run's
// inbox is the one from the Email tab, so an account that still needs its
// email code can only be finished by the run whose email it is: such a run
// stops with a message to put that email on the Email tab.
// Task = create is unchanged: no claim, no Database-wide pick.
//
// Usage: node scripts/patch-tm-0.4.7-finish.cjs   (after patch-tm-0.4.7.cjs)
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const taskPath = path.join(root, "tasks", "tm.arcana-task.json");
const manifestPath = path.join(root, "manifest.json");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");

const bundle = read(taskPath);
const manifest = read(manifestPath);
const graph = bundle.graph;
const entry = manifest.tasks.find((t) => t.id === "tm");
if (graph.version !== "0.4.7" || entry.version !== "0.4.7") throw new Error(`expected tm 0.4.7, found ${graph.version}`);
if (graph.nodes.some((n) => n.id === "n_fin_tc")) throw new Error("finish patch already applied");
if (!graph.nodes.some((n) => n.id === "n_anti_tc")) throw new Error("run patch-tm-0.4.7.cjs first");

const byId = new Map(graph.nodes.map((n) => [n.id, n]));
const node = (id) => {
  const value = byId.get(id);
  if (!value) throw new Error(`missing node ${id}`);
  return value;
};
const add = (id, kind, x, y, config) => {
  if (byId.has(id)) throw new Error(`node ${id} already exists`);
  const value = { id, kind, position: { x, y }, config };
  graph.nodes.push(value);
  byId.set(id, value);
  return value;
};
const remove = (id) => {
  node(id);
  graph.nodes = graph.nodes.filter((n) => n.id !== id);
  byId.delete(id);
  graph.edges = graph.edges.filter((e) => e.from !== id && e.to !== id);
};
const edgeIds = new Set(graph.edges.map((e) => e.id));
const link = (from, fromPort, to) => {
  let id = `e_${from}_${fromPort}`;
  for (let i = 2; edgeIds.has(id); i++) id = `e_${from}_${fromPort}_${i}`;
  edgeIds.add(id);
  graph.edges.push({ id, from, fromPort, to });
};
const retarget = (from, fromPort, oldTo, newTo) => {
  const e = graph.edges.filter((x) => x.from === from && x.fromPort === fromPort && x.to === oldTo);
  if (e.length !== 1) throw new Error(`expected one ${from}.${fromPort} -> ${oldTo}`);
  e[0].to = newTo;
};
const outOf = (id, port) => {
  const out = graph.edges.filter((e) => e.from === id && e.fromPort === port);
  if (out.length !== 1) throw new Error(`expected one ${id}.${port} edge`);
  return out[0].to;
};
// Insert a chain of new nodes on the edge `from.port -> (its target)`.
const insertAfter = (from, port, chain) => {
  const to = outOf(from, port);
  retarget(from, port, to, chain[0]);
  for (let i = 0; i + 1 < chain.length; i++) link(chain[i], "next", chain[i + 1]);
  link(chain[chain.length - 1], "next", to);
};

const SITE = "{{tmRegion.site}}";
const FINISHING = "{{tmRegion.site}} (finishing)";
const FINISH_RE = "^finish$";
const P = (id) => node(id).position;

// ---- 1. Per-run values: the account email, the keep-site suffix, the claim retries.
{
  const { x, y } = P("n_email_tries0");
  add("n_acct_email0", "setVar", x + 60, y + 90, { name: "tmEmail", value: "{{identity.email}}", progress: false });
  add("n_acct_keep0", "setVar", x + 120, y + 180, { name: "tmKeepSuffix", value: "", progress: false });
  add("n_acct_lost0", "setVar", x + 180, y + 270, { name: "finLost", value: 0, progress: false });
  insertAfter("n_email_tries0", "next", ["n_acct_email0", "n_acct_keep0", "n_acct_lost0"]);
}
// The account's email everywhere the run types, reads, compares or saves it.
// (The own-email Database lookup keeps {{identity.email}}.)
const USES = [
  "n_4ztsjjj0", "n_hsne8h0q", "n_3p7ytqzv", "n_gpectape", "n_dw22rs3k", "n_ar_save", "n_saved_log",
  "n_sms_keep", "n_sms_keep_log", "n_bap_keep", "n_bap_keep_log",
  "n_rs_nopw_fail", "n_rs_log", "n_rs_not_pw_fail", "n_rs_error_fail", "n_rs_none_fail",
];
for (const id of USES) {
  const n = node(id);
  const before = JSON.stringify(n.config);
  if (!before.includes("{{identity.email}}")) throw new Error(`${id}: no {{identity.email}}`);
  n.config = JSON.parse(before.split("{{identity.email}}").join("{{tmEmail}}"));
}
// The password check comes before tmEmail is set to the picked account.
node("n_rs_nopw_fail").config.message = node("n_rs_nopw_fail").config.message.replace("{{tmEmail}}", "{{dbHit.email}}");
node("n_dw22rs3k").config.message = node("n_dw22rs3k").config.message.replace("signup used", "the run used");
// A resumed account: its own email.
{
  const { x, y } = P("n_rs_pw");
  add("n_rs_email", "setVar", x, y + 90, { name: "tmEmail", value: "{{dbHit.email}}", progress: false });
  insertAfter("n_rs_pw", "next", ["n_rs_email"]);
}
// Unfinished accounts kept as unverified stay in "(finishing)" when claimed.
for (const id of ["n_sms_keep", "n_bap_keep"]) {
  if (node(id).config.site !== SITE) throw new Error(`${id}: site changed`);
  node(id).config.site = `${SITE}{{tmKeepSuffix}}`;
}

// ---- 2. Only finish: pick from the Database.
const base = P("n_rs_only");
const X = base.x, Y = base.y + 260;
const stale = (id, x, y, into) => add(id, "nodejs.exec", x, y, {
  into,
  progress: false,
  code: "const t = Date.parse(String((vars.dbHit && vars.dbHit.updatedAt) || \"\"));\nreturn !(t > 0) || Date.now() - t > 30 * 60 * 1000;",
});
// 2a. Own email left "finishing" by a stopped run.
add("n_fin_own_tc", "tryCatch", X, Y, { catchLog: "Taking an unverified account for {{tmRegion.site}} from the Database instead", catchLevel: "info" });
add("n_fin_own_pick", "accounts.pick", X, Y - 90, { site: FINISHING, emailLike: "{{identity.email}}", status: "unverified", into: "dbHit", progress: false });
add("n_fin_own_found", "branch", X + 180, Y, { op: "truthy", left: "{{WAS_ERROR}}", progress: false });
stale("n_fin_own_age", X + 360, Y, "finStale");
add("n_fin_own_stale", "branch", X + 540, Y, { op: "truthy", left: "{{finStale}}", progress: false });
// 2b. Next unverified account for the region.
add("n_fin_tc", "tryCatch", X, Y + 180, { catchLog: "No unverified account left on {{tmRegion.site}}; checking accounts that stopped runs left 'finishing'", catchLevel: "info" });
add("n_fin_pick", "accounts.pick", X, Y + 90, { site: SITE, status: "unverified", into: "dbHit", statusText: "Looking for an unverified Ticketmaster account in the Database" });
add("n_fin_found", "branch", X + 180, Y + 180, { op: "truthy", left: "{{WAS_ERROR}}", progress: false });
add("n_fin_pick_log", "log", X + 360, Y + 180, { level: "info", message: "Taking the unverified account {{dbHit.email}} from the Database" });
// 2c. One left "finishing" over 30 min ago.
add("n_fin_stale_tc", "tryCatch", X + 180, Y + 360, { catchLog: "No account was left 'finishing' by a stopped run either", catchLevel: "info" });
add("n_fin_stale_pick", "accounts.pick", X + 180, Y + 270, { site: FINISHING, status: "unverified", into: "dbHit", progress: false });
add("n_fin_stale_found", "branch", X + 360, Y + 360, { op: "truthy", left: "{{WAS_ERROR}}", progress: false });
stale("n_fin_age", X + 540, Y + 360, "finStale");
add("n_fin_is_stale", "branch", X + 720, Y + 360, { op: "truthy", left: "{{finStale}}", progress: false });
add("n_fin_stale_log", "log", X + 900, Y + 270, { level: "info", message: "Taking over {{dbHit.email}}: a run marked it 'finishing' over 30 min ago and did not finish it" });
add("n_fin_none_fail", "fail", X + 900, Y + 450, { message: "No unverified Ticketmaster account left to finish on {{tmRegion.site}}; skipped (Task: only finish unverified accounts)" });

link("n_fin_own_tc", "loop", "n_fin_own_pick");
link("n_fin_own_pick", "next", "n_fin_own_tc");
link("n_fin_own_tc", "exit", "n_fin_own_found");
link("n_fin_own_found", "true", "n_fin_tc");
link("n_fin_own_found", "false", "n_fin_own_age");
link("n_fin_own_age", "next", "n_fin_own_stale");
link("n_fin_own_stale", "true", "n_fin_stale_log");
link("n_fin_own_stale", "false", "n_fin_tc");
link("n_fin_tc", "loop", "n_fin_pick");
link("n_fin_pick", "next", "n_fin_tc");
link("n_fin_tc", "exit", "n_fin_found");
link("n_fin_found", "false", "n_fin_pick_log");
link("n_fin_found", "true", "n_fin_stale_tc");
link("n_fin_pick_log", "next", "n_rs_haspw");
link("n_fin_stale_tc", "loop", "n_fin_stale_pick");
link("n_fin_stale_pick", "next", "n_fin_stale_tc");
link("n_fin_stale_tc", "exit", "n_fin_stale_found");
link("n_fin_stale_found", "true", "n_fin_none_fail");
link("n_fin_stale_found", "false", "n_fin_age");
link("n_fin_age", "next", "n_fin_is_stale");
link("n_fin_is_stale", "true", "n_fin_stale_log");
link("n_fin_is_stale", "false", "n_fin_none_fail");
link("n_fin_stale_log", "next", "n_rs_haspw");

// The lookup miss no longer says "creating a new one" (only finish creates nothing).
if (!/creating a new one/.test(node("n_pre_tc").config.catchLog)) throw new Error("n_pre_tc catchLog changed");
node("n_pre_tc").config.catchLog = "No saved Ticketmaster account for {{identity.email}} on {{tmRegion.site}}";
// No own account + only finish -> own "finishing" check, then the Database.
retarget("n_rs_only", "true", "n_rs_only_fail", "n_fin_own_tc");
remove("n_rs_only_fail");
// Own account active/verified + only finish -> the Database (create: skipped as before).
add("n_fin_mode", "branch", P("n_rs_status").x + 180, P("n_rs_status").y + 90, { op: "matches", left: "{{inputs.task}}", right: FINISH_RE, progress: false });
retarget("n_rs_status", "false", "n_pre_fail", "n_fin_mode");
link("n_fin_mode", "true", "n_fin_tc");
link("n_fin_mode", "false", "n_pre_fail");

// No saved password + only finish: set it aside so the next run moves on.
{
  const { x, y } = P("n_rs_nopw_fail");
  add("n_fin_nopw_mode", "branch", x - 180, y + 90, { op: "matches", left: "{{inputs.task}}", right: FINISH_RE, progress: false });
  add("n_fin_nopw_park", "accounts.save", x - 180, y + 180, { id: "{{dbHit.id}}", email: "{{dbHit.email}}", site: FINISHING, status: "unverified", progress: false });
  retarget("n_rs_haspw", "false", "n_rs_nopw_fail", "n_fin_nopw_mode");
  link("n_fin_nopw_mode", "true", "n_fin_nopw_park");
  link("n_fin_nopw_mode", "false", "n_rs_nopw_fail");
  link("n_fin_nopw_park", "next", "n_rs_nopw_fail");
}

// ---- 3. Claim (only finish): re-read, and mark "(finishing)" if unchanged.
{
  const { x, y } = P("n_rs_flag");
  add("n_fin_claim_mode", "branch", x, y + 120, { op: "matches", left: "{{inputs.task}}", right: FINISH_RE, progress: false });
  add("n_fin_reread", "accounts.pick", x + 180, y + 120, { id: "{{tmAccountId}}", into: "finClaim", progress: false });
  add("n_fin_same", "branch", x + 360, y + 120, { op: "==", left: "{{finClaim.updatedAt}}", right: "{{dbHit.updatedAt}}", progress: false });
  add("n_fin_claim", "accounts.save", x + 540, y + 120, { id: "{{tmAccountId}}", email: "{{tmEmail}}", site: FINISHING, status: "unverified", statusText: "Marking the account as being finished by this run" });
  // Two runs that picked the same account in the same instant both pass the
  // re-read; the later save wins. Each re-reads after a pause and keeps the
  // account only if its own profile made the last save.
  add("n_fin_settle", "dwell", x + 540, y + 30, { ms: 1500, progress: false });
  add("n_fin_check", "accounts.pick", x + 720, y + 30, { id: "{{tmAccountId}}", into: "finMine", progress: false });
  add("n_fin_mine", "branch", x + 900, y + 30, { op: "ieq", left: "{{finMine.profileId}}", right: "{{profile.id}}", progress: false });
  add("n_fin_suffix", "setVar", x + 1080, y + 120, { name: "tmKeepSuffix", value: " (finishing)", progress: false });
  add("n_fin_lost_left", "branch", x + 360, y + 240, { op: "<", left: "{{finLost}}", right: 3, progress: false });
  add("n_fin_lost_inc", "math.incVar", x + 540, y + 240, { name: "finLost", current: "{{finLost}}", by: 1, progress: false });
  add("n_fin_lost_log", "log", x + 720, y + 240, { level: "info", message: "Another run just took {{tmEmail}}; picking another account" });
  const after = outOf("n_rs_flag", "next");
  retarget("n_rs_flag", "next", after, "n_fin_claim_mode");
  link("n_fin_claim_mode", "false", after);
  link("n_fin_claim_mode", "true", "n_fin_reread");
  link("n_fin_reread", "next", "n_fin_same");
  link("n_fin_same", "true", "n_fin_claim");
  link("n_fin_claim", "next", "n_fin_settle");
  link("n_fin_settle", "next", "n_fin_check");
  link("n_fin_check", "next", "n_fin_mine");
  link("n_fin_mine", "true", "n_fin_suffix");
  link("n_fin_mine", "false", "n_fin_lost_left");
  link("n_fin_suffix", "next", after);
  link("n_fin_same", "false", "n_fin_lost_left");
  link("n_fin_lost_left", "true", "n_fin_lost_inc");
  link("n_fin_lost_inc", "next", "n_fin_lost_log");
  link("n_fin_lost_log", "next", "n_fin_tc");
  link("n_fin_lost_left", "false", "n_fin_none_fail");
}

// ---- 4. Email code only with this run's inbox.
{
  const { x, y } = P("n_rs_to_email");
  add("n_fin_inbox", "branch", x + 180, y - 90, { op: "ieq", left: "{{tmEmail}}", right: "{{identity.email}}", progress: false });
  add("n_fin_inbox_fail", "fail", x + 360, y - 90, {
    message: "{{tmEmail}} still needs its email code, and this run's inbox is {{identity.email}}. Put {{tmEmail}} on the Email tab to finish it; it stays in '{{tmRegion.site}} (finishing)' until then.",
  });
  retarget("n_rs_to_email", "true", "n_ve_tc", "n_fin_inbox");
  link("n_fin_inbox", "true", "n_ve_tc");
  link("n_fin_inbox", "false", "n_fin_inbox_fail");
}

// ---- 5. Task option text and listing.
const taskInput = graph.runSchema.inputs.find((i) => i.id === "task");
taskInput.hint = "Create: new emails sign up; an email already saved as unverified for this region is signed in with its saved password and finished. Only finish: signs up nobody. Each run takes the next unverified account for the region from the Database (its own email first), marks it '<site> (finishing)' so other runs skip it, and finishes it: email code, phone, then saved as verified. An account a run could not finish stays '(finishing)' and is tried again after 30 min. An account that still needs its email code can only be finished by a run with that email on the Email tab.";
entry.description = entry.description.replace(
  "Emails already saved as unverified are signed in with their saved password and finished.",
  "Emails already saved as unverified are signed in with their saved password and finished; Task = only finish works through the region's unverified accounts in the Database.",
);
if (!entry.description.includes("only finish works through")) throw new Error("manifest description changed");
bundle.exportedAt = new Date().toISOString();
graph.author.signature = "";

const ids = new Set(graph.nodes.map((n) => n.id));
for (const e of graph.edges) if (!ids.has(e.from) || !ids.has(e.to)) throw new Error(`dangling edge ${e.id}`);
const ports = new Set();
for (const e of graph.edges) {
  const key = `${e.from}.${e.fromPort}`;
  if (ports.has(key)) throw new Error(`two edges leave ${key}`);
  ports.add(key);
}
write(taskPath, bundle);
write(manifestPath, manifest);
console.log(`tm 0.4.7 + finish: ${graph.nodes.length} nodes / ${graph.edges.length} edges`);
