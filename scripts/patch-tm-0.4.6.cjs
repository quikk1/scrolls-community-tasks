#!/usr/bin/env node
// tm 0.4.6: waits that survive redirects and the Scrolls Browser's eval limit,
// no stall on a postal code Ticketmaster switched off, one more go at the email.
//
// Report (DE, Scrolls Browser, 12-18): runs stopped with
//   Step "evaluate": ... dom.eval: eval world reset
//   Step "evaluate": ... sx-bridge timeout: dom.eval
// while "Waiting for the sign-in form", and with a 120 s fill timeout on
// input#postalCode-input after the country of residence was set to France.
//
// - The page waits (sign-in form, after email, after sign-up, after the email
//   code, after the phone refresh, after signing in to an unverified account)
//   used to be one script that polled for 30-45 s inside the page. The Scrolls
//   Browser allows one page script 6 s on the first try (25 s on retries), and
//   a redirect (identity.ticketmaster.<tld> -> auth.ticketmaster.com) throws
//   the script away, so a slow sign-in page failed the run. Each wait is now a
//   loop of 4-second checks; a check thrown away by a redirect counts as
//   "nothing yet" and the next one runs on the new page. Same total time.
// - Postal code: Ticketmaster switches the field off for some countries of
//   residence (seen: France on ticketmaster.de). The run now checks the field
//   (3 s) and skips it when it is off or absent, instead of waiting 120 s.
// - Email field: if it does not show within 20 s after the sign-in page was
//   found, the run waits for the sign-in page again (pause page included) and
//   tries once more.
// - The address-country notice no longer says to use other addresses: the
//   country of residence is set from the address since 0.4.5.
//
// Usage: node scripts/patch-tm-0.4.6.cjs   (guarded by version)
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
if (graph.version !== "0.4.5" || entry.version !== "0.4.5") {
  throw new Error(`expected tm 0.4.5, found graph ${graph.version} / manifest ${entry.version}`);
}
const VERSION = "0.4.6";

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
const into = (id) => graph.edges.filter((e) => e.to === id);
const nextOf = (id, port = "next") => {
  const out = graph.edges.filter((e) => e.from === id && e.fromPort === port);
  if (out.length !== 1) throw new Error(`expected one ${id}.${port} edge`);
  return out[0].to;
};

// ---- 1. Page waits as loops of short checks.
const POLL_MS = 4000;
const pollLoop = (id, totalMs) => {
  const n = node(id);
  const v = n.config.into;
  const before = n.config.script;
  n.config.script = before.replace(/const deadline = Date\.now\(\) \+ \d+;/, `const deadline = Date.now() + ${POLL_MS};`);
  if (n.config.script === before) throw new Error(`${id}: no deadline line`);
  if (!/return \{ kind: "none"(, step)? \};\s*$/.test(n.config.script)) throw new Error(`${id}: does not end with kind none`);
  const stepMatch = /const step = (".*?");/.exec(n.config.script);
  const max = Math.ceil(totalMs / POLL_MS);
  const counter = `${id}_polls`;
  const x = n.position.x, y = n.position.y;
  const after = nextOf(id);
  const entries = into(id);
  for (const e of entries) e.to = `${id}_w0`;
  unlink(id, "next", after);
  add(`${id}_w0`, "setVar", x - 180, y - 90, { name: counter, value: 0 });
  add(`${id}_wtc`, "tryCatch", x, y - 90, { catchLog: "The page changed while waiting; checking the new page", catchLevel: "info" });
  add(`${id}_wreset`, "setVar", x + 180, y - 180, { name: v, value: stepMatch ? { kind: "none", step: JSON.parse(stepMatch[1]) } : { kind: "none" } });
  add(`${id}_winc`, "math.incVar", x + 180, y - 90, { name: counter, current: `{{${counter}}}`, by: 1 });
  add(`${id}_wnone`, "branch", x + 360, y - 90, { op: "matches", left: `{{${v}.kind}}`, right: "^none$" });
  add(`${id}_wleft`, "branch", x + 540, y - 90, { op: "<", left: `{{${counter}}}`, right: max });
  add(`${id}_wdwell`, "dwell", x + 540, y - 180, { ms: 400 });
  link(`${id}_w0`, "next", `${id}_wtc`);
  link(`${id}_wtc`, "loop", id);
  link(id, "next", `${id}_wtc`);
  link(`${id}_wtc`, "catch", `${id}_wreset`);
  link(`${id}_wtc`, "exit", `${id}_winc`);
  link(`${id}_winc`, "next", `${id}_wnone`);
  link(`${id}_wnone`, "false", after);
  link(`${id}_wnone`, "true", `${id}_wleft`);
  link(`${id}_wleft`, "true", `${id}_wdwell`);
  link(`${id}_wdwell`, "next", `${id}_wtc`);
  link(`${id}_wleft`, "false", after);
  return { entry: `${id}_w0`, after };
};
const signinWait = pollLoop("n_anti2_check", 45000);
pollLoop("n_bap_email_screen", 30000);
pollLoop("n_bap_signup_screen", 30000);
pollLoop("n_bap_code_screen", 30000);
pollLoop("n_smsblk_find", 30000);
pollLoop("n_rs_screen", 30000);

// ---- 2. Email field: one more go after waiting for the sign-in page again.
const EMAIL = "n_4ztsjjj0", EMAIL_NEXT = nextOf(EMAIL);
const ex = node(EMAIL).position.x, ey = node(EMAIL).position.y;
node(EMAIL).config.timeoutMs = 20000;
for (const e of into(EMAIL)) e.to = "n_email_tc";
unlink(EMAIL, "next", EMAIL_NEXT);
add("n_email_tc", "tryCatch", ex, ey + 120, { catchLog: "The email field did not show ({{LAST_ERROR}})", catchLevel: "warn" });
add("n_email_failed", "branch", ex + 180, ey + 120, { op: "truthy", left: "{{WAS_ERROR}}" });
add("n_email_left", "branch", ex + 360, ey + 120, { op: "<", left: "{{emailFillTries}}", right: 1 });
add("n_email_inc", "math.incVar", ex + 540, ey + 120, { name: "emailFillTries", current: "{{emailFillTries}}", by: 1 });
add("n_email_again_log", "log", ex + 720, ey + 120, { level: "info", message: "Waiting for the sign-in page again before entering the email address" });
add("n_email_fail", "fail", ex + 360, ey + 240, { message: "The sign-in page did not show the email field ({{LAST_ERROR}})" });
link("n_email_tc", "loop", EMAIL);
link(EMAIL, "next", "n_email_tc");
link("n_email_tc", "exit", "n_email_failed");
link("n_email_failed", "false", EMAIL_NEXT);
link("n_email_failed", "true", "n_email_left");
link("n_email_left", "false", "n_email_fail");
link("n_email_left", "true", "n_email_inc");
link("n_email_inc", "next", "n_email_again_log");
link("n_email_again_log", "next", signinWait.entry);
// Counter set once per run, next to the other per-run values.
const RESUME0 = "n_acct_resume0", RESUME0_NEXT = nextOf(RESUME0);
unlink(RESUME0, "next", RESUME0_NEXT);
add("n_email_tries0", "setVar", node(RESUME0).position.x + 180, node(RESUME0).position.y, { name: "emailFillTries", value: 0 });
link(RESUME0, "next", "n_email_tries0");
link("n_email_tries0", "next", RESUME0_NEXT);

// ---- 3. Postal code only when the form asks for it.
const ZIP = "n_tgnrdtny", ZIP_NEXT = nextOf(ZIP);
const zx = node(ZIP).position.x, zy = node(ZIP).position.y;
node(ZIP).config.timeoutMs = 30000;
for (const e of into(ZIP)) e.to = "n_zip_check";
add("n_zip_check", "evaluate", zx - 180, zy - 120, {
  into: "zipField",
  progress: false,
  script: [
    'const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";',
    "const deadline = Date.now() + 3000;",
    "let el = null;",
    "while (Date.now() < deadline) {",
    '  el = document.querySelector("input#postalCode-input, input[name=\\"postalCode\\"]");',
    '  if (shown(el) && !el.disabled && !el.readOnly && el.getAttribute("aria-disabled") !== "true") return { state: "open" };',
    "  await new Promise((r) => setTimeout(r, 250));",
    "}",
    'return { state: !el ? "absent" : shown(el) ? "switched off" : "hidden" };',
  ].join("\n"),
});
add("n_zip_open", "branch", zx, zy - 120, { op: "matches", left: "{{zipField.state}}", right: "^open$" });
add("n_zip_skip_log", "log", zx + 180, zy - 120, { level: "info", message: "Postal code: the field is {{zipField.state}} for this country of residence; skipping it" });
link("n_zip_check", "next", "n_zip_open");
link("n_zip_open", "true", ZIP);
link("n_zip_open", "false", "n_zip_skip_log");
link("n_zip_skip_log", "next", ZIP_NEXT);

// ---- 4. Address-country notice.
const warn = node("n_region_addr_warn").config;
if (!/use \{\{tmRegion\.name\}\} addresses/.test(warn.message)) throw new Error("n_region_addr_warn changed");
warn.level = "info";
warn.message = "The address country is '{{profile.addresses.0.country}}' and this run signs up on {{tmRegion.site}} ({{tmRegion.name}}); the sign-up form's country of residence is set to the address country.";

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
