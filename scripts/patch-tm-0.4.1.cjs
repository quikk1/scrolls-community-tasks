#!/usr/bin/env node
// tm 0.4.0 -> 0.4.1: keep the registration when the phone step fails.
//
// - Ticketmaster refuses some rented numbers outright ("The type of phone
//   number you've entered is not supported"). The run now notices the
//   refusal within seconds of submitting the number, cancels that rental
//   and tries a newly rented number, up to 3 numbers per account.
// - When the phone still cannot be verified (refused every time, no SMS,
//   a wrong code...), the account - email already verified, password set,
//   signed in - is saved to the Database as "unverified" with its session
//   and the reason, instead of being lost. The run is still reported as
//   failed, since the account is not fully verified.
// - After the phone, the passkey prompt is dismissed whichever screen comes
//   first; 0.4.0 waited 2 minutes for a "next" button Ticketmaster no longer
//   shows, failed, and never saved the account or its cookies.
//
// Usage: node scripts/patch-tm-0.4.1.cjs   (idempotence guarded by version)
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
if (graph.version !== "0.4.0" || entry.version !== "0.4.0") {
  throw new Error(`expected tm 0.4.0, found graph ${graph.version} / manifest ${entry.version}`);
}
const VERSION = "0.4.1";
const MAX_NUMBERS = 3;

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
// Remove the one edge from.port -> to (to checked so a moved edge is caught).
const unlink = (from, fromPort, to) => {
  const before = graph.edges.length;
  graph.edges = graph.edges.filter((e) => !(e.from === from && e.fromPort === fromPort && e.to === to));
  if (graph.edges.length !== before - 1) throw new Error(`expected exactly one ${from}.${fromPort} -> ${to} edge`);
};

const RENT = "n_t44xz7he";
const WRAP = "n_smswrap";
const SUBMIT_NUMBER = "n_clec4rid";
const DELIVERY_CHECK = "n_smsdeliv_check";
const SUBMIT_CODE = "n_as796xbk";
const FINISH = "n_smsfinish";
const EVIDENCE = "n_sms_evidence";
const FAIL = "n_smsfailcatch";
for (const id of [RENT, WRAP, SUBMIT_NUMBER, DELIVERY_CHECK, SUBMIT_CODE, FINISH, EVIDENCE, FAIL]) node(id);
const into = graph.edges.filter((e) => e.to === WRAP).map((e) => `${e.from}.${e.fromPort}`).sort();
if (JSON.stringify(into) !== JSON.stringify([`${SUBMIT_CODE}.next`, `${RENT}.next`])) throw new Error(`unexpected edges into ${WRAP}: ${into}`);

const { x, y } = node(RENT).position;

// ---- 1. Count the numbers tried; mark the attempt as not yet verified.
add("n_sms_numbers", "setVar", x - 360, y, { name: "phoneNumbersTried", value: 0 });
add("n_sms_count", "math.incVar", x, y - 110, { name: "phoneNumbersTried", current: "{{phoneNumbersTried}}", by: 1 });
add("n_sms_begin", "setVar", x + 180, y - 110, { name: "phoneVerified", value: "" });
// Every way into the rental now passes the counter: the phone-country steps
// that led to the rental lead to the initialisation first.
const toRent = graph.edges.filter((e) => e.to === RENT);
if (toRent.length < 1) throw new Error("nothing leads to the rental");
for (const e of toRent) e.to = "n_sms_numbers";
link("n_sms_numbers", "next", RENT);
unlink(RENT, "next", WRAP);
link(RENT, "next", "n_sms_count");
link("n_sms_count", "next", "n_sms_begin");
link("n_sms_begin", "next", WRAP);

// ---- 2. After submitting the number: refused, or on to the code screens.
// Language-independent: the refusal is the phone field marked invalid or an
// error shown in its dialog, while neither the code form nor the delivery
// choice has opened.
const OUTCOME = `const shown = (el) => !!el && el.getClientRects().length > 0;
const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
const deadline = Date.now() + 15000;
while (Date.now() < deadline) {
  if (shown(document.querySelector("input#otp-input-input")) || shown(document.querySelector('[data-bdd="asvd-verify-button"]'))) return { refused: false };
  const tel = Array.from(document.querySelectorAll('input[type="tel"]')).find(shown);
  if (tel) {
    const scope = tel.closest('[role="dialog"], form') || document.body;
    const texts = [];
    for (const id of (tel.getAttribute("aria-describedby") || "").split(/\\s+/)) {
      const el = id && document.getElementById(id);
      if (shown(el) && clean(el.textContent)) texts.push(clean(el.textContent));
    }
    for (const el of scope.querySelectorAll('[role="alert"], [aria-live="assertive"], [id*="error" i], [class*="error" i], [data-bdd*="error" i]')) {
      if (shown(el) && !el.contains(tel) && clean(el.textContent)) texts.push(clean(el.textContent));
    }
    if (tel.getAttribute("aria-invalid") === "true" || texts.length) {
      return { refused: true, text: Array.from(new Set(texts)).join(" | ").slice(0, 300) || "the phone field was marked invalid" };
    }
  }
  await new Promise((r) => setTimeout(r, 250));
}
return { refused: false };`;
const sx = node(SUBMIT_NUMBER).position.x, sy = node(SUBMIT_NUMBER).position.y;
add("n_sms_outcome", "evaluate", sx, sy + 110, { into: "phoneOutcome", script: OUTCOME, statusText: "Checking whether Ticketmaster accepted the phone number" });
add("n_sms_refused_branch", "branch", sx, sy + 220, { op: "truthy", left: "{{phoneOutcome.refused}}" });
add("n_sms_refused", "fail", sx + 180, sy + 220, { message: "Ticketmaster refused the phone number {{phoneRent.phone}}: {{phoneOutcome.text}}" });
unlink(SUBMIT_NUMBER, "next", DELIVERY_CHECK);
link(SUBMIT_NUMBER, "next", "n_sms_outcome");
link("n_sms_outcome", "next", "n_sms_refused_branch");
link("n_sms_refused_branch", "true", "n_sms_refused");
link("n_sms_refused_branch", "false", DELIVERY_CHECK);

// ---- 3. The attempt is verified only when the body reaches its end.
unlink(SUBMIT_CODE, "next", WRAP);
add("n_sms_ok", "setVar", node(SUBMIT_CODE).position.x, node(SUBMIT_CODE).position.y + 110, { name: "phoneVerified", value: "yes" });
link(SUBMIT_CODE, "next", "n_sms_ok");
link("n_sms_ok", "next", WRAP);

// ---- 4. After the attempt: finish, retry with a new number, or keep the account.
// The catch chain (cancel the rental, record the page's errors) no longer
// fails the run itself; the runtime then continues at the exit port.
unlink(EVIDENCE, "next", FAIL);
unlink(WRAP, "exit", FINISH);
const fx = node(FINISH).position.x, fy = node(FINISH).position.y;
add("n_sms_after", "branch", fx - 180, fy, { op: "truthy", left: "{{phoneVerified}}" });
add("n_sms_retry_kind", "branch", fx - 180, fy + 110, { op: "matches", left: "{{LAST_ERROR}}", right: "Ticketmaster refused the phone number" });
add("n_sms_retry_room", "branch", fx - 180, fy + 220, { op: "<", left: "{{phoneNumbersTried}}", right: MAX_NUMBERS });
add("n_sms_retry_log", "log", fx - 360, fy + 220, { level: "warn", message: "Phone number {{phoneNumbersTried}} of " + MAX_NUMBERS + " refused ({{phoneOutcome.text}}); renting another number" });
add("n_sms_keep", "accounts.save", fx, fy + 330, {
  email: "{{identity.email}}",
  password: "{{identity.password}}",
  status: "unverified",
  site: "{{tmRegion.site}}",
  session: true,
  notes: "Created on {{tmRegion.site}} ({{tmRegion.name}}); email verified, phone NOT verified after {{phoneNumbersTried}} number(s): {{LAST_ERROR}}",
  statusText: "Phone not verified; saving the account as unverified so it is not lost",
});
add("n_sms_keep_log", "log", fx, fy + 440, { level: "warn", message: "Account saved to the Database as unverified (email verified, phone not): {{identity.email}}" });
link(WRAP, "exit", "n_sms_after");
link("n_sms_after", "true", FINISH);
link("n_sms_after", "false", "n_sms_retry_kind");
link("n_sms_retry_kind", "true", "n_sms_retry_room");
link("n_sms_retry_kind", "false", "n_sms_keep");
link("n_sms_retry_room", "true", "n_sms_retry_log");
link("n_sms_retry_room", "false", "n_sms_keep");
link("n_sms_retry_log", "next", RENT);
link("n_sms_keep", "next", "n_sms_keep_log");
link("n_sms_keep_log", "next", FAIL);
// The failure message now reflects that the account was kept.
node(FAIL).config.message = "Phone verification failed ({{phoneRent.phone}}); the account was saved as unverified. Ticketmaster showed: {{smsPageError}}. Cause: {{LAST_ERROR}}";

// ---- 4b. After the phone: dismiss the passkey prompt whatever comes first.
// 0.4.0 first waited up to 2 minutes for a "next" button on a confirmation
// screen and only then looked for the passkey prompt. Ticketmaster now goes
// straight from the SMS code to "Add a Passkey", so that wait timed out and
// the run failed with the account unsaved (clicking "Not Right Now" by hand
// did not help: the run was still waiting for the "next" button). One loop
// now handles whichever screen shows: the passkey "not now" button (any
// button, link or role=button, by its visible text), the "next" button, or
// the site home page, which ends it.
const OLD_NEXT = "n_p39zycof", OLD_PK_TC = "n_pk_tc", OLD_PK = "n_n5bxd4po", HOME_TC = "n_home_tc";
for (const id of [OLD_NEXT, OLD_PK_TC, OLD_PK, HOME_TC]) node(id);
const notNow = /^button:text-matches\("\^\((.+)\)\$", "i"\):visible$/.exec(node(OLD_PK).config.selector);
if (!notNow) throw new Error(`${OLD_PK} selector changed`);
const NOT_NOW = [...notNow[1].split("|"), "Not right now", "No thanks", "No, thanks", "Skip for now", "Remind me later", "Do it later"];
const intoOld = graph.edges.filter((e) => e.to === OLD_NEXT).map((e) => `${e.from}.${e.fromPort}`);
if (JSON.stringify(intoOld) !== JSON.stringify([`${FINISH}.next`])) throw new Error(`unexpected edges into ${OLD_NEXT}: ${intoOld}`);
const POST_FIND = `const last = "{{postLast}}";
const NOT_NOW = /^(${NOT_NOW.map((s) => s.replace(/[.*+?^$()|[\]\\]/g, "\\$&")).join("|")})$/i;
const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim().replace(/[.!…]+$/, "");
const shown = (el) => {
  if (!el || el.disabled || el.getAttribute("aria-disabled") === "true") return false;
  const r = el.getBoundingClientRect(), s = getComputedStyle(el);
  return r.width > 4 && r.height > 4 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.1;
};
const point = (el) => {
  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width * (0.3 + Math.random() * 0.4)), y: Math.round(r.top + r.height * (0.3 + Math.random() * 0.4)) };
};
// A prompt is handled wherever it shows; the site home page without one ends it.
const find = () => {
  for (const el of document.querySelectorAll('button, [role="button"], a, input[type="button"], input[type="submit"]')) {
    const label = clean(el.innerText || el.value || el.getAttribute("aria-label"));
    if (NOT_NOW.test(label) && shown(el)) return { kind: "passkey", el, label };
  }
  const next = Array.from(document.querySelectorAll('[data-bdd="next-button"]')).find(shown);
  if (next) return { kind: "next", el: next, label: clean(next.innerText) || "next" };
  return /^www\\./i.test(location.hostname) ? { kind: "done" } : null;
};
// The screen just clicked is often still up while the page moves on: only
// click the same kind again once it has stayed for 8 seconds.
const deadline = Date.now() + 30000;
let since = 0;
while (Date.now() < deadline) {
  const hit = find();
  if (hit && hit.kind === "done") return hit;
  if (hit && (hit.kind !== last || (since && Date.now() - since > 8000))) return { kind: hit.kind, label: hit.label, ...point(hit.el) };
  since = hit ? since || Date.now() : 0;
  await new Promise((r) => setTimeout(r, 300));
}
return { kind: "none" };`;
const px = node(OLD_NEXT).position.x, py = node(OLD_NEXT).position.y;
graph.nodes = graph.nodes.filter((n) => ![OLD_NEXT, OLD_PK_TC, OLD_PK].includes(n.id));
for (const id of [OLD_NEXT, OLD_PK_TC, OLD_PK]) byId.delete(id);
graph.edges = graph.edges.filter((e) => ![OLD_NEXT, OLD_PK_TC, OLD_PK].includes(e.from) && ![OLD_NEXT, OLD_PK_TC, OLD_PK].includes(e.to));
const POST_ROUNDS = 8;
add("n_post_init", "setVar", px, py, { name: "postRounds", value: 0 });
add("n_post_last0", "setVar", px + 180, py, { name: "postLast", value: "" });
add("n_post_tc", "tryCatch", px + 360, py, { catchLog: "The page changed while looking for the passkey prompt; looking again", catchLevel: "info" });
add("n_post_reset", "setVar", px + 360, py + 110, { name: "postStep", value: "" });
add("n_post_find", "evaluate", px + 540, py + 110, { into: "postStep", script: POST_FIND, statusText: "Finishing sign-up: looking for the passkey prompt" });
add("n_post_end", "branch", px + 540, py, { op: "matches", left: "{{postStep.kind}}", right: "^(done|none)$" });
add("n_post_room", "branch", px + 720, py, { op: "<", left: "{{postRounds}}", right: POST_ROUNDS });
add("n_post_giveup", "log", px + 720, py - 110, { level: "warn", message: "Still on the sign-up pages after " + POST_ROUNDS + " steps; going on to the home page" });
add("n_post_count", "math.incVar", px + 900, py, { name: "postRounds", current: "{{postRounds}}", by: 1 });
add("n_post_kind", "branch", px + 1080, py, { op: "matches", left: "{{postStep.kind}}", right: "^(next|passkey)$" });
add("n_post_click", "mouse.click", px + 1260, py, { x: "{{postStep.x}}", y: "{{postStep.y}}", statusText: "Finishing sign-up: clicking \"{{postStep.label}}\"" });
add("n_post_mark", "setVar", px + 1440, py, { name: "postLast", value: "{{postStep.kind}}" });
add("n_post_log", "log", px + 1620, py, { level: "info", message: "Clicked \"{{postStep.label}}\" ({{postStep.kind}})" });
add("n_post_settle", "dwell", px + 1620, py + 110, { ms: 1500 });
add("n_post_wait", "dwell", px + 1080, py + 110, { ms: 1000 });
link(FINISH, "next", "n_post_init");
link("n_post_init", "next", "n_post_last0");
link("n_post_last0", "next", "n_post_tc");
link("n_post_tc", "loop", "n_post_reset");
link("n_post_reset", "next", "n_post_find");
link("n_post_find", "next", "n_post_tc");
link("n_post_tc", "exit", "n_post_end");
link("n_post_end", "true", HOME_TC);
link("n_post_end", "false", "n_post_room");
link("n_post_room", "false", "n_post_giveup");
link("n_post_giveup", "next", HOME_TC);
link("n_post_room", "true", "n_post_count");
link("n_post_count", "next", "n_post_kind");
link("n_post_kind", "true", "n_post_click");
link("n_post_kind", "false", "n_post_wait");
link("n_post_click", "next", "n_post_mark");
link("n_post_mark", "next", "n_post_log");
link("n_post_log", "next", "n_post_settle");
link("n_post_settle", "next", "n_post_tc");
link("n_post_wait", "next", "n_post_tc");

// ---- 5. Listing.
const about = graph.runSchema.inputs.find((i) => i.id === "about");
if (!about.hint.includes("unverified")) {
  about.hint += " If the phone cannot be verified (Ticketmaster refuses up to " + MAX_NUMBERS + " rented numbers, or no code arrives), the account is still saved to the Database as unverified, with its session.";
}
graph.version = VERSION;
entry.version = VERSION;
manifest.updatedAt = "2026-12-04";
bundle.exportedAt = new Date().toISOString();
graph.author.signature = "";

const ids = new Set(graph.nodes.map((n) => n.id));
for (const e of graph.edges) if (!ids.has(e.from) || !ids.has(e.to)) throw new Error(`dangling edge ${e.id}`);
write(taskPath, bundle);
write(manifestPath, manifest);
console.log(`tm ${VERSION}: ${graph.nodes.length} nodes, ${graph.edges.length} edges`);
