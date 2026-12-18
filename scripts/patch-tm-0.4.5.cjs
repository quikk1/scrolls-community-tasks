#!/usr/bin/env node
// tm 0.4.4 -> 0.4.5: set the sign-up form's country of residence to the
// address's country.
//
// Ticketmaster's sign-up form asks for a country of residence ("Wohnsitz
// (Land)") and a postal code, no state or city. The run typed the address's
// postal code but left the country at the site's default, so a French address
// on ticketmaster.de was sent as Deutschland + 75014.
//
// Before the postal code, the run now finds the country control in the postal
// code's row (a native <select>, or a custom list opened by a button), and
// picks the address's country by its ISO code or its name in the page language
// (Intl.DisplayNames), never by fixed wording. When it already matches, or the
// form has no such control, or the country is not offered, nothing is changed
// and the run says so. Any failure here leaves the form's default and goes on.
//
// Usage: node scripts/patch-tm-0.4.5.cjs   (guarded by version)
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
if (graph.version !== "0.4.4" || entry.version !== "0.4.4") {
  throw new Error(`expected tm 0.4.4, found graph ${graph.version} / manifest ${entry.version}`);
}
const VERSION = "0.4.5";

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

const LAST_NAME = "n_ciziyjbf", POSTAL = "n_tgnrdtny";
node(LAST_NAME); node(POSTAL);
if (node(POSTAL).config.selector !== "input#postalCode-input") throw new Error(`${POSTAL} changed`);

// Shared by the plan and the option pick: the address country as an ISO code
// and as names in the page language, English and the browser language.
const WANT = `const raw = String("{{profile.addresses.0.country}}").trim();
const norm = (s) => String(s || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").replace(/\\s+/g, " ").trim().toLowerCase();
const two = /^[A-Za-z]{2}$/.test(raw) ? raw.toUpperCase() : "";
let iso = two === "UK" ? "GB" : two;
// A country written out ("France", "Frankreich"): find its ISO code.
if (!iso && raw) {
  const langs = ["en", document.documentElement.lang, navigator.language].filter(Boolean);
  for (let a = 65; a < 91 && !iso; a++) for (let b = 65; b < 91 && !iso; b++) {
    const code = String.fromCharCode(a, b);
    for (const lang of langs) { try { const n = new Intl.DisplayNames([lang], { type: "region" }).of(code); if (n && n !== code && norm(n) === norm(raw)) { iso = code; break; } } catch (e) {} }
  }
}
const names = new Set();
if (raw && !iso) names.add(norm(raw));
if (iso) for (const lang of [document.documentElement.lang, navigator.language, "en"]) {
  if (!lang) continue;
  try { const n = new Intl.DisplayNames([lang], { type: "region" }).of(iso); if (n && n !== iso) names.add(norm(n)); } catch (e) {}
}
const want = [...names].join(" / ") || iso;
const matches = (text, value) => {
  const t = norm(text), v = String(value || "").trim().toUpperCase();
  return (!!iso && (v === iso || (iso === "GB" && v === "UK"))) || [...names].some((n) => t === n || t.startsWith(n + " ") || t.endsWith(" " + n));
};`;

const PLAN = `${WANT}
const out = (o) => Object.assign({ kind: "skip", why: "", current: "", label: "", selector: "", value: "", want, x: 0, y: 0 }, o);
if (!iso && !names.size) return out({ why: "the address has no country" });
const postal = document.querySelector("input#postalCode-input");
if (!postal || !postal.getClientRects().length) return out({ why: "no postal code field" });
const pr = postal.getBoundingClientRect();
// The control in the postal code's row, to its left: its height overlaps the
// postal field's; the nearest one wins.
const near = (el) => {
  if (!el.getClientRects().length || el.contains(postal)) return Infinity;
  const r = el.getBoundingClientRect();
  if (r.width <= 4 || r.right > pr.left + 4 || r.bottom <= pr.top || r.top >= pr.bottom) return Infinity;
  return Math.abs((r.top + r.height / 2) - (pr.top + pr.height / 2)) + (pr.left - r.right) / 10;
};
const form = postal.closest("form") || document.body;
const candidates = Array.from(form.querySelectorAll('select, [aria-haspopup="listbox"], [role="combobox"], button'))
  .map((el) => ({ el, d: near(el) })).filter((c) => c.d < Infinity).sort((a, b) => a.d - b.d);
const pick = candidates[0] && candidates[0].el;
if (pick && pick.tagName === "SELECT") {
  const sel = pick;
  const cur = sel.options[sel.selectedIndex];
  const current = cur ? cur.textContent.trim() : "";
  if (cur && matches(cur.textContent, cur.value)) return out({ kind: "ok", current });
  const o = Array.from(sel.options).find((o) => matches(o.textContent, o.value));
  if (!o) return out({ kind: "missing", current, why: "the list does not offer " + want });
  const selector = sel.id ? "select#" + CSS.escape(sel.id) : sel.name ? 'select[name="' + sel.name.replace(/"/g, '\\\\"') + '"]' : "";
  if (!selector) return out({ kind: "missing", current, why: "the country list has no id or name" });
  return out({ kind: "native", current, selector, value: o.value, label: o.textContent.trim() });
}
if (pick) {
  const toggle = pick;
  const current = toggle.textContent.replace(/\\s+/g, " ").trim();
  if (matches(current, toggle.getAttribute("data-value") || "")) return out({ kind: "ok", current });
  toggle.scrollIntoView({ block: "center" });
  const r = toggle.getBoundingClientRect();
  return out({ kind: "listbox", current, x: Math.round(r.left + r.width * (0.3 + Math.random() * 0.4)), y: Math.round(r.top + r.height * (0.3 + Math.random() * 0.4)) });
}
return out({ why: "no country control next to the postal code" });`;

const PICK = `${WANT}
const shown = (el) => el.getClientRects().length > 0;
const options = Array.from(document.querySelectorAll('[role="option"]')).filter(shown);
const o = options.find((el) => matches(el.textContent, el.getAttribute("data-value") || el.getAttribute("value") || ""));
if (!o) return { found: false, label: "", x: 0, y: 0, count: options.length };
o.scrollIntoView({ block: "nearest" });
const r = o.getBoundingClientRect();
return { found: true, label: o.textContent.replace(/\\s+/g, " ").trim(), x: Math.round(r.left + r.width * (0.3 + Math.random() * 0.4)), y: Math.round(r.top + r.height * (0.3 + Math.random() * 0.4)), count: options.length };`;

const { x, y } = node(POSTAL).position;
const bx = x - 200, by = y + 300;
add("n_res_tc", "tryCatch", bx, by, { catchLog: "Could not set the country of residence; leaving the form's default", catchLevel: "warn" });
add("n_res_plan", "evaluate", bx, by + 110, { into: "resPlan", script: PLAN, statusText: "Signup form: matching the country of residence to the address" });
add("n_res_native", "branch", bx + 180, by + 110, { op: "matches", left: "{{resPlan.kind}}", right: "^native$" });
add("n_res_select", "select", bx + 360, by + 110, { selector: "{{resPlan.selector}}", value: "{{resPlan.value}}", timeoutMs: 10000, statusText: "Signup form: choosing {{resPlan.label}} as country of residence" });
add("n_res_select_log", "log", bx + 540, by + 110, { level: "info", message: "Country of residence: {{resPlan.label}} (was {{resPlan.current}}), from the address country {{profile.addresses.0.country}}" });
add("n_res_list", "branch", bx + 180, by + 220, { op: "matches", left: "{{resPlan.kind}}", right: "^listbox$" });
add("n_res_open", "mouse.click", bx + 360, by + 220, { x: "{{resPlan.x}}", y: "{{resPlan.y}}", statusText: "Signup form: opening the country of residence list" });
add("n_res_opts", "waitFor", bx + 540, by + 220, { selector: '[role="option"]:visible', state: "visible", timeoutMs: 8000 });
add("n_res_pick", "evaluate", bx + 720, by + 220, { into: "resPick", script: PICK, progress: false });
add("n_res_pick_found", "branch", bx + 900, by + 220, { op: "truthy", left: "{{resPick.found}}" });
add("n_res_pick_click", "mouse.click", bx + 1080, by + 220, { x: "{{resPick.x}}", y: "{{resPick.y}}", statusText: "Signup form: choosing {{resPick.label}} as country of residence" });
add("n_res_pick_log", "log", bx + 1260, by + 220, { level: "info", message: "Country of residence: {{resPick.label}} (was {{resPlan.current}}), from the address country {{profile.addresses.0.country}}" });
add("n_res_close", "press", bx + 1080, by + 330, { key: "Escape" });
add("n_res_absent_log", "log", bx + 1260, by + 330, { level: "warn", message: "Country of residence left as {{resPlan.current}}: the list ({{resPick.count}} options) does not offer {{resPlan.want}}" });
add("n_res_info", "log", bx + 180, by + 330, { level: "info", message: "Country of residence: {{resPlan.kind}} {{resPlan.current}} {{resPlan.why}}" });
add("n_res_settle", "dwell", bx + 1440, by + 110, { ms: 600 });

unlink(LAST_NAME, "next", POSTAL);
link(LAST_NAME, "next", "n_res_tc");
link("n_res_tc", "loop", "n_res_plan");
link("n_res_tc", "exit", POSTAL);
link("n_res_plan", "next", "n_res_native");
link("n_res_native", "true", "n_res_select");
link("n_res_select", "next", "n_res_select_log");
link("n_res_select_log", "next", "n_res_settle");
link("n_res_native", "false", "n_res_list");
link("n_res_list", "true", "n_res_open");
link("n_res_open", "next", "n_res_opts");
link("n_res_opts", "next", "n_res_pick");
link("n_res_pick", "next", "n_res_pick_found");
link("n_res_pick_found", "true", "n_res_pick_click");
link("n_res_pick_click", "next", "n_res_pick_log");
link("n_res_pick_log", "next", "n_res_settle");
link("n_res_pick_found", "false", "n_res_close");
link("n_res_close", "next", "n_res_absent_log");
link("n_res_absent_log", "next", "n_res_tc");
link("n_res_list", "false", "n_res_info");
link("n_res_info", "next", "n_res_tc");
link("n_res_settle", "next", "n_res_tc");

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
