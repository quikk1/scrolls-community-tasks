#!/usr/bin/env node
// tm 0.4.7: notice the pause page when its text is not in the page body.
//
// Report (DE, Scrolls Browser, 12-18): the window showed "Your Browsing
// Activity Has Been Paused" at auth.ticketmaster.com while the run logged
// "Waiting for the sign-in form (or a Ticketmaster block page)" for 60 s and
// then tried to type the email. The same text after the email address WAS
// noticed. The pause page served on first load keeps its text out of the
// page body (a frame or a closed shadow root; the Scrolls Browser gives
// modules no frames), so a body-text check never sees it. The tab title does
// carry it.
//
// - Every pause-page check (sign-in wait, after email / sign-up / email code,
//   unverified sign-in, the home page check, the "Sign In link missing"
//   check) now reads the tab title, the body, same-origin frames and open
//   shadow roots.
// - The home page and Sign In checks become short page scripts (they were
//   locator checks, which see neither the title nor frames). The evidence in
//   the stop message comes from that check.
// - A wait that runs out logs the page title and address it ended on, so a
//   miss can be told apart from a slow page.
// - The 4-second wait loops no longer log "Running step: math.incVar" on each
//   pass, so the repeated "Waiting for ..." lines collapse again.
//
// Usage: node scripts/patch-tm-0.4.7.cjs   (guarded by version)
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
if (graph.version !== "0.4.6" || entry.version !== "0.4.6") {
  throw new Error(`expected tm 0.4.6, found graph ${graph.version} / manifest ${entry.version}`);
}
const VERSION = "0.4.7";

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

const BLOCK_LINE = "const BLOCK = /browsing activity has been paused|Access Denied|Reference #\\s*\\d/i;";
// Body + same-origin frames + title (last, so the evidence quotes the body first); open shadow roots only when nothing matched
// yet (bounded, it walks the element list).
const PAGE_TEXT = [
  "const pageText = () => {",
  '  const parts = [document.body ? document.body.innerText : ""];',
  '  for (const f of document.querySelectorAll("iframe, frame")) {',
  '    try { const d = f.contentDocument; if (d) parts.push(d.body ? d.body.innerText : "", d.title || ""); } catch (e) {}',
  "  }",
  '  parts.push(document.title || "");',
  '  if (!BLOCK.test(parts.join("\\n"))) {',
  '    const all = document.querySelectorAll("*");',
  '    for (let i = 0; i < all.length && i < 4000; i++) { const r = all[i].shadowRoot; if (r) parts.push(r.textContent || ""); }',
  "  }",
  '  return parts.join("\\n");',
  "};",
].join("\n");

// ---- 1. Screen checks read the title, frames and shadow roots.
const SCREENS = ["n_anti2_check", "n_bap_email_screen", "n_bap_signup_screen", "n_bap_code_screen", "n_rs_screen"];
const BODY_LINE = '  const text = document.body ? document.body.innerText : "";';
const NONE_LINE = 'return { kind: "none", step };';
for (const id of SCREENS) {
  const c = node(id).config;
  let s = c.script;
  if (!s.startsWith(BLOCK_LINE + "\n")) throw new Error(`${id}: BLOCK line changed`);
  if (!s.includes(BODY_LINE)) throw new Error(`${id}: body text line changed`);
  if (!s.trimEnd().endsWith(NONE_LINE)) throw new Error(`${id}: none line changed`);
  s = s.replace(BLOCK_LINE + "\n", `${BLOCK_LINE}\n${PAGE_TEXT}\n`);
  s = s.replace(BODY_LINE, "  const text = pageText();");
  s = s.trimEnd().slice(0, -NONE_LINE.length) +
    'return { kind: "none", step, title: String(document.title || "").slice(0, 120), url: String(location.href).slice(0, 160) };';
  c.script = s;
}

// ---- 2. Home page and "Sign In link missing" checks as page scripts.
const quickCheck = (ms) => [
  BLOCK_LINE,
  PAGE_TEXT,
  `const deadline = Date.now() + ${ms};`,
  "for (;;) {",
  "  const text = pageText();",
  "  if (BLOCK.test(text)) {",
  '    const lines = text.split("\\n").map((s) => s.trim()).filter(Boolean);',
  "    const at = Math.max(0, lines.findIndex((s) => BLOCK.test(s)));",
  '    return lines.slice(at, at + 3).join(" | ").slice(0, 300) || "blocked";',
  "  }",
  '  if (Date.now() >= deadline) return "";',
  "  await new Promise((r) => setTimeout(r, 300));",
  "}",
].join("\n");
const toScript = (id, ms, intoVar) => {
  const n = node(id);
  if (n.kind !== "elementExists") throw new Error(`${id}: expected elementExists`);
  n.kind = "evaluate";
  n.config = { into: intoVar, script: quickCheck(ms), statusText: n.config.statusText };
};
toScript("n_anti_check", 3500, "pausedBot");
toScript("n_anti3_check", 3000, "blockMessage");
node("n_anti3_branch").config.left = "{{blockMessage}}";
// The home page check follows a goto; a redirect during it must not fail the run.
{
  const a = node("n_anti_check");
  const after = outOf("n_anti_check", "next");
  for (const e of into("n_anti_check")) e.to = "n_anti_tc";
  unlink("n_anti_check", "next", after);
  add("n_anti_tc", "tryCatch", a.position.x, a.position.y + 110, { catchLog: "The page changed while checking for a block page; carrying on", catchLevel: "info" });
  add("n_anti_reset", "setVar", a.position.x + 180, a.position.y + 200, { name: "pausedBot", value: "", progress: false });
  link("n_anti_tc", "loop", "n_anti_check");
  link("n_anti_check", "next", "n_anti_tc");
  link("n_anti_tc", "catch", "n_anti_reset");
  link("n_anti_tc", "exit", after);
}
// Evidence: from the check itself (a locator cannot read a frame or the title).
const toEvidence = (id, value) => {
  const n = node(id);
  if (n.kind !== "extractAll") throw new Error(`${id}: expected extractAll`);
  n.kind = "setVar";
  n.config = { name: "blockMessage", value, progress: false };
};
toEvidence("n_anti_evidence", "{{pausedBot}}");
toEvidence("n_anti2_evidence", "{{tmScreen.text}}");

// ---- 3. Wait loops: quiet helpers, and a note when a wait runs out.
const LOOPS = ["n_anti2_check", "n_bap_email_screen", "n_bap_signup_screen", "n_bap_code_screen", "n_smsblk_find", "n_rs_screen"];
const SCREEN_LOOPS = new Set(SCREENS);
for (const id of LOOPS) {
  for (const s of ["_w0", "_wreset", "_winc", "_wnone", "_wleft", "_wdwell"]) node(id + s).config.progress = false;
  if (!SCREEN_LOOPS.has(id)) continue;
  const left = node(`${id}_wleft`);
  const after = outOf(`${id}_wleft`, "false");
  const v = node(id).config.into;
  const secs = Math.round(Number(left.config.right) * 4);
  const reset = node(`${id}_wreset`).config;
  reset.value = { ...reset.value, title: "(the page was changing)", url: "" };
  unlink(`${id}_wleft`, "false", after);
  add(`${id}_wgone`, "log", left.position.x + 180, left.position.y, {
    level: "info",
    message: `Nothing expected showed within ${secs}s ({{${id}_polls}} checks); the page is '{{${v}.title}}' ({{${v}.url}})`,
  });
  link(`${id}_wleft`, "false", `${id}_wgone`);
  link(`${id}_wgone`, "next", after);
}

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
console.log(`tm ${VERSION}: ${graph.nodes.length} nodes / ${graph.edges.length} edges`);
