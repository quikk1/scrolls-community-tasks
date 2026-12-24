#!/usr/bin/env node
// tm 0.4.10: US postal codes keep their leading zero; the "session was
// interrupted" email-code error is waited out; a proxy certificate error
// is named as such.
//
// Reports (12-24, screenshots):
// 1. US sign-up form: Zip "8062", "Please enter a valid zip code", Next
//    disabled. 7,357 US addresses in the user's Database lost the leading
//    zero (NJ 08062 -> "8062"; MA, CT, ...). The run typed it as is and then
//    hung on Next (selector-timeout).
// 2. Verify Your Email: "Your session was interrupted, please wait 60
//    seconds and click 'Request a new code' below." No code is sent, so the
//    run waited 180 s for the email (email-code-timeout).
// 3. Chrome's "Your connection is not private" page (Privacy error) on
//    auth.ticketmaster.com: the proxy served a bad certificate. The checks
//    did not know that page.
//
// Now:
// 1. tmZip = the address postal code; a US address with 3-4 digits (or
//    3-4 digits + "-NNNN") is padded with zeros to 5. The form types tmZip.
//    If Ticketmaster still marks the postal code invalid before Next, the run
//    stops with that code and the address's country, instead of hanging.
// 2. Before waiting for the code, the run looks for that message (EN, DE,
//    FR, ES, NL, IT). If shown: waits 65 s, clicks "Request a new code"
//    (same languages) and checks again, up to 3 times; then waits for the
//    code as before. Still interrupted after 3 -> stops with the message.
// 3. Every block-page check also knows Chrome's certificate error page (EN,
//    DE, FR, ES and NET::ERR_CERT). Its stop says the proxy served a bad
//    certificate and to check or replace the proxy, not "paused".
//
// Usage: node scripts/patch-tm-0.4.10.cjs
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
if (graph.version !== "0.4.9" || entry.version !== "0.4.9") throw new Error(`expected tm 0.4.9, found ${graph.version}`);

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
// Every edge into `to` goes to `newTo` instead.
const intercept = (to, newTo) => {
  const ins = graph.edges.filter((e) => e.to === to);
  if (!ins.length) throw new Error(`no edges into ${to}`);
  for (const e of ins) e.to = newTo;
};
const P = (id) => node(id).position;

// ---- 1. Postal code.
{
  const fill = node("n_tgnrdtny");
  if (fill.config.value !== "{{addresses.0.postalCode}}") throw new Error("n_tgnrdtny value changed");
  const { x, y } = P("n_tgnrdtny");
  add("n_zip_raw", "setVar", x - 360, y - 90, { name: "tmZipRaw", value: "{{addresses.0.postalCode}}", progress: false });
  // profile.* (not addresses.*): a missing country must not stop the run.
  add("n_zip_cc", "setVar", x - 270, y - 90, { name: "tmZipCountry", value: "{{profile.addresses.0.country}}", progress: false });
  add("n_zip_fix", "nodejs.exec", x - 180, y - 90, {
    into: "tmZipFix",
    progress: false,
    code: [
      "const raw = String(vars.tmZipRaw == null ? \"\" : vars.tmZipRaw).trim();",
      "const cc = String(vars.tmZipCountry == null ? \"\" : vars.tmZipCountry).trim().toLowerCase().replace(/\\./g, \"\");",
      "if (!/^(us|usa|united states( of america)?)$/.test(cc)) return { zip: raw, padded: false };",
      "const m = raw.match(/^(\\d{3,4})(-\\d{4})?$/);",
      "const zip = m ? m[1].padStart(5, \"0\") + (m[2] || \"\") : raw;",
      "return { zip, padded: zip !== raw };",
    ].join("\n"),
  });
  add("n_zip_set", "setVar", x - 135, y - 90, { name: "tmZip", value: "{{tmZipFix.zip}}", progress: false });
  add("n_zip_padded", "branch", x - 90, y - 90, { op: "truthy", left: "{{tmZipFix.padded}}", progress: false });
  add("n_zip_pad_log", "log", x - 90, y - 180, { level: "info", message: "Postal code '{{tmZipRaw}}' had lost its leading zero; entering {{tmZip}}" });
  retarget("n_zip_open", "true", "n_tgnrdtny", "n_zip_raw");
  link("n_zip_raw", "next", "n_zip_cc");
  link("n_zip_cc", "next", "n_zip_fix");
  link("n_zip_fix", "next", "n_zip_set");
  link("n_zip_set", "next", "n_zip_padded");
  link("n_zip_padded", "false", "n_tgnrdtny");
  link("n_zip_padded", "true", "n_zip_pad_log");
  link("n_zip_pad_log", "next", "n_tgnrdtny");
  fill.config.value = "{{tmZip}}";

  // Before Next: is the postal code marked invalid?
  const s = P("n_cmp_signup_find");
  add("n_zipv_check", "evaluate", s.x - 180, s.y - 90, {
    into: "zipValid",
    progress: false,
    script: [
      "const el = document.querySelector(\"input#postalCode-input\");",
      "if (!el || el.disabled || el.getClientRects().length === 0) return { invalid: false };",
      "const BAD = /valid (zip|postal)|zip code is|postal code is|g\\u00fcltige postleitzahl|postleitzahl.*(ung\\u00fcltig|g\\u00fcltig)|code postal (valide|invalide)|c\\u00f3digo postal v\\u00e1lido|geldige postcode|cap valido/i;",
      "let box = el, text = \"\";",
      "for (let i = 0; i < 4 && box.parentElement; i++) { box = box.parentElement; text = box.innerText || \"\"; if (BAD.test(text)) break; }",
      "const msg = (text.split(\"\\n\").map((s) => s.trim()).find((s) => BAD.test(s)) || \"\").slice(0, 200);",
      "return { invalid: el.getAttribute(\"aria-invalid\") === \"true\" || !!msg, text: msg || \"marked invalid\", value: el.value };",
    ].join("\n"),
  });
  add("n_zipv_branch", "branch", s.x - 90, s.y - 90, { op: "truthy", left: "{{zipValid.invalid}}", progress: false });
  add("n_zipv_fail", "fail", s.x - 90, s.y - 180, {
    message: "Ticketmaster refused the postal code '{{zipValid.value}}' ({{zipValid.text}}); the profile's address is in '{{tmZipCountry}}'. Fix that address's postal code; stopping this run",
  });
  intercept("n_cmp_signup_find", "n_zipv_check");
  link("n_zipv_check", "next", "n_zipv_branch");
  link("n_zipv_branch", "true", "n_zipv_fail");
  link("n_zipv_branch", "false", "n_cmp_signup_find");
}

// ---- 2. "Your session was interrupted" on the email code.
{
  const { x, y } = P("n_hsne8h0q");
  const X = x - 900, Y = y + 200;
  const INTERRUPTED = "session (was|has been) interrupted|wait \\d+ seconds and click|sitzung wurde unterbrochen|session a \\u00e9t\\u00e9 interrompue|sesi\\u00f3n (fue|se ha) interrumpid|sessie (is|werd) onderbroken|sessione \\u00e8 stata interrotta";
  const RESEND = "request a new code|neuen code anfordern|demander un nouveau code|solicitar un (nuevo )?c\\u00f3digo|nieuwe code aanvragen|richiedi un nuovo codice";
  add("n_ei0", "setVar", X, Y, { name: "eiTries", value: 0, progress: false });
  add("n_ei_tc", "tryCatch", X + 180, Y, { catchLog: "The verification page was changing; checking it again", catchLevel: "info", progress: false });
  add("n_ei_check", "evaluate", X + 180, Y - 90, {
    into: "eiState",
    progress: false,
    script: [
      `const RE = new RegExp(${JSON.stringify(INTERRUPTED)}, "i");`,
      "const deadline = Date.now() + 3000;",
      "while (Date.now() < deadline) {",
      "  const lines = (document.body ? document.body.innerText : \"\").split(\"\\n\").map((s) => s.trim()).filter(Boolean);",
      "  const hit = lines.find((s) => RE.test(s));",
      "  if (hit) return { interrupted: true, text: hit.slice(0, 200) };",
      "  await new Promise((r) => setTimeout(r, 300));",
      "}",
      "return { interrupted: false };",
    ].join("\n"),
  });
  add("n_ei_reset", "setVar", X + 180, Y + 90, { name: "eiState", value: { interrupted: false }, progress: false });
  add("n_ei_branch", "branch", X + 360, Y, { op: "truthy", left: "{{eiState.interrupted}}", progress: false });
  add("n_ei_left", "branch", X + 540, Y - 90, { op: "<", left: "{{eiTries}}", right: 3, progress: false });
  add("n_ei_fail", "fail", X + 720, Y - 180, {
    message: "Ticketmaster kept interrupting the email code step for {{tmEmail}} (\"{{eiState.text}}\") after 3 new codes; stopping this run",
  });
  add("n_ei_inc", "math.incVar", X + 720, Y - 90, { name: "eiTries", current: "{{eiTries}}", by: 1, progress: false });
  add("n_ei_log", "log", X + 900, Y - 90, { level: "warn", message: "Ticketmaster: \"{{eiState.text}}\"; waiting 65 s, then requesting a new code" });
  add("n_ei_wait", "dwell", X + 1080, Y - 90, { ms: 65000, statusText: "Waiting 65 s before requesting a new email code" });
  add("n_ei_find", "evaluate", X + 1260, Y - 90, {
    into: "eiLink",
    progress: false,
    script: [
      `const RE = new RegExp(${JSON.stringify(RESEND)}, "i");`,
      "const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 2 && r.height > 2 && s.visibility !== \"hidden\" && s.display !== \"none\"; };",
      "const els = Array.from(document.querySelectorAll(\"a, button, [role=button], span\")).filter((el) => RE.test((el.innerText || \"\").trim()) && shown(el));",
      "els.sort((a, b) => (a.innerText || \"\").length - (b.innerText || \"\").length);",
      "const el = els[0];",
      "if (!el) return { found: false };",
      "el.scrollIntoView({ block: \"center\" });",
      "const r = el.getBoundingClientRect();",
      "return { found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: (el.innerText || \"\").trim().slice(0, 60) };",
    ].join("\n"),
  });
  add("n_ei_found", "branch", X + 1440, Y - 90, { op: "truthy", left: "{{eiLink.found}}", progress: false });
  add("n_ei_click", "mouse.click", X + 1620, Y - 90, { x: "{{eiLink.x}}", y: "{{eiLink.y}}", statusText: "Requesting a new email code" });
  add("n_ei_settle", "dwell", X + 1800, Y - 90, { ms: 2500, progress: false });
  add("n_ei_nolink", "log", X + 1620, Y, { level: "warn", message: "No 'Request a new code' link found; waiting for the email code anyway" });
  retarget("n_ve_tc", "exit", "n_hsne8h0q", "n_ei0");
  link("n_ei0", "next", "n_ei_tc");
  link("n_ei_tc", "loop", "n_ei_check");
  link("n_ei_check", "next", "n_ei_tc");
  link("n_ei_tc", "catch", "n_ei_reset");
  link("n_ei_tc", "exit", "n_ei_branch");
  link("n_ei_branch", "false", "n_hsne8h0q");
  link("n_ei_branch", "true", "n_ei_left");
  link("n_ei_left", "false", "n_ei_fail");
  link("n_ei_left", "true", "n_ei_inc");
  link("n_ei_inc", "next", "n_ei_log");
  link("n_ei_log", "next", "n_ei_wait");
  link("n_ei_wait", "next", "n_ei_find");
  link("n_ei_find", "next", "n_ei_found");
  link("n_ei_found", "true", "n_ei_click");
  link("n_ei_click", "next", "n_ei_settle");
  link("n_ei_settle", "next", "n_ei_tc");
  link("n_ei_found", "false", "n_ei_nolink");
  link("n_ei_nolink", "next", "n_hsne8h0q");
}

// ---- 3. Chrome's certificate error page.
{
  const OLD = "const BLOCK = /browsing activity has been paused|Access Denied|Reference #\\s*\\d/i;";
  const CERT = "Your connection is not private|Privacy error|NET::ERR_CERT|Ihre Verbindung ist nicht privat|Datenschutzfehler|Votre connexion n'est pas priv\\u00e9e|La conexi\\u00f3n no es privada";
  const NEW = `const BLOCK = /browsing activity has been paused|Access Denied|Reference #\\s*\\d|${CERT}/i;`;
  const checks = ["n_anti_check", "n_anti2_check", "n_anti3_check", "n_bap_email_screen", "n_bap_signup_screen", "n_bap_code_screen", "n_rs_screen"];
  for (const id of checks) {
    const n = node(id);
    if (!n.config.script.includes(OLD)) throw new Error(`${id}: block pattern changed`);
    n.config.script = n.config.script.split(OLD).join(NEW);
  }
  const CERT_RE = "connection is not private|Privacy error|ERR_CERT|nicht privat|Datenschutzfehler|n'est pas priv|no es privada";
  const certStop = (id, x, y, evidence, step) => add(id, "fail", x, y, {
    message: `The proxy served a bad security certificate for Ticketmaster (Chrome showed "Your connection is not private"${step}); this proxy line cannot be used. Check or replace the proxy; stopping this run. Page: ${evidence}`,
  });
  {
    const { x, y } = P("n_anti_fail");
    add("n_cert_anti", "branch", x - 180, y + 90, { op: "matches", left: "{{blockMessage}}", right: CERT_RE, progress: false });
    certStop("n_cert_anti_fail", x, y + 180, "{{blockMessage}}", "");
    intercept("n_anti_fail", "n_cert_anti");
    link("n_cert_anti", "true", "n_cert_anti_fail");
    link("n_cert_anti", "false", "n_anti_fail");
  }
  {
    const { x, y } = P("n_bap_fail");
    add("n_cert_bap", "branch", x - 180, y + 90, { op: "matches", left: "{{tmScreen.text}}", right: CERT_RE, progress: false });
    certStop("n_cert_bap_fail", x, y + 180, "{{tmScreen.text}}", " {{tmScreen.step}}");
    intercept("n_bap_fail", "n_cert_bap");
    link("n_cert_bap", "true", "n_cert_bap_fail");
    link("n_cert_bap", "false", "n_bap_fail");
  }
}

// ---- 4. Version.
graph.version = "0.4.10";
entry.version = "0.4.10";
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
console.log(`tm 0.4.10: ${graph.nodes.length} nodes, ${graph.edges.length} edges`);
