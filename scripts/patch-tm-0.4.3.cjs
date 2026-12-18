#!/usr/bin/env node
// tm 0.4.2 -> 0.4.3: notice Ticketmaster's "browsing activity has been paused"
// page as soon as it shows, at every step of the sign-up.
//
// 0.4.2 looked for a block page only for 4 seconds after opening the home
// page and the sign-in page. The sign-in panel often renders later than that,
// and the pause page can also replace the sign-up form, the verify page or
// the phone step, so the run then waited up to 2 minutes for an email field
// or button that never came and failed with a timeout.
//
// - Each step now waits for whichever shows first: the control it needs or
//   the pause / Access Denied page (sign-in, after the email, after the
//   sign-up form, after the email code).
// - Once the account exists (after the sign-up form), it is saved to the
//   Database as unverified with its session before the run stops.
// - The email field then waits 30 s instead of 2 minutes.
//
// Usage: node scripts/patch-tm-0.4.3.cjs   (guarded by version)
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
if (graph.version !== "0.4.2" || entry.version !== "0.4.2") {
  throw new Error(`expected tm 0.4.2, found graph ${graph.version} / manifest ${entry.version}`);
}
const VERSION = "0.4.3";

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
const unlink = (from, fromPort, to) => {
  const before = graph.edges.length;
  graph.edges = graph.edges.filter((e) => !(e.from === from && e.fromPort === fromPort && e.to === to));
  if (graph.edges.length !== before - 1) throw new Error(`expected exactly one ${from}.${fromPort} -> ${to} edge`);
};

// Waits for the first of: the pause / Access Denied page, or one of the
// step's own controls. Visible text only (innerText), so hidden templates and
// script data never count. The patterns are the page's own headings, not
// words that consent or privacy copy could contain.
const BLOCK = String.raw`/browsing activity has been paused|Access Denied|Reference #\s*\d/i`;
const screen = (step, targets, ms) => `const BLOCK = ${BLOCK};
const step = ${JSON.stringify(step)};
const targets = ${JSON.stringify(targets)};
const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
const deadline = Date.now() + ${ms};
while (Date.now() < deadline) {
  const text = document.body ? document.body.innerText : "";
  if (BLOCK.test(text)) {
    const lines = text.split("\\n").map((s) => s.trim()).filter(Boolean);
    const at = Math.max(0, lines.findIndex((s) => BLOCK.test(s)));
    return { kind: "blocked", step, text: lines.slice(at, at + 3).join(" | ").slice(0, 300) };
  }
  for (const [kind, sel] of Object.entries(targets)) {
    if (Array.from(document.querySelectorAll(sel)).some(shown)) return { kind, step };
  }
  await new Promise((r) => setTimeout(r, 300));
}
return { kind: "none", step };`;

const SIGNIN_CHECK = "n_anti2_check", SIGNIN_BRANCH = "n_anti2_branch";
const EMAIL_FILL = "n_4ztsjjj0", EMAIL_SUBMIT = "n_tzhd7i6s", AR_CHECK = "n_ar_check";
const SIGNUP_SUBMIT = "n_c0qokk55", VE_TC = "n_ve_tc";
const CODE_SUBMIT = "n_o5xqn2dg", PHONE_OPEN = "n_1m6xjm70";
for (const id of [SIGNIN_CHECK, SIGNIN_BRANCH, EMAIL_FILL, EMAIL_SUBMIT, AR_CHECK, SIGNUP_SUBMIT, VE_TC, CODE_SUBMIT, PHONE_OPEN]) node(id);
if (node(SIGNIN_CHECK).kind !== "elementExists" || node(SIGNIN_BRANCH).config.left !== "{{pausedBot2}}") throw new Error("sign-in block check changed");

// ---- Shared stop: fail, or keep the created account first.
const fx = node(PHONE_OPEN).position.x + 400, fy = node(PHONE_OPEN).position.y + 400;
add("n_bap_fail", "fail", fx + 360, fy, {
  message: "Ticketmaster showed its \"browsing activity has been paused\" / Access Denied page {{tmScreen.step}}; stopping this run. Page: {{tmScreen.text}}",
});
add("n_bap_keep", "accounts.save", fx, fy, {
  email: "{{identity.email}}",
  password: "{{identity.password}}",
  status: "unverified",
  site: "{{tmRegion.site}}",
  session: true,
  notes: "Created on {{tmRegion.site}} ({{tmRegion.name}}); not verified: Ticketmaster paused the browser {{tmScreen.step}} ({{tmScreen.text}})",
  statusText: "Ticketmaster paused the browser; saving the created account as unverified",
});
add("n_bap_keep_log", "log", fx + 180, fy, { level: "warn", message: "Account saved to the Database as unverified (Ticketmaster paused the browser {{tmScreen.step}}): {{identity.email}}" });
link("n_bap_keep", "next", "n_bap_keep_log");
link("n_bap_keep_log", "next", "n_bap_fail");

// ---- 1. Sign-in page: the email field or the pause page, up to 45 s.
Object.assign(node(SIGNIN_CHECK), { kind: "evaluate" });
node(SIGNIN_CHECK).config = {
  into: "tmScreen",
  script: screen("on the sign-in page", { email: "input#email-input" }, 45000),
  statusText: "Waiting for the sign-in form (or a Ticketmaster block page)",
};
node(SIGNIN_BRANCH).config = { op: "matches", left: "{{tmScreen.kind}}", right: "^blocked$" };
node(EMAIL_FILL).config.timeoutMs = 30000;

// Inserts a screen check between `from` and `to`; blocked goes to `stop`.
const guard = (prefix, from, to, step, targets, ms, stop) => {
  const p = node(from).position;
  add(`${prefix}_screen`, "evaluate", p.x + 60, p.y + 60, { into: "tmScreen", script: screen(step, targets, ms), statusText: `Waiting for the next page ${step}` });
  add(`${prefix}_blocked`, "branch", p.x + 120, p.y + 120, { op: "matches", left: "{{tmScreen.kind}}", right: "^blocked$" });
  unlink(from, "next", to);
  link(from, "next", `${prefix}_screen`);
  link(`${prefix}_screen`, "next", `${prefix}_blocked`);
  link(`${prefix}_blocked`, "true", stop);
  link(`${prefix}_blocked`, "false", to);
};

// ---- 2. After the email: sign-up form, existing account or error banner.
guard("n_bap_email", EMAIL_SUBMIT, AR_CHECK, "after the email address was entered", {
  signup: "input#firstName-input",
  password: 'input#password-input, input[type="password"]',
  error: 'div[data-bdd="error-banner"]',
}, 30000, "n_bap_fail");

// ---- 3. After the sign-up form: the verify page or the code form.
guard("n_bap_signup", SIGNUP_SUBMIT, VE_TC, "after the sign-up form was submitted", {
  verify: '[data-bdd="verify-email-button"]',
  code: "input#otp-input-input",
}, 30000, "n_bap_keep");

// ---- 4. After the email code: the phone step.
guard("n_bap_code", CODE_SUBMIT, PHONE_OPEN, "after the email code was submitted", {
  phone: '[data-bdd="verify-phone-button"]',
  tel: 'input[type="tel"]',
}, 30000, "n_bap_keep");

// ---- Listing.
graph.version = VERSION;
entry.version = VERSION;
manifest.updatedAt = "2026-12-18";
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
console.log(`tm ${VERSION}: ${graph.nodes.length} nodes, ${graph.edges.length} edges`);
