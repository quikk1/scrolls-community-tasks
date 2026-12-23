#!/usr/bin/env node
// tm 0.4.8: an unverified account Ticketmaster never created is made again.
//
// Report (12-21/12-23): runs stopped with "Ticketmaster did not ask for the
// password of the saved account ... (it showed: signup); the account may not
// exist there". Ticketmaster does not keep a sign-up that was not finished
// (phone not verified, pause page): the email is free again and the saved
// "unverified" row is only an email and password.
//
// Now, when a resumed account's email opens the sign-up form:
//   - the run's own email (Create, or Only finish with its own email): the
//     run signs it up again with the saved password and saves it on the same
//     Database row (verified, or unverified again if it stops short);
//   - another email (Only finish, picked from the Database): this run cannot
//     read that inbox for the email code, so the row moves to
//     "<site> (not created)" and the run takes the next account (up to 5 in a
//     row). A later run with that email on the Email tab finds the row there
//     and creates it again on the same row.
// The sign-up form now types {{tmPassword}} (the saved password when making
// an account again; the profile's password otherwise, as before).
// The unverified notes and log no longer say the account was created.
//
// Usage: node scripts/patch-tm-0.4.8.cjs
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
const insertAfter = (from, port, chain) => {
  const to = outOf(from, port);
  retarget(from, port, to, chain[0]);
  for (let i = 0; i + 1 < chain.length; i++) link(chain[i], "next", chain[i + 1]);
  link(chain[chain.length - 1], "next", to);
};
const P = (id) => node(id).position;
const NOT_CREATED = "{{tmRegion.site}} (not created)";
const FINISH_RE = "^finish$";
const GONE_MAX = 5;

// ---- 1. Per-run counter of accounts found missing.
{
  const { x, y } = P("n_acct_lost0");
  add("n_acct_gone0", "setVar", x + 60, y + 90, { name: "finGone", value: 0, progress: false });
  insertAfter("n_acct_lost0", "next", ["n_acct_gone0"]);
}

// ---- 2. The sign-up form types the account's password.
if (node("n_ufo7cetl").config.value !== "{{identity.password}}") throw new Error("n_ufo7cetl value changed");
node("n_ufo7cetl").config.value = "{{tmPassword}}";

// ---- 3. Resumed account, sign-up form shown: make it again or set it aside.
{
  const { x, y } = P("n_rs_not_pw_fail");
  add("n_rs_is_signup", "branch", x, y + 120, { op: "matches", left: "{{tmScreen.kind}}", right: "^signup$", progress: false });
  add("n_rs_remake_own", "branch", x + 180, y + 120, { op: "ieq", left: "{{tmEmail}}", right: "{{identity.email}}", progress: false });
  add("n_rs_remake_log", "log", x + 360, y + 60, {
    level: "warn",
    message: "Ticketmaster has no account for {{tmEmail}} (the run that saved it did not finish the sign-up); signing it up again with the saved password",
  });
  add("n_rs_remake_flag", "setVar", x + 540, y + 60, { name: "tmResume", value: "", progress: false });
  add("n_rs_gone_mode", "branch", x + 360, y + 210, { op: "matches", left: "{{inputs.task}}", right: FINISH_RE, progress: false });
  add("n_rs_gone_save", "accounts.save", x + 540, y + 210, {
    id: "{{tmAccountId}}",
    email: "{{tmEmail}}",
    site: NOT_CREATED,
    status: "unverified",
    notes: "Ticketmaster has no account for this email: the run that saved it did not finish the sign-up. A run with this email on the Email tab signs it up again.",
    statusText: "Setting the account aside: Ticketmaster never created it",
  });
  add("n_rs_gone_log", "log", x + 720, y + 210, {
    level: "warn",
    message: "Ticketmaster has no account for {{tmEmail}}; it needs its email code to be made again, which only a run with that email on the Email tab can read. Moved it to '{{tmRegion.site}} (not created)'",
  });
  add("n_fin_gone_left", "branch", x + 900, y + 210, { op: "<", left: "{{finGone}}", right: GONE_MAX - 1, progress: false });
  add("n_fin_gone_inc", "math.incVar", x + 1080, y + 150, { name: "finGone", current: "{{finGone}}", by: 1, progress: false });
  add("n_fin_gone_fail", "fail", x + 1080, y + 270, {
    message: `${GONE_MAX} unverified accounts in a row had never been created on Ticketmaster; moved them to '{{tmRegion.site}} (not created)'. Put their emails on the Email tab to make them again`,
  });
  retarget("n_rs_is_pw", "false", "n_rs_not_pw_fail", "n_rs_is_signup");
  link("n_rs_is_signup", "true", "n_rs_remake_own");
  link("n_rs_is_signup", "false", "n_rs_not_pw_fail");
  link("n_rs_remake_own", "true", "n_rs_remake_log");
  link("n_rs_remake_log", "next", "n_rs_remake_flag");
  link("n_rs_remake_flag", "next", "n_ar_check");
  link("n_rs_remake_own", "false", "n_rs_gone_mode");
  link("n_rs_gone_mode", "true", "n_rs_gone_save");
  link("n_rs_gone_mode", "false", "n_rs_not_pw_fail");
  link("n_rs_gone_save", "next", "n_rs_gone_log");
  link("n_rs_gone_log", "next", "n_fin_gone_left");
  link("n_fin_gone_left", "true", "n_fin_gone_inc");
  link("n_fin_gone_inc", "next", "n_fin_tc");
  link("n_fin_gone_left", "false", "n_fin_gone_fail");
}

// ---- 4. Own email set aside earlier: pick it up again (Create and Only finish).
{
  const { x, y } = P("n_pre_branch");
  add("n_nc_tc", "tryCatch", x + 180, y - 180, { catchLog: "Nothing set aside for it in '{{tmRegion.site}} (not created)' either", catchLevel: "info", progress: false });
  add("n_nc_pick", "accounts.pick", x + 180, y - 270, { site: NOT_CREATED, emailLike: "{{identity.email}}", status: "unverified", into: "dbHit", progress: false });
  add("n_nc_found", "branch", x + 360, y - 180, { op: "truthy", left: "{{WAS_ERROR}}", progress: false });
  add("n_nc_log", "log", x + 540, y - 270, {
    level: "info",
    message: "{{identity.email}} was set aside because Ticketmaster never created it; trying it again",
  });
  retarget("n_pre_branch", "true", "n_rs_only", "n_nc_tc");
  link("n_nc_tc", "loop", "n_nc_pick");
  link("n_nc_pick", "next", "n_nc_tc");
  link("n_nc_tc", "exit", "n_nc_found");
  link("n_nc_found", "true", "n_rs_only");
  link("n_nc_found", "false", "n_nc_log");
  link("n_nc_log", "next", "n_rs_haspw");
}

// ---- 5. Unverified saves: not "created".
{
  const sms = node("n_sms_keep").config;
  if (!sms.notes.startsWith("Created on {{tmRegion.site}} ({{tmRegion.name}}); email verified, phone NOT verified")) throw new Error("n_sms_keep notes changed");
  sms.notes = sms.notes.replace(
    "Created on {{tmRegion.site}} ({{tmRegion.name}}); email verified, phone NOT verified",
    "Sign-up not finished on {{tmRegion.site}} ({{tmRegion.name}}): phone NOT verified",
  ) + ". Ticketmaster may not keep it; a run with this email finishes it or signs it up again.";
  const bap = node("n_bap_keep").config;
  if (!bap.notes.startsWith("Created on {{tmRegion.site}} ({{tmRegion.name}}); not verified:")) throw new Error("n_bap_keep notes changed");
  bap.notes = bap.notes.replace(
    "Created on {{tmRegion.site}} ({{tmRegion.name}}); not verified:",
    "Sign-up not finished on {{tmRegion.site}} ({{tmRegion.name}}):",
  ) + ". Ticketmaster may not keep it; a run with this email finishes it or signs it up again.";
  bap.statusText = "Ticketmaster paused the browser; saving the account as unverified";
  node("n_sms_keep_log").config.message = "Saved to the Database as unverified (phone not verified): {{tmEmail}}. A later run with this email finishes it or signs it up again";
}

// ---- 6. Version, option text, listing.
const taskInput = graph.runSchema.inputs.find((i) => i.id === "task");
taskInput.hint = "Create: new emails sign up; an email already saved as unverified for this region is signed in with its saved password and finished, or signed up again if Ticketmaster did not keep it. Only finish: signs up no new emails. Each run takes the next unverified account for the region from the Database (its own email first), marks it '<site> (finishing)' so other runs skip it, and finishes it: email code, phone, then saved as verified. An account a run could not finish stays '(finishing)' and is tried again after 30 min. An account that still needs its email code, or that Ticketmaster did not keep, can only be finished by a run with that email on the Email tab; the latter waits in '<site> (not created)'.";
graph.version = "0.4.8";
entry.version = "0.4.8";
const before = entry.description;
entry.description = entry.description.replace(
  "Emails already saved as unverified are signed in with their saved password and finished;",
  "Emails already saved as unverified are signed in with their saved password and finished, or signed up again if Ticketmaster did not keep them;",
);
if (entry.description === before) throw new Error("manifest description changed");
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
console.log(`tm 0.4.8: ${graph.nodes.length} nodes, ${graph.edges.length} edges`);
