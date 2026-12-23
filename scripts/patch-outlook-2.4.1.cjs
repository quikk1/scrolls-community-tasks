#!/usr/bin/env node
// outlook 2.4.1: read the risk/verify verdict, handle HumanCaptcha, read the
// Arkose blob from the challenge iframe/URL, retry the load block once, and
// fail a @hotmail.com request clearly when the dropdown does not offer it.
//
// Findings (2026-12-22, real Scrolls run + 62 harness runs):
// - The block is POST login.microsoftonline.com/.../api/v1.0/risk/verify
//   returning 403 {"error":{"code":"forbidden","message":"AADSTS7005116:
//   The request was blocked.","innerError":{"code":"riskBlock"}}}. The graph
//   only saw the rendered page and reported it as "Account creation blocked
//   after names step" (or timeout), indistinguishable from a load block.
// - HumanCaptcha (200 state riskChallengeRequired, challengeType
//   "HumanCaptcha", iframe.hsprotect.net) was classified timeout and failed;
//   it needs a press-and-hold in the HUMAN iframe and the iframe's
//   postMessage {"type":"succeeded"} - there is no Arkose token to submit.
// - The Arkose data[blob] is delivered in the challenge iframe URL
//   (iframe.arkoselabs.com/.../index.html?data=<blob>) and in risk/verify's
//   challengeMetadata.challengeUrl, not in a top-page gt2 POST. The old hook
//   also ran in the isolated world, so it never saw the page's fetch/XHR.
// - A 200 {"state":"continue"} verdict skips the challenge; the old graph
//   only accepted "captcha" or "landed".
// - A blocked load page went straight to n_gate_rotate -> n_gate_dead even
//   though the log said "retrying once".
// - hotmailDomain=on silently produced an @outlook.com account when
//   @hotmail.com was not offered.
//
// Usage: node scripts/patch-outlook-2.4.1.cjs   (guarded by version)
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const taskPath = path.join(root, "tasks", "outlook.arcana-task.json");
const manifestPath = path.join(root, "manifest.json");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");

const bundle = read(taskPath);
const manifest = read(manifestPath);
const graph = bundle.graph;
const entry = manifest.tasks.find((t) => t.id === "outlook");
if (!entry) throw new Error("manifest has no outlook entry");
if (graph.version !== "2.4.0" || entry.version !== "2.4.0") {
  throw new Error(`expected outlook 2.4.0, found graph ${graph.version} / manifest ${entry.version}`);
}
const VERSION = "2.4.1";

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
const outOf = (id, port) => {
  const out = graph.edges.filter((e) => e.from === id && e.fromPort === port);
  if (out.length !== 1) throw new Error(`expected one ${id}.${port} edge`);
  return out[0].to;
};
const replaceOnce = (text, from, to, label) => {
  if (!text.includes(from)) throw new Error(`${label}: snippet not found`);
  const out = text.replace(from, to);
  if (out === text) throw new Error(`${label}: replacement did nothing`);
  return out;
};

// ---- 1. Arm the main-world risk/verify + Arkose hook and the isolated message log.
// evaluate nodes run in the isolated world, so the page's fetch/XHR is hooked
// by a nonce-bearing <script> appended to the top document (the signup CSP
// allows the page's own nonce). Results are published on documentElement
// attributes, which the isolated world can read on later nodes.
const ARM_MAIN = [
  "(function(){",
  "  if (window.__scRiskHooked) return;",
  "  window.__scRiskHooked = true;",
  "  window.__arkoseBlob = window.__arkoseBlob || '';",
  "  var pick = function(body){",
  "    if (!body) return '';",
  "    try {",
  "      var s = typeof body === 'string' ? body : '';",
  "      var m = s.match(/data%5Bblob%5D=([^&]+)/) || s.match(/data\\[blob\\]=([^&]+)/);",
  "      return m ? decodeURIComponent(m[1]) : '';",
  "    } catch (e) { return ''; }",
  "  };",
  "  var setArkose = function(b){",
  "    if (!b) return;",
  "    window.__arkoseBlob = b;",
  "    try { document.documentElement.setAttribute('data-sc-arkose', b); } catch (e) {}",
  "  };",
  "  var record = function(status, text){",
  "    var out = { status: status, at: Date.now() };",
  "    try {",
  "      var j = JSON.parse(text);",
  "      if (j && typeof j === 'object') {",
  "        out.state = j.state || '';",
  "        var cd = j.challengeDetails || {};",
  "        var meta = (cd && cd.challengeMetadata) || j.challengeMetadata || {};",
  "        out.challengeType = String(j.challengeType || cd.challengeType || '');",
  "        out.challengeUrl = String(meta.challengeUrl || j.challengeUrl || '');",
  "        if (j.error) {",
  "          out.errorCode = String(j.error.code || '');",
  "          out.errorMessage = String(j.error.message || '');",
  "          out.innerError = String((j.error.innerError && j.error.innerError.code) || '');",
  "        }",
  "      }",
  "    } catch (e) { out.raw = String(text || '').slice(0, 300); }",
  "    try { document.documentElement.setAttribute('data-sc-risk', JSON.stringify(out)); } catch (e) {}",
  "  };",
  "  var isRisk = function(u){ return String(u).indexOf('/api/v1.0/risk/verify') !== -1; };",
  "  var isGt2 = function(u){ return String(u).indexOf('client-api.arkoselabs.com/fc/gt2/public_key/') !== -1; };",
  "  var of = window.fetch;",
  "  if (typeof of === 'function') {",
  "    window.fetch = function(input, init){",
  "      var url = typeof input === 'string' ? input : ((input && input.url) || '');",
  "      try { if (isGt2(url)) setArkose(pick(init && init.body)); } catch (e) {}",
  "      var p = of.apply(this, arguments);",
  "      try {",
  "        if (isRisk(url)) {",
  "          p.then(function(res){",
  "            try { res.clone().text().then(function(t){ record(res.status, t); }, function(){}); } catch (e) {}",
  "          }, function(){});",
  "        }",
  "      } catch (e) {}",
  "      return p;",
  "    };",
  "  }",
  "  var oo = XMLHttpRequest.prototype.open;",
  "  var os = XMLHttpRequest.prototype.send;",
  "  XMLHttpRequest.prototype.open = function(m, u){ this.__scUrl = u; return oo.apply(this, arguments); };",
  "  XMLHttpRequest.prototype.send = function(body){",
  "    var xhr = this;",
  "    try {",
  "      if (isGt2(xhr.__scUrl)) setArkose(pick(body));",
  "      if (isRisk(xhr.__scUrl)) {",
  "        xhr.addEventListener('load', function(){ try { record(xhr.status, xhr.responseText); } catch (e) {} });",
  "      }",
  "    } catch (e) {}",
  "    return os.apply(this, arguments);",
  "  };",
  "})();",
].join("\n");

const ARM_SCRIPT = [
  "// Hook the page's own fetch/XHR for risk/verify and Arkose gt2 in the main",
  "// world (evaluate runs isolated); publish the verdict on documentElement.",
  "var src = " + JSON.stringify(ARM_MAIN) + ";",
  "var ne = document.querySelector('script[nonce]');",
  "var nonce = ne ? (ne.nonce || ne.getAttribute('nonce') || '') : '';",
  "var s = document.createElement('script');",
  "if (nonce) s.setAttribute('nonce', nonce);",
  "s.textContent = src;",
  "(document.head || document.documentElement).appendChild(s);",
  "s.remove();",
  "// Isolated-world copy of the message stream (HumanCaptcha protocol).",
  "window.__scMsgs = window.__scMsgs || [];",
  "if (!window.__scMsgsHooked) {",
  "  window.__scMsgsHooked = true;",
  "  window.addEventListener('message', function(e){",
  "    try {",
  "      var d = e.data;",
  "      var o = (typeof d === 'string' && d.charAt(0) === '{') ? JSON.parse(d) : d;",
  "      if (!o || typeof o !== 'object') return;",
  "      var t = String(o.type || o.eventId || '');",
  "      if (!t || t === 'cookie') return;",
  "      window.__scMsgs.push({ type: t, origin: String(e.origin || ''), at: Date.now() });",
  "    } catch (err) {}",
  "  });",
  "}",
  "return 'armed';",
].join("\n");
node("n_arm_blob").config.script = ARM_SCRIPT;

// ---- 2. Classify the post-names state, with the risk verdict first.
const SMS_GATE_SCRIPT = [
  "// After names: read the risk/verify verdict first, then classify the DOM.",
  "// Returns one of: risk-block, continue, captcha-arkose, captcha-human,",
  "// landed, sms-gate, timeout.",
  "function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}",
  "function vis(el){if(!el)return false;var r=el.getBoundingClientRect();var s=getComputedStyle(el);return r.width>1&&r.height>1&&s.visibility!=='hidden'&&s.display!=='none';}",
  "function readRisk(){ try { var t = document.documentElement.getAttribute('data-sc-risk'); return t ? JSON.parse(t) : null; } catch (e) { return null; } }",
  "function classifyRisk(r){",
  "  if (!r) return '';",
  "  if (Number(r.status) === 403) return 'risk-block';",
  "  var ct = String(r.challengeType || '');",
  "  if (r.state === 'continue') return 'continue';",
  "  if (ct === 'HumanCaptcha' || ct === 'human') return 'captcha-human';",
  "  if (ct === 'Arkose' || ct === 'funcaptcha' || ct === 'FunCaptcha') return 'captcha-arkose';",
  "  if (ct === 'TimerChallenge') return 'captcha-other';",
  "  return '';",
  "}",
  "var deadline = Date.now() + 30000;",
  "while (Date.now() < deadline) {",
  "  var rv = classifyRisk(readRisk());",
  "  if (rv) return rv;",
  "  var body = (document.body && document.body.innerText || '');",
  "  var hum = document.querySelector(\"iframe[data-testid='humanCaptchaIframe'], iframe[src*='hsprotect.net'], iframe[title='Verification challenge']\");",
  "  if (hum && (vis(hum) || /Let's prove you're human|Press (and|&) hold/i.test((document.title||'') + ' ' + body))) return 'captcha-human';",
  "  if (/account creation has been blocked/i.test((document.title||'') + ' ' + body)) {",
  "    for (var i = 0; i < 10; i++) { await sleep(200); rv = classifyRisk(readRisk()); if (rv) return rv; }",
  "    var risk = readRisk();",
  "    var detail = risk ? ('risk status ' + risk.status + ' type ' + (risk.challengeType || '?') + ' state ' + (risk.state || '?')) : 'no risk/verify verdict observed';",
  "    throw new Error('Account creation blocked after names step (' + detail + ')');",
  "  }",
  "  if (/When you need to prove|verify your phone|enter.*phone number|text you a code/i.test(body)) return 'sms-gate';",
  "  if (location.href.indexOf('account.microsoft.com') !== -1 || location.href.indexOf('outlook.live.com/mail') !== -1) return 'landed';",
  "  if (vis(document.querySelector('#enforcementFrame'))) return 'captcha-arkose';",
  "  if (document.querySelector(\"iframe[src*='arkoselabs'], iframe[src*='funcaptcha']\")) return 'captcha-arkose';",
  "  await sleep(500);",
  "}",
  "return 'timeout';",
].join("\n");
node("n_sms_gate").config.script = SMS_GATE_SCRIPT;

// Re-wire the post-gate decision chain.
const gb = node("n_gate2_branch");
gb.config.right = "captcha-arkose";
const landedId = outOf("n_gate2_branch", "false");
if (landedId !== "n_gate2_landed_branch") throw new Error("n_gate2_branch.false changed: " + landedId);
unlink("n_gate2_branch", "false", "n_gate2_landed_branch");
// New: captcha-human branch -> human solve loop.
add("n_gate2_human_branch", "branch", 250, 1660, { op: "==", left: "{{gateState}}", right: "captcha-human" });
link("n_gate2_branch", "false", "n_gate2_human_branch");
link("n_gate2_human_branch", "false", "n_gate2_landed_branch");

// New: landed-branch false -> continue -> sms -> risk -> generic fail.
unlink("n_gate2_landed_branch", "false", "n_sms_gate_fail");
add("n_gate2_continue_branch", "branch", 430, 1660, { op: "==", left: "{{gateState}}", right: "continue" });
link("n_gate2_landed_branch", "false", "n_gate2_continue_branch");
add("n_gate2_sms_branch", "branch", 610, 1660, { op: "==", left: "{{gateState}}", right: "sms-gate" });
link("n_gate2_continue_branch", "false", "n_gate2_sms_branch");
add("n_gate2_risk_branch", "branch", 790, 1660, { op: "==", left: "{{gateState}}", right: "risk-block" });
link("n_gate2_sms_branch", "false", "n_gate2_risk_branch");
link("n_gate2_risk_branch", "false", "n_sms_gate_fail");

add("n_sms_gate_sms_fail", "fail", 610, 1800, {
  message: "SMS/phone verification gate appeared after the names step (state={{gateState}}) - Microsoft wants a phone number for this signup",
});
link("n_gate2_sms_branch", "true", "n_sms_gate_sms_fail");
add("n_risk_block_fail", "fail", 790, 1800, {
  message: "riskBlock: risk/verify returned 403 AADSTS7005116 (innerError riskBlock) - Microsoft blocked this signup after the names step. Wait for the cooldown (30+ min) before retrying; a Chrome-brand browser is more likely to be blocked than Edge.",
});
link("n_gate2_risk_branch", "true", "n_risk_block_fail");

const gateFail = node("n_sms_gate_fail");
gateFail.config.message = "Stopped before captcha: state={{gateState}} (SMS verification demanded, risk/verify timed out, or an unhandled challenge appeared)";

// A 200 continue verdict skips the challenge: go to the backup-email/landing step.
link("n_gate2_continue_branch", "true", "n_backup");

// ---- 3. HumanCaptcha press-and-hold loop.
// The widget lives in the cross-origin iframe.hsprotect.net frame; the click
// node's enter-frame selector holds #px-captcha, and success arrives as a
// postMessage {type:"succeeded"} (no token). Retry on failed/timeout up to 3
// attempts.
add("n_human_init", "setVar", 250, 1800, { name: "humanTries", value: "0", progress: false });
link("n_gate2_human_branch", "true", "n_human_init");
add("n_human_mark", "evaluate", 250, 1860, {
  into: "humanMarked",
  script: [
    "// Record the attempt window and make sure the isolated-world message listener exists.",
    "window.__scMsgs = window.__scMsgs || [];",
    "if (!window.__scMsgsHooked) {",
    "  window.__scMsgsHooked = true;",
    "  window.addEventListener('message', function(e){",
    "    try {",
    "      var d = e.data;",
    "      var o = (typeof d === 'string' && d.charAt(0) === '{') ? JSON.parse(d) : d;",
    "      if (!o || typeof o !== 'object') return;",
    "      var t = String(o.type || o.eventId || '');",
    "      if (!t || t === 'cookie') return;",
    "      window.__scMsgs.push({ type: t, origin: String(e.origin || ''), at: Date.now() });",
    "    } catch (err) {}",
    "  });",
    "}",
    "window.__scHumanStart = Date.now();",
    "return 'marked';",
  ].join("\n"),
});
link("n_human_init", "next", "n_human_mark");
add("n_human_click", "click", 250, 1920, {
  selector: 'iframe[data-testid="humanCaptchaIframe"] >> internal:control=enter-frame >> #px-captcha',
  instant: true,
  delayMs: 10000,
  timeoutMs: 25000,
});
link("n_human_mark", "next", "n_human_click");
add("n_human_wait", "evaluate", 250, 1980, {
  into: "humanState",
  script: [
    "// Wait for the HUMAN iframe's succeeded/failed postMessage after the hold.",
    "function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}",
    "var start = Number(window.__scHumanStart) || 0;",
    "var deadline = Date.now() + 15000;",
    "for (;;) {",
    "  var msgs = window.__scMsgs || [];",
    "  var ok = false, failedAt = 0;",
    "  for (var i = 0; i < msgs.length; i++) {",
    "    var m = msgs[i]; if (!m || Number(m.at || 0) < start) continue;",
    "    if (m.type === 'succeeded') ok = true;",
    "    if (m.type === 'failed') failedAt = Number(m.at || 0);",
    "  }",
    "  if (ok) return 'ok';",
    "  if (failedAt && Date.now() - failedAt > 1200) return 'failed';",
    "  var body = (document.body && document.body.innerText) || '';",
    "  var challengeShown = /Press (and|&) hold|Human Challenge/i.test(body) || !!document.querySelector(\"iframe[data-testid='humanCaptchaIframe'], iframe[src*='hsprotect.net']\");",
    "  if (!challengeShown && (location.href.indexOf('account.microsoft.com') !== -1 || location.href.indexOf('outlook.live.com/mail') !== -1 || document.querySelector(\"input[type='email']\"))) return 'ok';",
    "  if (Date.now() >= deadline) return failedAt ? 'failed' : 'timeout';",
    "  await sleep(300);",
    "}",
  ].join("\n"),
});
link("n_human_click", "next", "n_human_wait");
add("n_human_ok_branch", "branch", 250, 2040, { op: "==", left: "{{humanState}}", right: "ok" });
link("n_human_wait", "next", "n_human_ok_branch");
add("n_human_retry_branch", "branch", 430, 2120, { op: "<", left: "{{humanTries}}", right: "2" });
link("n_human_ok_branch", "false", "n_human_retry_branch");
add("n_human_inc", "math.incVar", 430, 2200, { name: "humanTries", current: "{{humanTries}}", by: 1 });
link("n_human_retry_branch", "true", "n_human_inc");
add("n_human_dwell", "dwell", 430, 2280, { ms: 3500 });
link("n_human_inc", "next", "n_human_dwell");
link("n_human_dwell", "next", "n_human_mark");
add("n_human_fail", "fail", 610, 2200, {
  message: "HumanCaptcha press-and-hold was not accepted after 3 attempts (last state={{humanState}}) - wait for the widget to re-render or retry the run",
});
link("n_human_retry_branch", "false", "n_human_fail");
link("n_human_ok_branch", "true", "n_backup");

// runGraph seeds graph.variables from `initial` (a `value` entry seeds null),
// so declare both counters with `initial`: a null gateway counter renders as ""
// in {{gateTries}} and relies on Number("") || 0.
if (!graph.variables.some((v) => v.name === "humanTries")) {
  graph.variables.push({ name: "humanTries", initial: "0" });
}
for (const v of graph.variables) {
  if (v.name === "gateTries" && v.value !== undefined && v.initial === undefined) {
    v.initial = v.value;
    delete v.value;
  }
}

// ---- 4. Read the Arkose blob from the iframe URL / challengeUrl fallback.
const GET_BLOB_SCRIPT = [
  "// Read the stashed Arkose data[blob]; fall back to the challenge iframe src",
  "// or risk/verify challengeUrl. The blob can contain literal + / =, so use a",
  "// raw regex + decodeURIComponent (not URLSearchParams, which turns + into a space).",
  "function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}",
  "function fromUrl(u){ try { var m = String(u || '').match(/[?&]data=([^&]*)/); return m ? decodeURIComponent(m[1]) : ''; } catch (e) { return ''; } }",
  "function readRisk(){ try { var t = document.documentElement.getAttribute('data-sc-risk'); return t ? JSON.parse(t) : null; } catch (e) { return null; } }",
  "var risk = readRisk();",
  "if (risk && (risk.challengeType === 'HumanCaptcha' || risk.challengeType === 'human')) return '';",
  "var deadline = Date.now() + 20000;",
  "while (Date.now() < deadline) {",
  "  var b = document.documentElement.getAttribute('data-sc-arkose') || '';",
  "  if (!b) {",
  "    var f = document.querySelector(\"iframe[src*='arkoselabs'][src*='data='], iframe[src*='funcaptcha'][src*='data=']\");",
  "    if (f) b = fromUrl(f.getAttribute('src') || f.src || '');",
  "  }",
  "  if (!b && risk && risk.challengeUrl) b = fromUrl(risk.challengeUrl);",
  "  if (b) return b;",
  "  await sleep(400);",
  "}",
  "return '';",
].join("\n");
node("n_get_blob").config.script = GET_BLOB_SCRIPT;

// ---- 5. Load gate: a blocked page now retries once (matching the log) before failing.
const gate = node("n_gate_form");
gate.config.script = replaceOnce(
  gate.config.script,
  '  if (t.indexOf("blocked") !== -1) throw new Error("Account creation blocked at load - exit IP is flagged");',
  '  if (t.indexOf("blocked") !== -1) {\n' +
    '    if (tries < 1) return { state: "blocked", tries: tries + 1, detail: "title=" + t.slice(0, 80) };\n' +
    '    throw new Error("Account creation blocked at load after one retry - exit IP is flagged");\n' +
    '  }',
  "n_gate_form blocked title"
);
gate.config.script = replaceOnce(
  gate.config.script,
  '  if (/unusual activity|temporarily blocked|try again later|verify your identity/i.test(body)) throw new Error("Microsoft served a block page - rotate the exit IP");',
  '  if (/unusual activity|temporarily blocked|try again later|verify your identity/i.test(body)) {\n' +
    '    if (tries < 1) return { state: "blocked", tries: tries + 1, detail: "block page" };\n' +
    '    throw new Error("Microsoft served a block page after one retry - rotate the exit IP");\n' +
    '  }',
  "n_gate_form block body"
);
node("n_gate_rotate").config.message = "create_account load failed again after the retry - failing so the engine rotates";

// ---- 6. Domain: fail clearly when @hotmail.com was requested but not offered.
const domain = node("n_domain");
domain.config.script = replaceOnce(
  domain.config.script,
  'if (!btn) return ("outlook.com");',
  'if (!btn) {\n' +
    '  if (want === "@hotmail.com") throw new Error("hotmail.com was requested but the domain dropdown is missing - retry the load or turn off hotmailDomain");\n' +
    '  return ("outlook.com");\n' +
    '}',
  "n_domain missing button"
);
domain.config.script = replaceOnce(
  domain.config.script,
  'if (!offered.length) { try { document.body.click(); } catch (e) {} return cur.indexOf("@") === 0 ? cur.slice(1) : "outlook.com"; }',
  'if (!offered.length) {\n' +
    '  try { document.body.click(); } catch (e) {}\n' +
    '  var fallback = cur.indexOf("@") === 0 ? cur.slice(1) : "outlook.com";\n' +
    '  if (want === "@hotmail.com" && fallback !== "hotmail.com") throw new Error("hotmail.com was requested but no domain options were offered - retry the load or turn off hotmailDomain");\n' +
    '  return fallback;\n' +
    '}',
  "n_domain no options"
);
domain.config.script = replaceOnce(
  domain.config.script,
  'if (pickEl) pickEl.click();\nreturn chosenTx.slice(1);',
  'if (pickEl) pickEl.click();\n' +
    'if (want === "@hotmail.com" && chosenTx !== "@hotmail.com") throw new Error("hotmail.com was requested but the dropdown only offered " + offered.join(", ") + " - retry the load or turn off hotmailDomain");\n' +
    'return chosenTx.slice(1);',
  "n_domain fallback"
);

// ---- 7. Version, descriptions, manifest.
const DESCRIPTION =
  "Creates Outlook/Hotmail accounts on the profile's own browser engine (proxy + fingerprint + human input). A generator, not an entry tool: it mints its own human-looking usernames (first+last+random digits) - no email list needed. Uses the current create-account surface (outlook.live.com/mail/?prompt=create_account, fluent=2): email + domain dropdown -> password -> country/birthdate (Fluent dropdowns) -> first/last name -> risk/verify -> challenge. Reads the risk/verify verdict explicitly (403 riskBlock is reported as such; state continue skips the challenge), handles both Arkose/FunCaptcha (reads the data[blob] in-page from the challenge iframe or challengeUrl and submits the solver token through challenge-complete) and HumanCaptcha (press-and-hold in the HUMAN iframe, waiting for its succeeded message with retries). Fails fast on taken emails, SMS gates, and flagged exit IPs. Optionally fills a backup email, saves to the Database, and opens the inbox once to warm the account. Needs a captcha key in Key Vault for Arkose; proxies recommended. Outlook gen.";

graph.version = VERSION;
graph.metadata.description = DESCRIPTION;
entry.version = VERSION;
entry.description = DESCRIPTION;
manifest.updatedAt = "2026-12-22";
bundle.exportedAt = new Date().toISOString();

// Structural guards before writing.
const ids = new Set(graph.nodes.map((n) => n.id));
for (const e of graph.edges) if (!ids.has(e.from) || !ids.has(e.to)) throw new Error(`dangling edge ${e.id}`);
const ports = new Set();
for (const e of graph.edges) {
  const key = `${e.from}.${e.fromPort}`;
  if (ports.has(key)) throw new Error(`two edges leave ${key}`);
  ports.add(key);
}
for (const n of graph.nodes.filter((n) => n.kind === "branch")) {
  for (const port of ["true", "false"]) {
    if (!graph.edges.some((e) => e.from === n.id && e.fromPort === port)) {
      throw new Error(`branch ${n.id} has no ${port} edge`);
    }
  }
}
write(taskPath, bundle);
write(manifestPath, manifest);
console.log(`outlook ${VERSION}: ${graph.nodes.length} nodes / ${graph.edges.length} edges`);
