#!/usr/bin/env node
// tm 0.4.5 (second part): finish accounts saved as "unverified".
//
// Runs whose email was already saved to the Database as unverified (created,
// then stopped at the email or phone step, or by a pause page) used to stop
// with "Already registered - email already used (skipped: found in
// database)", so those accounts were never finished.
//
// - Such a run now signs in with the account's saved password and goes on
//   with whatever is missing: email verification, then phone verification,
//   then the passkey prompt and the final check, and saves the same Database
//   row as verified (its id, its saved password, the new session). If no
//   verification step shows, it stays unverified (never marked on a guess).
// - New Process option "Task": "Create accounts and finish unverified ones"
//   (default) or "Only finish unverified accounts" (emails with no unverified
//   account are skipped, nothing new is signed up).
// - Accounts saved as active or verified are still skipped.
// - Status texts no longer show raw {{...}} placeholders (the app does not fill
//   them in on status lines).
//
// Usage: node scripts/patch-tm-0.4.5-resume.cjs   (after patch-tm-0.4.5.cjs)
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const taskPath = path.join(root, "tasks", "tm.arcana-task.json");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");

const bundle = read(taskPath);
const graph = bundle.graph;
if (graph.version !== "0.4.5") throw new Error(`expected tm 0.4.5, found ${graph.version}`);

const byId = new Map(graph.nodes.map((n) => [n.id, n]));
if (byId.has("n_rs_status")) throw new Error("resume flow already applied");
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
const unlink = (from, fromPort, to) => {
  const before = graph.edges.length;
  graph.edges = graph.edges.filter((e) => !(e.from === from && e.fromPort === fromPort && e.to === to));
  if (graph.edges.length !== before - 1) throw new Error(`expected exactly one ${from}.${fromPort} -> ${to} edge`);
};

const START = "n_1", REGION = "n_region_pick";
const PRE_BRANCH = "n_pre_branch", PRE_FAIL = "n_pre_fail", OPEN = "n_2";
const EMAIL_BLOCKED = "n_bap_email_blocked", AR_CHECK = "n_ar_check";
const VE_TC = "n_ve_tc", PHONE_CLICK = "n_1m6xjm70", SMS_INIT = "n_sms_init", BAP_FAIL = "n_bap_fail";
const SAVES = ["n_gpectape", "n_sms_keep", "n_bap_keep"];
for (const id of [START, REGION, PRE_BRANCH, PRE_FAIL, OPEN, EMAIL_BLOCKED, AR_CHECK, VE_TC, PHONE_CLICK, SMS_INIT, BAP_FAIL, ...SAVES]) node(id);
if (node(PRE_BRANCH).config.left !== "{{WAS_ERROR}}") throw new Error(`${PRE_BRANCH} changed`);

// ---- 1. Per-run account: a new one, or the saved unverified one.
const sx = node(START).position.x, sy = node(START).position.y;
add("n_acct_id0", "setVar", sx, sy + 110, { name: "tmAccountId", value: "" });
add("n_acct_pw0", "setVar", sx + 180, sy + 110, { name: "tmPassword", value: "{{identity.password}}" });
add("n_acct_resume0", "setVar", sx + 360, sy + 110, { name: "tmResume", value: "" });
unlink(START, "next", REGION);
link(START, "next", "n_acct_id0");
link("n_acct_id0", "next", "n_acct_pw0");
link("n_acct_pw0", "next", "n_acct_resume0");
link("n_acct_resume0", "next", REGION);
// Every save names that account and its password: a resumed account keeps
// its row (and password), a new one is created as before (blank id).
for (const id of SAVES) {
  const c = node(id).config;
  if (c.password !== "{{identity.password}}") throw new Error(`${id} password changed`);
  c.password = "{{tmPassword}}";
  c.id = "{{tmAccountId}}";
}

// ---- 2. After the Database check.
const px = node(PRE_BRANCH).position.x, py = node(PRE_BRANCH).position.y;
// Not in the Database: sign up, unless the run only finishes accounts.
add("n_rs_only", "branch", px + 180, py - 110, { op: "matches", left: "{{inputs.task}}", right: "^finish$" });
add("n_rs_only_fail", "fail", px + 360, py - 110, {
  message: "No unverified Ticketmaster account saved for {{identity.email}} on {{tmRegion.site}}; skipped (Task: only finish unverified accounts)",
});
unlink(PRE_BRANCH, "true", OPEN);
link(PRE_BRANCH, "true", "n_rs_only");
link("n_rs_only", "true", "n_rs_only_fail");
link("n_rs_only", "false", OPEN);
// In the Database: unverified ones are finished, the rest skipped as before.
add("n_rs_status", "branch", px + 180, py + 110, { op: "matches", left: "{{dbHit.status}}", right: "^unverified$" });
add("n_rs_haspw", "branch", px + 360, py + 110, { op: "truthy", left: "{{dbHit.password}}" });
add("n_rs_nopw_fail", "fail", px + 540, py + 220, { message: "The unverified account {{identity.email}} on {{tmRegion.site}} has no saved password; cannot sign in to finish it" });
add("n_rs_id", "setVar", px + 540, py + 110, { name: "tmAccountId", value: "{{dbHit.id}}" });
add("n_rs_pw", "setVar", px + 720, py + 110, { name: "tmPassword", value: "{{dbHit.password}}" });
add("n_rs_flag", "setVar", px + 900, py + 110, { name: "tmResume", value: "yes" });
add("n_rs_log", "log", px + 1080, py + 110, { level: "info", message: "{{identity.email}} is saved as unverified on {{tmRegion.site}}; signing in to finish its verification" });
unlink(PRE_BRANCH, "false", PRE_FAIL);
link(PRE_BRANCH, "false", "n_rs_status");
link("n_rs_status", "false", PRE_FAIL);
link("n_rs_status", "true", "n_rs_haspw");
link("n_rs_haspw", "false", "n_rs_nopw_fail");
link("n_rs_haspw", "true", "n_rs_id");
link("n_rs_id", "next", "n_rs_pw");
link("n_rs_pw", "next", "n_rs_flag");
link("n_rs_flag", "next", "n_rs_log");
link("n_rs_log", "next", OPEN);

// ---- 3. Sign in after the email: the password page, then whatever is missing.
const SCREEN_SRC = node("n_bap_signup_screen").config.script;
const screen = (step, targets) => {
  const s = SCREEN_SRC
    .replace(/const step = .*;/, `const step = ${JSON.stringify(step)};`)
    .replace(/const targets = .*;/, `const targets = ${JSON.stringify(targets)};`);
  if (!s.includes(JSON.stringify(step)) || !s.includes(JSON.stringify(targets))) throw new Error("screen script changed");
  return s;
};
const CONSENT = node("n_cmp_email_find").config.script;
const ex = node(EMAIL_BLOCKED).position.x, ey = node(EMAIL_BLOCKED).position.y + 500;
add("n_rs_resuming", "branch", ex, ey, { op: "matches", left: "{{tmResume}}", right: "^yes$" });
add("n_rs_is_pw", "branch", ex + 180, ey, { op: "matches", left: "{{tmScreen.kind}}", right: "^password$" });
add("n_rs_not_pw_fail", "fail", ex + 180, ey + 110, {
  message: "Ticketmaster did not ask for the password of the saved account {{identity.email}} on {{tmRegion.site}} (it showed: {{tmScreen.kind}}); the account may not exist there",
});
add("n_rs_fill_pw", "fill", ex + 360, ey, { timeoutMs: 30000, selector: 'input#password-input, input[type="password"]', value: "{{tmPassword}}", cadenceMs: 90, statusText: "Signing in with the saved password" });
add("n_rs_cmp_find", "evaluate", ex + 540, ey - 110, { into: "cookieBanner", script: CONSENT, progress: false });
add("n_rs_cmp_branch", "branch", ex + 540, ey, { op: "truthy", left: "{{cookieBanner.found}}" });
add("n_rs_cmp_click", "mouse.click", ex + 720, ey - 110, { x: "{{cookieBanner.x}}", y: "{{cookieBanner.y}}", statusText: "Closing the cookie banner" });
add("n_rs_cmp_settle", "dwell", ex + 900, ey - 110, { ms: 800 });
add("n_rs_submit", "click", ex + 720, ey, { delayMs: 0, force: false, timeoutMs: 30000, selector: 'button[type="submit"]:visible', statusText: "Signing in" });
add("n_rs_screen", "evaluate", ex + 900, ey, {
  into: "tmScreen",
  script: screen("after signing in to the unverified account", {
    email: '[data-bdd="verify-email-button"]',
    code: "input#otp-input-input",
    phone: '[data-bdd="verify-phone-button"]',
    tel: 'input[type="tel"]',
    error: 'div[data-bdd="error-banner"]',
  }),
  statusText: "Waiting for the page after signing in",
});
add("n_rs_blocked", "branch", ex + 1080, ey, { op: "matches", left: "{{tmScreen.kind}}", right: "^blocked$" });
add("n_rs_to_email", "branch", ex + 1080, ey + 110, { op: "matches", left: "{{tmScreen.kind}}", right: "^(email|code)$" });
add("n_rs_to_phone", "branch", ex + 1080, ey + 220, { op: "matches", left: "{{tmScreen.kind}}", right: "^phone$" });
add("n_rs_to_tel", "branch", ex + 1080, ey + 275, { op: "matches", left: "{{tmScreen.kind}}", right: "^tel$" });
add("n_rs_is_error", "branch", ex + 1080, ey + 330, { op: "matches", left: "{{tmScreen.kind}}", right: "^error$" });
add("n_rs_error_text", "extractAll", ex + 1260, ey + 330, { selector: 'div[data-bdd="error-banner"]:visible', into: "signinError" });
add("n_rs_error_fail", "fail", ex + 1440, ey + 330, { message: "Ticketmaster refused the saved password for {{identity.email}} on {{tmRegion.site}}: {{signinError}}" });
add("n_rs_phone_log", "log", ex + 1260, ey + 220, { level: "info", message: "Email already verified; going on with the phone" });
add("n_rs_tel_log", "log", ex + 1260, ey + 275, { level: "info", message: "Email already verified and the phone form is open; going on with the phone" });
// Nothing recognised: do not mark it verified on a guess. It stays unverified
// in the Database, so a later run tries again.
add("n_rs_none_url", "evaluate", ex + 1260, ey + 440, { into: "rsUrl", script: "return location.href;", progress: false });
add("n_rs_none_fail", "fail", ex + 1440, ey + 440, {
  message: "Signed in to the unverified account {{identity.email}}, but Ticketmaster showed no email or phone verification step within 30 s (page: {{rsUrl}}); left as unverified",
});

unlink(EMAIL_BLOCKED, "false", AR_CHECK);
link(EMAIL_BLOCKED, "false", "n_rs_resuming");
link("n_rs_resuming", "false", AR_CHECK);
link("n_rs_resuming", "true", "n_rs_is_pw");
link("n_rs_is_pw", "false", "n_rs_not_pw_fail");
link("n_rs_is_pw", "true", "n_rs_fill_pw");
link("n_rs_fill_pw", "next", "n_rs_cmp_find");
link("n_rs_cmp_find", "next", "n_rs_cmp_branch");
link("n_rs_cmp_branch", "true", "n_rs_cmp_click");
link("n_rs_cmp_click", "next", "n_rs_cmp_settle");
link("n_rs_cmp_settle", "next", "n_rs_submit");
link("n_rs_cmp_branch", "false", "n_rs_submit");
link("n_rs_submit", "next", "n_rs_screen");
link("n_rs_screen", "next", "n_rs_blocked");
link("n_rs_blocked", "true", BAP_FAIL);
link("n_rs_blocked", "false", "n_rs_to_email");
link("n_rs_to_email", "true", VE_TC);
link("n_rs_to_email", "false", "n_rs_to_phone");
link("n_rs_to_phone", "true", "n_rs_phone_log");
link("n_rs_phone_log", "next", PHONE_CLICK);
link("n_rs_to_phone", "false", "n_rs_to_tel");
link("n_rs_to_tel", "true", "n_rs_tel_log");
link("n_rs_tel_log", "next", SMS_INIT);
link("n_rs_to_tel", "false", "n_rs_is_error");
link("n_rs_is_error", "true", "n_rs_error_text");
link("n_rs_error_text", "next", "n_rs_error_fail");
link("n_rs_is_error", "false", "n_rs_none_url");
link("n_rs_none_url", "next", "n_rs_none_fail");

// ---- 4. Process option.
const inputs = graph.runSchema.inputs;
const regionAt = inputs.findIndex((i) => i.id === "region");
if (regionAt < 0 || inputs.some((i) => i.id === "task")) throw new Error("unexpected Process inputs");
inputs.splice(regionAt + 1, 0, {
  id: "task",
  type: "select",
  label: "Task",
  default: "create",
  options: [
    { value: "create", label: "Create accounts and finish unverified ones" },
    { value: "finish", label: "Only finish unverified accounts" },
  ],
  hint: "An email already saved in the Database as unverified for this region (created, but its email or phone was not verified) is signed in with its saved password and finished: email code, then phone, then saved as verified. \"Only finish\" skips emails without such an account and signs up nobody. Put those accounts' emails on the Email tab.",
});
const about = inputs.find((i) => i.id === "about");
if (about && !about.hint.includes("finish")) about.hint += " Emails already saved as unverified are signed in and finished instead of skipped.";

// ---- 5. Status lines show text as written: no {{...}} placeholders there.
const statusFixes = {
  n_2: "Opening the Ticketmaster site",
  n_glvj5zbl: "Opening the Ticketmaster site to confirm the signed-in account",
  n_phone_pick: "Phone country: selecting it in the menu",
  n_phone_selected: "Phone country: confirming the selection before renting a number",
  n_res_select: "Signup form: choosing the country of residence",
  n_res_pick_click: "Signup form: choosing the country of residence",
  n_post_click: "Finishing sign-up: clicking the next prompt",
};
for (const [id, text] of Object.entries(statusFixes)) node(id).config.statusText = text;
for (const n of graph.nodes) {
  const t = n.config && n.config.statusText;
  if (typeof t === "string" && t.includes("{{")) {
    n.config.statusText = t.replace(/\s*\(?\{\{[^}]+\}\}\)?/g, "").replace(/\s{2,}/g, " ").trim();
  }
}

// ---- Checks.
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
const manifestPath = path.join(root, "manifest.json");
const manifest = read(manifestPath);
const entry = manifest.tasks.find((t) => t.id === "tm");
if (entry.version !== "0.4.5") throw new Error(`manifest tm ${entry.version}`);
const NOTE = " Emails already saved as unverified are signed in with their saved password and finished.";
if (!entry.description.includes(NOTE)) entry.description += NOTE;
write(manifestPath, manifest);
console.log(`tm ${graph.version} + resume: ${graph.nodes.length} nodes, ${graph.edges.length} edges`);
for (const n of graph.nodes) if (/\{\{/.test(n.config.statusText || "")) throw new Error(`placeholder left in ${n.id}`);
