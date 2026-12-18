#!/usr/bin/env node
// tm 0.4.3 -> 0.4.4: cookie banner and phone number format.
//
// - Ticketmaster's cookie banner (Ketch, "Ihre Datenschutzentscheidungen")
//   sits over the bottom of the sign-in panel. In smaller windows it covers
//   the code dialog's submit button, and the click waited 2 minutes for it.
//   Before each step that types or clicks in the panel, the run now closes
//   the banner with its first button (accept all), found by the banner's
//   Ketch markers, never by its wording.
// - When the phone menu shows the number's own country with its dial code
//   (e.g. "Deutschland +49"), the field takes the national number. 0.4.3
//   typed "+4915203735608" there and Ticketmaster sent the code to
//   +49 4915203735608. The run now types the number without the dial code
//   in that case. With "Other +" (no dial code shown), no menu, or a +1
//   country (US/Canada, unchanged since they work), it types +<number> as
//   before.
//
// Usage: node scripts/patch-tm-0.4.4.cjs   (guarded by version)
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
if (graph.version !== "0.4.3" || entry.version !== "0.4.3") {
  throw new Error(`expected tm 0.4.3, found graph ${graph.version} / manifest ${entry.version}`);
}
const VERSION = "0.4.4";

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

// ---- 1. Close the cookie banner before steps in the sign-in panel.
const CONSENT = `const shown = (el) => {
  if (!el || !el.getBoundingClientRect) return false;
  const r = el.getBoundingClientRect(), s = getComputedStyle(el);
  return r.width > 4 && r.height > 4 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.1;
};
const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
const all = [];
const walk = (root) => { for (const el of root.querySelectorAll("*")) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
const up = (el) => el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
const pinned = (el) => ["fixed", "sticky"].includes(getComputedStyle(el).position);
const buttonsIn = (box) => {
  const out = [];
  const scan = (root) => { for (const el of root.querySelectorAll("*")) { if ((el.tagName === "BUTTON" || el.getAttribute("role") === "button") && shown(el)) out.push(el); if (el.shadowRoot) scan(el.shadowRoot); } };
  scan(box);
  return out;
};
// The banner: Ketch's root (#lanyard_root), a ketch.com link or the
// "Ketch" logo text, inside a fixed panel that has its own buttons.
const find = () => {
  all.length = 0;
  walk(document);
  const marks = all.filter((el) => el.id === "lanyard_root"
    || (el.tagName === "A" && /ketch\\.com/i.test(el.getAttribute("href") || ""))
    || (el.childElementCount === 0 && /^Ketch$/i.test(clean(el.textContent)))
    || /\\bketch\\b/i.test([el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("alt")].join(" ")));
  for (const mark of marks) {
    const boxes = [];
    for (let el = mark, i = 0; el && el !== document.body && i < 25; el = up(el), i++) if (el.nodeType === 1 && pinned(el)) { boxes.push(el); break; }
    if (mark.id === "lanyard_root") for (const el of mark.querySelectorAll("*")) if (pinned(el)) boxes.push(el);
    for (const box of boxes) {
      const buttons = buttonsIn(box);
      if (buttons.length) {
        const b = buttons[0], r = b.getBoundingClientRect();
        return { found: true, label: clean(b.innerText || b.getAttribute("aria-label")) || "first button", x: Math.round(r.left + r.width * (0.3 + Math.random() * 0.4)), y: Math.round(r.top + r.height * (0.3 + Math.random() * 0.4)) };
      }
    }
  }
  return null;
};
const deadline = Date.now() + 1000;
while (true) {
  const hit = find();
  if (hit) return hit;
  if (Date.now() > deadline) return { found: false };
  await new Promise((r) => setTimeout(r, 250));
}`;
const BEFORE = [
  ["email", "n_4ztsjjj0"],      // email field
  ["signup", "n_c0qokk55"],     // submit the sign-up form
  ["ecode", "n_hf5v63vt"],      // type the email code
  ["esubmit", "n_o5xqn2dg"],    // submit the email code
  ["phone", "n_phone_menu_check"], // phone country menu
  ["tel", "n_skh785gq"],        // type the phone number
  ["telsubmit", "n_clec4rid"],  // submit the phone number
  ["scode", "n_7gln5co0"],      // type the SMS code
  ["ssubmit", "n_as796xbk"],    // submit the SMS code
];
for (const [key, target] of BEFORE) {
  const t = node(target), { x, y } = t.position;
  const into = graph.edges.filter((e) => e.to === target);
  if (!into.length) throw new Error(`nothing leads to ${target}`);
  const find = `n_cmp_${key}_find`, branch = `n_cmp_${key}_branch`, click = `n_cmp_${key}_click`, log = `n_cmp_${key}_log`, settle = `n_cmp_${key}_settle`;
  add(find, "evaluate", x - 60, y - 160, { into: "cookieBanner", script: CONSENT, progress: false });
  add(branch, "branch", x, y - 160, { op: "truthy", left: "{{cookieBanner.found}}" });
  add(click, "mouse.click", x + 60, y - 220, { x: "{{cookieBanner.x}}", y: "{{cookieBanner.y}}", statusText: "Closing the cookie banner" });
  add(log, "log", x + 120, y - 220, { level: "info", message: "Closed the cookie banner (\"{{cookieBanner.label}}\")" });
  add(settle, "dwell", x + 180, y - 220, { ms: 800 });
  for (const e of into) e.to = find;
  link(find, "next", branch);
  link(branch, "true", click);
  link(branch, "false", target);
  link(click, "next", log);
  link(log, "next", settle);
  link(settle, "next", target);
}

// ---- 2. Type the phone number the way the selected country expects.
const FILL = "n_skh785gq";
if (node(FILL).config.value !== "+{{phoneRent.phoneNational}}") throw new Error(`${FILL} value changed`);
const PHONE_FORMAT = `const full = String("{{phoneRent.phoneNational}}").replace(/\\D/g, "");
const shown = (el) => !!el && el.getClientRects().length > 0;
const toggle = Array.from(document.querySelectorAll('[aria-haspopup="listbox"]')).find(shown);
const text = toggle ? toggle.textContent.replace(/\\s+/g, " ").trim() : "";
const dial = (/\\+\\s*(\\d{1,4})\\b/.exec(text) || [])[1] || "";
// A named country with its dial code: the field adds the code itself.
if (dial && dial !== "1" && full.startsWith(dial) && full.length - dial.length >= 6) {
  return { value: full.slice(dial.length), dial, country: text };
}
return { value: "+" + full, dial, country: text || "none" };`;
const fp = node(FILL).position;
add("n_tel_format", "evaluate", fp.x - 60, fp.y - 300, { into: "phoneTyped", script: PHONE_FORMAT, progress: false });
add("n_tel_format_log", "log", fp.x + 60, fp.y - 300, { level: "info", message: "Phone field country: {{phoneTyped.country}}; typing {{phoneTyped.value}}" });
// Before the cookie-banner check that now precedes the fill.
const intoFill = graph.edges.filter((e) => e.to === "n_cmp_tel_find");
if (intoFill.length !== 1) throw new Error("expected one edge into n_cmp_tel_find");
intoFill[0].to = "n_tel_format";
link("n_tel_format", "next", "n_tel_format_log");
link("n_tel_format_log", "next", "n_cmp_tel_find");
node(FILL).config.value = "{{phoneTyped.value}}";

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
