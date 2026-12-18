#!/usr/bin/env node
// tm 0.4.1 -> 0.4.2: tell Ticketmaster's automation block apart from a
// refused number.
//
// When Ticketmaster's SMS-send check flags the session ("Automated tools were
// detected on your browser that are blocking your verification code ...",
// German "Es wurden automatisierte Tools ... erkannt", reference
// asvd-w-...-sendSmsOtp), 0.4.1 took it for a refused number: it cancelled the
// number, rented another and then waited 2 minutes for a phone field that
// Ticketmaster had taken away until the page is refreshed.
//
// - The block is recognised in any site language (the error text contains
//   "automa": automated, automatisierte, automatisés, automatizzati,
//   geautomatiseerde, automatiserade, automaattisia, zautomatyzowane...).
// - On the block the number is cancelled, the page is refreshed once, the
//   phone country is chosen again and one new number is tried. A second
//   block keeps the account as unverified without renting more numbers.
// - Before another number is rented after a refusal, the phone field must
//   still be there and enabled; otherwise the account is kept as unverified.
// - Typing and submitting the number wait 30 s instead of 2 minutes.
// - The number counter now starts once per account, so the refresh does not
//   restart "number 1 of 3".
//
// Usage: node scripts/patch-tm-0.4.2.cjs   (guarded by version)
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
if (graph.version !== "0.4.1" || entry.version !== "0.4.1") {
  throw new Error(`expected tm 0.4.1, found graph ${graph.version} / manifest ${entry.version}`);
}
const VERSION = "0.4.2";
const MAX_REFRESHES = 1;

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

const START_PHONE = "n_1m6xjm70"; // click "verify phone"
const MENU_CHECK = "n_phone_menu_check";
const NUMBERS = "n_sms_numbers";
const RENT = "n_t44xz7he";
const FILL = "n_skh785gq";
const SUBMIT_NUMBER = "n_clec4rid";
const OUTCOME_ID = "n_sms_outcome";
const REFUSED_BRANCH = "n_sms_refused_branch";
const REFUSED = "n_sms_refused";
const AFTER = "n_sms_after";
const RETRY_KIND = "n_sms_retry_kind";
const RETRY_LOG = "n_sms_retry_log";
const KEEP = "n_sms_keep";
for (const id of [START_PHONE, MENU_CHECK, NUMBERS, RENT, FILL, SUBMIT_NUMBER, OUTCOME_ID, REFUSED_BRANCH, REFUSED, AFTER, RETRY_KIND, RETRY_LOG, KEEP]) node(id);
const intoMenu = graph.edges.filter((e) => e.to === MENU_CHECK).map((e) => `${e.from}.${e.fromPort}`);
if (JSON.stringify(intoMenu) !== JSON.stringify([`${START_PHONE}.next`])) throw new Error(`unexpected edges into ${MENU_CHECK}: ${intoMenu}`);
if (node(NUMBERS).config.name !== "phoneNumbersTried") throw new Error(`${NUMBERS} changed`);

// ---- 1. Count numbers and refreshes once per account, before the country menu.
const mx = node(MENU_CHECK).position.x, my = node(MENU_CHECK).position.y;
add("n_sms_init", "setVar", mx - 180, my - 110, { name: "phoneNumbersTried", value: 0 });
add("n_sms_init_refresh", "setVar", mx, my - 110, { name: "phoneRefreshes", value: 0 });
unlink(START_PHONE, "next", MENU_CHECK);
link(START_PHONE, "next", "n_sms_init");
link("n_sms_init", "next", "n_sms_init_refresh");
link("n_sms_init_refresh", "next", MENU_CHECK);
// n_sms_numbers stays as the join point before the rental, without resetting.
node(NUMBERS).config = { name: "phoneStage", value: "rent" };

// ---- 2. Shorter waits on the phone field and its submit button.
node(FILL).config.timeoutMs = 30000;
node(SUBMIT_NUMBER).config.timeoutMs = 30000;

// ---- 3. Recognise the automation block after submitting the number.
const OUTCOME = `const shown = (el) => !!el && el.getClientRects().length > 0;
const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
// Ticketmaster's SMS-send automation block, in any site language.
const AUTOMATED = /automa/i;
const ERRORS = '[role="alert"], [aria-live="assertive"], [id*="error" i], [class*="error" i], [data-bdd*="error" i]';
const unique = (texts) => Array.from(new Set(texts)).join(" | ").slice(0, 300);
const deadline = Date.now() + 15000;
while (Date.now() < deadline) {
  if (shown(document.querySelector("input#otp-input-input")) || shown(document.querySelector('[data-bdd="asvd-verify-button"]'))) return { refused: false };
  // The block can take the phone field away, so it is looked for page-wide.
  const flagged = Array.from(document.querySelectorAll(ERRORS)).filter(shown).map((el) => clean(el.textContent)).filter((t) => AUTOMATED.test(t));
  if (flagged.length) return { refused: true, blocked: true, text: unique(flagged) };
  const tel = Array.from(document.querySelectorAll('input[type="tel"]')).find(shown);
  if (tel) {
    const scope = tel.closest('[role="dialog"], form') || document.body;
    const texts = [];
    for (const id of (tel.getAttribute("aria-describedby") || "").split(/\\s+/)) {
      const el = id && document.getElementById(id);
      if (shown(el) && clean(el.textContent)) texts.push(clean(el.textContent));
    }
    for (const el of scope.querySelectorAll(ERRORS)) {
      if (shown(el) && !el.contains(tel) && clean(el.textContent)) texts.push(clean(el.textContent));
    }
    if (tel.getAttribute("aria-invalid") === "true" || texts.length) {
      return { refused: true, blocked: texts.some((t) => AUTOMATED.test(t)), text: unique(texts) || "the phone field was marked invalid" };
    }
  }
  await new Promise((r) => setTimeout(r, 250));
}
return { refused: false };`;
if (!node(OUTCOME_ID).config.script.includes("refused: true")) throw new Error(`${OUTCOME_ID} script changed`);
node(OUTCOME_ID).config.script = OUTCOME;

const rx = node(REFUSED).position.x, ry = node(REFUSED).position.y;
add("n_sms_blocked_branch", "branch", rx, ry + 110, { op: "truthy", left: "{{phoneOutcome.blocked}}" });
add("n_sms_blocked", "fail", rx + 180, ry + 110, {
  message: "Ticketmaster flagged the browser as automated when sending the SMS code (not a problem with {{phoneRent.phone}}): {{phoneOutcome.text}}",
});
unlink(REFUSED_BRANCH, "true", REFUSED);
link(REFUSED_BRANCH, "true", "n_sms_blocked_branch");
link("n_sms_blocked_branch", "true", "n_sms_blocked");
link("n_sms_blocked_branch", "false", REFUSED);

// ---- 4. After the attempt: on the block, refresh once and try again.
const ax = node(AFTER).position.x, ay = node(AFTER).position.y;
const bx = ax - 900, by = ay + 560;
add("n_smsblk_kind", "branch", bx, by, { op: "matches", left: "{{LAST_ERROR}}", right: "flagged the browser as automated" });
add("n_smsblk_room", "branch", bx + 180, by, { op: "<", left: "{{phoneRefreshes}}", right: MAX_REFRESHES });
add("n_smsblk_giveup", "log", bx + 180, by + 110, {
  level: "warn",
  message: "Ticketmaster still flags this browser as automated after refreshing the page; not renting more numbers for this account",
});
add("n_smsblk_log", "log", bx + 360, by, {
  level: "warn",
  message: "Ticketmaster flagged the browser as automated when sending the SMS code ({{phoneOutcome.text}}). The number was not the problem; refreshing the page once and trying again",
});
add("n_smsblk_count", "math.incVar", bx + 540, by, { name: "phoneRefreshes", current: "{{phoneRefreshes}}", by: 1 });
add("n_smsblk_reset", "setVar", bx + 720, by, { name: "smsFormBack", value: false });
add("n_smsblk_tc", "tryCatch", bx + 900, by, { catchLog: "The phone form did not come back after refreshing the page", catchLevel: "warn" });
add("n_smsblk_url", "evaluate", bx + 900, by + 110, { into: "smsPageUrl", script: "return { href: location.href };" });
add("n_smsblk_reload", "goto", bx + 1080, by + 110, { url: "{{smsPageUrl.href}}", waitUntil: "domcontentloaded", timeoutMs: 60000, statusText: "Refreshing the page after Ticketmaster's automation warning" });
add("n_smsblk_find", "evaluate", bx + 1260, by + 110, {
  into: "smsAfterRefresh",
  statusText: "Waiting for the phone form after the refresh",
  script: `const shown = (el) => !!el && el.getClientRects().length > 0;
const deadline = Date.now() + 30000;
while (Date.now() < deadline) {
  if (Array.from(document.querySelectorAll('input[type="tel"]')).some(shown)) return { kind: "form" };
  if (shown(document.querySelector('[data-bdd="verify-phone-button"]'))) return { kind: "button" };
  await new Promise((r) => setTimeout(r, 300));
}
return { kind: "none" };`,
});
add("n_smsblk_kind2", "branch", bx + 1440, by + 110, { op: "matches", left: "{{smsAfterRefresh.kind}}", right: "^button$" });
add("n_smsblk_open", "click", bx + 1620, by + 220, { delayMs: 0, force: false, timeoutMs: 15000, selector: '[data-bdd="verify-phone-button"]', statusText: "Opening the phone step again" });
add("n_smsblk_tel", "elementExists", bx + 1620, by + 110, { selector: 'input[type="tel"]:visible', timeoutMs: 20000, into: "smsFormBack", statusText: "Checking the phone form is back" });
add("n_smsblk_back", "branch", bx + 1080, by, { op: "truthy", left: "{{smsFormBack}}" });
add("n_smsblk_gone", "log", bx + 1080, by - 110, { level: "warn", message: "The phone form did not come back after refreshing the page; keeping the account as unverified" });

unlink(AFTER, "false", RETRY_KIND);
link(AFTER, "false", "n_smsblk_kind");
link("n_smsblk_kind", "false", RETRY_KIND);
link("n_smsblk_kind", "true", "n_smsblk_room");
link("n_smsblk_room", "false", "n_smsblk_giveup");
link("n_smsblk_giveup", "next", KEEP);
link("n_smsblk_room", "true", "n_smsblk_log");
link("n_smsblk_log", "next", "n_smsblk_count");
link("n_smsblk_count", "next", "n_smsblk_reset");
link("n_smsblk_reset", "next", "n_smsblk_tc");
link("n_smsblk_tc", "loop", "n_smsblk_url");
link("n_smsblk_url", "next", "n_smsblk_reload");
link("n_smsblk_reload", "next", "n_smsblk_find");
link("n_smsblk_find", "next", "n_smsblk_kind2");
link("n_smsblk_kind2", "true", "n_smsblk_open");
link("n_smsblk_kind2", "false", "n_smsblk_tel");
link("n_smsblk_open", "next", "n_smsblk_tel");
link("n_smsblk_tel", "next", "n_smsblk_tc");
link("n_smsblk_tc", "exit", "n_smsblk_back");
// The phone country is chosen again, then a new number is rented.
link("n_smsblk_back", "true", MENU_CHECK);
link("n_smsblk_back", "false", "n_smsblk_gone");
link("n_smsblk_gone", "next", KEEP);

// ---- 5. A refused number is replaced only while the phone field is usable.
const lx = node(RETRY_LOG).position.x, ly = node(RETRY_LOG).position.y;
add("n_sms_form_check", "elementExists", lx - 180, ly + 110, { selector: 'input[type="tel"]:visible:enabled', timeoutMs: 5000, into: "smsFormReady", statusText: "Checking the phone field is still there" });
add("n_sms_form_branch", "branch", lx - 180, ly + 220, { op: "truthy", left: "{{smsFormReady}}" });
add("n_sms_form_gone", "log", lx - 360, ly + 220, { level: "warn", message: "Ticketmaster no longer shows the phone field; not renting another number" });
unlink(RETRY_LOG, "next", RENT);
link(RETRY_LOG, "next", "n_sms_form_check");
link("n_sms_form_check", "next", "n_sms_form_branch");
link("n_sms_form_branch", "true", RENT);
link("n_sms_form_branch", "false", "n_sms_form_gone");
link("n_sms_form_gone", "next", KEEP);

// ---- 6. Listing.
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
