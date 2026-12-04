#!/usr/bin/env node
// tm 0.3.23 -> 0.4.0: choose the Ticketmaster region the account is created on.
//
// - Process tab: a "Ticketmaster region" select (default United States, so
//   existing runs behave exactly as 0.3.23).
// - The run resolves the region once at start (json.get over a fixed table),
//   then every site-specific value reads it: home page, the sign-in return
//   wait, the identity fallback endpoint, and the Database site/label. The
//   Database site follows the region because accounts.save keeps only cookies
//   on the saved site, so a UK account saved as ticketmaster.com would lose
//   its session.
// - A saved address whose country code differs from the region is logged as a
//   warning (Ticketmaster validates the postal code against its market).
// - Phone country no longer assumes the US site's menu: it keeps the menu's
//   default when it already shows the SMS tab's country, otherwise picks that
//   country from the menu when offered, else "Other".
// - The Terms consent click aims at the tick box, never the Terms/Privacy
//   links inside its label (0.3.23 could open the Privacy Policy instead).
//
// Usage: node scripts/patch-tm-0.4.0.cjs   (idempotence guarded by version)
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
if (!entry) throw new Error("tm is missing from manifest.json");
if (graph.metadata.id !== "tm") throw new Error("unexpected task id");
if (graph.version !== "0.3.23" || entry.version !== "0.3.23") {
  throw new Error(`expected tm 0.3.23, found graph=${graph.version} manifest=${entry.version}`);
}

const VERSION = "0.4.0";
// Code -> market. Keys are prefixed with "_" so an empty/missing input
// ("_") falls back to the United States, the 0.3.23 behaviour.
// Every market below serves the same Ticketmaster front end (header
// accountLink) and signs in on identity.<site> -> auth.ticketmaster.com
// (checked read-only on 2026-11-05; ticketmaster.fr challenged a plain request
// but its identity host redirects to the same sign-in with intSiteToken=tm-fr).
const MARKETS = [
  ["US", "ticketmaster.com", "United States", "North America"],
  ["CA", "ticketmaster.ca", "Canada", "North America"],
  ["MX", "ticketmaster.com.mx", "Mexico", "North America"],
  ["GB", "ticketmaster.co.uk", "United Kingdom", "Europe"],
  ["IE", "ticketmaster.ie", "Ireland", "Europe"],
  ["FR", "ticketmaster.fr", "France", "Europe"],
  ["DE", "ticketmaster.de", "Germany", "Europe"],
  ["NL", "ticketmaster.nl", "Netherlands", "Europe"],
  ["BE", "ticketmaster.be", "Belgium", "Europe"],
  ["ES", "ticketmaster.es", "Spain", "Europe"],
  ["IT", "ticketmaster.it", "Italy", "Europe"],
  ["AT", "ticketmaster.at", "Austria", "Europe"],
  ["CH", "ticketmaster.ch", "Switzerland", "Europe"],
  ["DK", "ticketmaster.dk", "Denmark", "Europe"],
  ["NO", "ticketmaster.no", "Norway", "Europe"],
  ["SE", "ticketmaster.se", "Sweden", "Europe"],
  ["FI", "ticketmaster.fi", "Finland", "Europe"],
  ["PL", "ticketmaster.pl", "Poland", "Europe"],
  ["CZ", "ticketmaster.cz", "Czech Republic", "Europe"],
  ["AU", "ticketmaster.com.au", "Australia", "Asia Pacific, Middle East & Africa"],
  ["NZ", "ticketmaster.co.nz", "New Zealand", "Asia Pacific, Middle East & Africa"],
  ["AE", "ticketmaster.ae", "United Arab Emirates", "Asia Pacific, Middle East & Africa"],
  ["ZA", "ticketmaster.co.za", "South Africa", "Asia Pacific, Middle East & Africa"],
];
// Matches the code in either case; GB also accepts UK, US also USA.
const codeRe = (code) => [...code].map((ch) => `[${ch.toUpperCase()}${ch.toLowerCase()}]`).join("");
const REGIONS = MARKETS.map(([code, site, name, group]) => ({
  code, site, name, group,
  label: `Ticketmaster.${site.slice("ticketmaster.".length)}`,
  countryRe: code === "GB" ? `${codeRe("GB")}|${codeRe("UK")}` : code === "US" ? `${codeRe("US")}[Aa]?` : codeRe(code),
}));
const US = REGIONS[0];
const TABLE = { _: US, ...Object.fromEntries(REGIONS.map((r) => [`_${r.code}`, r])) };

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
const unlink = (from, fromPort) => {
  const before = graph.edges.length;
  graph.edges = graph.edges.filter((e) => !(e.from === from && e.fromPort === fromPort));
  if (graph.edges.length !== before - 1) throw new Error(`expected exactly one ${from}.${fromPort} edge`);
};
const removeNode = (id) => {
  node(id);
  graph.nodes = graph.nodes.filter((n) => n.id !== id);
  graph.edges = graph.edges.filter((e) => e.from !== id && e.to !== id);
  byId.delete(id);
};
const replaceIn = (id, key, from, to) => {
  const c = node(id).config;
  if (typeof c[key] !== "string" || !c[key].includes(from)) throw new Error(`${id}.${key} lacks ${from}`);
  c[key] = c[key].split(from).join(to);
};

// ---- 1. Resolve the region at start: n_1 -> region -> address check -> n_pre_tc
unlink("n_1", "next");
add("n_region_pick", "json.get", 232, 420, {
  data: TABLE,
  path: "_{{inputs.region}}",
  into: "tmRegion",
});
add("n_region_branch", "branch", 232, 500, { op: "truthy", left: "{{tmRegion.site}}" });
add("n_region_fail", "fail", 60, 560, {
  message: "Unsupported Ticketmaster region '{{inputs.region}}'. Choose a region on the Process tab.",
});
add("n_region_log", "log", 232, 580, {
  level: "info",
  message: "Ticketmaster region: {{tmRegion.name}} ({{tmRegion.site}})",
});
add("n_region_addr_branch", "branch", 232, 660, {
  op: "matches",
  left: "{{profile.addresses.0.country}}",
  // Fine when the country is blank, not a 2-letter code, or the region's own.
  right: "^(?:(?![A-Za-z]{2}$).*|{{tmRegion.countryRe}})$",
});
add("n_region_addr_warn", "log", 60, 720, {
  level: "warn",
  message: "The address country is '{{profile.addresses.0.country}}' but this run signs up on {{tmRegion.site}} ({{tmRegion.name}}). Ticketmaster may reject the postal code; use {{tmRegion.name}} addresses for this region.",
});
link("n_1", "next", "n_region_pick");
link("n_region_pick", "next", "n_region_branch");
link("n_region_branch", "false", "n_region_fail");
link("n_region_branch", "true", "n_region_log");
link("n_region_log", "next", "n_region_addr_branch");
link("n_region_addr_branch", "false", "n_region_addr_warn");
link("n_region_addr_branch", "true", "n_pre_tc");
link("n_region_addr_warn", "next", "n_pre_tc");

// ---- 2. Site-specific values read the region.
const HOME = "https://www.{{tmRegion.site}}/";
node("n_2").config.url = HOME;
node("n_2").config.statusText = "Opening {{tmRegion.site}}";
node("n_glvj5zbl").config.url = HOME;
node("n_glvj5zbl").config.statusText = "Opening {{tmRegion.site}} to confirm the signed-in account";
node("n_home_wait").config.url = "https://www.{{tmRegion.site}}/**";
replaceIn("n_oxam0g94", "script", "https://identity.ticketmaster.com/json/user", "https://identity.{{tmRegion.site}}/json/user");
for (const id of ["n_pre_pick", "n_gpectape", "n_ar_save"]) {
  if (node(id).config.site !== "ticketmaster.com") throw new Error(`${id} site changed upstream`);
  node(id).config.site = "{{tmRegion.site}}";
}
node("n_ar_save").config.label = "{{tmRegion.label}}";
node("n_gpectape").config.notes = "Created on {{tmRegion.site}} ({{tmRegion.name}})";
// The optional passkey prompt is translated on non-English sites. The loop
// stops at the first miss, so an unmatched wording only skips the dismissal.
const passkey = node("n_n5bxd4po").config;
if (passkey.selector !== "button:has-text(\"Not Right Now\")") throw new Error("n_n5bxd4po selector changed upstream");
const NOT_NOW = [
  "Not Right Now", "Not Now", "Maybe Later", "Skip",
  "Pas maintenant", "Plus tard", "Ignorer",
  "Nicht jetzt", "Jetzt nicht", "Später", "Überspringen",
  "Niet nu", "Later", "Overslaan",
  "Ahora no", "Ahora mismo no", "Más tarde", "Omitir",
  "Non ora", "Non adesso", "Più tardi", "Salta",
  "Ikke nu", "Ikke nå", "Senere", "Spring over", "Hopp over",
  "Inte nu", "Senare", "Hoppa över",
  "Ei nyt", "Myöhemmin", "Ohita",
  "Nie teraz", "Później", "Pomiń",
  "Teď ne", "Nyní ne", "Později", "Přeskočit",
];
// Playwright matches against whitespace-normalized text, so no \s padding.
passkey.selector = `button:text-matches("^(${NOT_NOW.join("|")})$", "i"):visible`;
passkey.statusText = "Dismissing the optional passkey prompt";
node("n_pk_tc").config.catchLog = "No more passkey prompts";

// ---- 3. Phone country: follow the SMS tab's country on any region's menu.
for (const id of [
  "n_phone_cc_us_ca", "n_phone_cc_ca_branch", "n_phone_cc_open", "n_phone_cc_pick",
  "n_phone_ca_options_wait", "n_phone_ca_options_read", "n_phone_ca_options_log", "n_phone_ca_selected",
  "n_phone_other_open", "n_phone_other_options_wait", "n_phone_other_options_read", "n_phone_other_options_log",
  "n_phone_other_pick", "n_phone_other_selected",
]) removeNode(id);
const RENT = "n_t44xz7he";
node(RENT);
const MENU = "[aria-haspopup=\"listbox\"]";
add("n_phone_menu_check", "elementExists", 400, 620, {
  selector: `${MENU}:visible`,
  timeoutMs: 15000,
  into: "hasPhoneCountryMenu",
  statusText: "Phone country: looking for the country menu",
});
// The menu is in the site's language ("Deutschland +49", "Andere +"), so the
// SMS country is matched by its name in the page language and in English.
add("n_phone_plan", "evaluate", 400, 680, {
  into: "phonePlan",
  script: [
    "const code = \"{{smsRegion}}\".trim().toUpperCase() || \"US\";",
    "const iso = code === \"UK\" ? \"GB\" : code;",
    "const norm = (s) => String(s || \"\").replace(/\\s+/g, \" \").trim().toLowerCase();",
    "const names = [];",
    "for (const lang of [document.documentElement.lang, navigator.language, \"en\"]) {",
    "  if (!lang) continue;",
    "  try { const n = new Intl.DisplayNames([lang], { type: \"region\" }).of(iso); if (n && n !== iso && !names.includes(n)) names.push(n); } catch (e) {}",
    "}",
    "if (!names.length) names.push(iso);",
    `const toggle = Array.from(document.querySelectorAll('${MENU}')).find((el) => el.getClientRects().length > 0);`,
    "const current = toggle ? norm(toggle.textContent) : \"\";",
    "// No menu: nothing to choose, keep whatever the form uses.",
    "const keep = !toggle || names.some((n) => current.indexOf(norm(n)) === 0);",
    "return { code, names, name: names[names.length - 1], current, keep };",
  ].join("\n"),
});
add("n_phone_keep_branch", "branch", 400, 740, { op: "truthy", left: "{{phonePlan.keep}}" });
add("n_phone_open", "click", 560, 740, {
  delayMs: 0, force: false, timeoutMs: 15000,
  selector: MENU,
  statusText: "Phone country: opening the country menu",
});
add("n_phone_options_wait", "waitFor", 560, 800, {
  selector: "[role=\"option\"]:visible",
  state: "visible",
  timeoutMs: 10000,
  statusText: "Phone country: waiting for the open country menu",
});
add("n_phone_options_read", "extractAll", 560, 860, {
  selector: "[role=\"option\"]:visible",
  into: "phoneCountryOptions",
  progress: false,
});
// Picks by position, so no option text is hard-coded: the SMS country when the
// menu lists it, else the catch-all row, which is the one with a bare "+" and
// no dial code ("Other +", "Autre +", "Andere +").
add("n_phone_pick_plan", "evaluate", 560, 920, {
  into: "phonePick",
  script: [
    "const names = {{phonePlan.names}};",
    "const norm = (s) => String(s || \"\").replace(/\\s+/g, \" \").trim().toLowerCase();",
    "const rows = Array.from(document.querySelectorAll('[role=\"option\"]'))",
    "  .filter((el) => el.getClientRects().length > 0)",
    "  .map((el) => (el.textContent || \"\").replace(/\\s+/g, \" \").trim());",
    "let index = rows.findIndex((text) => names.some((n) => norm(text).indexOf(norm(n)) === 0));",
    "if (index >= 0) {",
    "  const name = names.find((n) => norm(rows[index]).indexOf(norm(n)) === 0);",
    "  return { index, text: rows[index], confirm: rows[index].slice(0, name.length) };",
    "}",
    "index = rows.findIndex((text) => /\\+\\s*$/.test(text) && !/\\d/.test(text));",
    "if (index < 0) return { index: -1, text: \"\", confirm: \"\" };",
    "return { index, text: rows[index], confirm: rows[index].replace(/\\s*\\+\\s*$/, \"\") };",
  ].join("\n"),
});
add("n_phone_options_log", "log", 560, 980, {
  message: "Phone country: requested {{smsRegion}} ({{phonePlan.name}}) on {{tmRegion.site}}, selecting '{{phonePick.text}}'; visible options: {{phoneCountryOptions}}",
});
add("n_phone_pick_branch", "branch", 560, 1010, { op: ">=", left: "{{phonePick.index}}", right: 0 });
add("n_phone_pick_fail", "fail", 760, 1010, {
  message: "Phone country: the menu offers neither {{phonePlan.name}} nor a catch-all option on {{tmRegion.site}}. Visible options: {{phoneCountryOptions}}. Choose a phone country this site lists on the SMS tab.",
});
add("n_phone_pick", "click", 560, 1040, {
  delayMs: 0, force: false, timeoutMs: 15000,
  selector: "[role=\"option\"]:visible >> nth={{phonePick.index}}",
  statusText: "Phone country: selecting {{phonePick.text}}",
});
add("n_phone_selected", "waitFor", 560, 1100, {
  selector: `${MENU}[aria-expanded="false"]:visible:has-text("{{phonePick.confirm}}")`,
  state: "visible",
  timeoutMs: 10000,
  statusText: "Phone country: confirming {{phonePick.confirm}} is selected before renting a number",
});
// removeNode dropped the old n_1m6xjm70 -> n_phone_cc_us_ca edge.
if (graph.edges.some((e) => e.from === "n_1m6xjm70")) throw new Error("n_1m6xjm70 still has an outgoing edge");
link("n_1m6xjm70", "next", "n_phone_menu_check");
link("n_phone_menu_check", "next", "n_phone_plan");
link("n_phone_plan", "next", "n_phone_keep_branch");
link("n_phone_keep_branch", "true", RENT);
link("n_phone_keep_branch", "false", "n_phone_open");
link("n_phone_open", "next", "n_phone_options_wait");
link("n_phone_options_wait", "next", "n_phone_options_read");
link("n_phone_options_read", "next", "n_phone_pick_plan");
link("n_phone_pick_plan", "next", "n_phone_options_log");
link("n_phone_options_log", "next", "n_phone_pick_branch");
link("n_phone_pick_branch", "true", "n_phone_pick");
link("n_phone_pick_branch", "false", "n_phone_pick_fail");
link("n_phone_pick", "next", "n_phone_selected");
link("n_phone_selected", "next", RENT);

// ---- 3b. Terms consent: tick the box, never the links in its text.
// 0.3.23 clicked a random point on the whole consent label, which wraps the
// "Terms of Use" and "Privacy Policy" links; a hit on a link opened the policy
// in a new tab, left the box unticked and Next disabled. Now the run locates
// the drawn box (the checkbox control, a small text-free square, or the
// label's leading edge when the box is a pseudo-element), confirms the point
// is not on a link, and clicks those coordinates. If the box is still unticked
// it toggles the control directly, and stops if even that fails.
const TERMS_ROOT = "privacyPolicyCheckbox-checkbox";
const termsState = `const root = document.getElementById("${TERMS_ROOT}") || document.querySelector('[id^="privacyPolicyCheckbox"]');
const control = root && root.querySelector('input[type="checkbox"], [role="checkbox"]');
const ticked = () => !!control && (control.checked === true || control.getAttribute("aria-checked") === "true");`;
const TERMS_LOCATE = `${termsState}
if (!root) return { found: false, ticked: false, why: "the consent box is not on the page" };
if (ticked()) return { found: false, ticked: true };
root.scrollIntoView({ block: "center" });
const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width >= 8 && r.height >= 8 && s.visibility !== "hidden" && s.display !== "none"; };
const center = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
const points = [];
if (control && shown(control)) points.push(center(control));
const squares = [...root.querySelectorAll("*")].filter((el) => !el.closest("a") && !el.querySelector("a") && !(el.textContent || "").trim() && shown(el)).filter((el) => { const r = el.getBoundingClientRect(); return r.width <= 48 && r.height <= 48 && Math.abs(r.width - r.height) <= 8; });
squares.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width);
for (const el of squares) points.push(center(el));
const label = root.querySelector("label");
if (label) { const r = label.getBoundingClientRect(); points.push({ x: r.left + 8, y: r.top + Math.min(10, r.height / 2) }); }
for (const p of points) {
  const hit = document.elementFromPoint(p.x, p.y);
  if (!hit || hit.closest("a") || !(root.contains(hit) || hit === control)) continue;
  // A little scatter inside the box, like a person aiming at it.
  const jitter = () => Math.round((Math.random() - 0.5) * 4);
  return { found: true, ticked: false, why: "the click on the box did not tick it", x: Math.round(p.x) + jitter(), y: Math.round(p.y) + jitter(), on: hit.tagName.toLowerCase() };
}
return { found: false, ticked: false, why: "no point on the box is clear of the Terms/Privacy links" };`;
const TERMS_CHECK = `${termsState}
for (let i = 0; i < 15 && !ticked(); i++) await new Promise((r) => setTimeout(r, 100));
return ticked();`;
const TERMS_FORCE = `${termsState}
if (!ticked() && control) control.click();
for (let i = 0; i < 15 && !ticked(); i++) await new Promise((r) => setTimeout(r, 100));
return ticked();`;
const consent = node("n_v4hxs2nq");
if (consent.kind !== "click" || consent.config.selector !== "#privacyPolicyCheckbox-checkbox label") throw new Error("unexpected consent click");
if (!graph.edges.some((e) => e.from === "n_tgnrdtny" && e.to === "n_v4hxs2nq")) throw new Error("consent click moved");
const { x: cx, y: cy } = consent.position;
// n_v4hxs2nq keeps its id and its incoming edge, and now locates the box.
consent.kind = "evaluate";
consent.config = { into: "termsBox", script: TERMS_LOCATE, statusText: "Signup form: accepting the privacy policy" };
unlink("n_v4hxs2nq", "next");
add("n_terms_found", "branch", cx, cy + 110, { op: "truthy", left: "{{termsBox.found}}" });
add("n_terms_click", "mouse.click", cx + 180, cy + 110, { x: "{{termsBox.x}}", y: "{{termsBox.y}}", statusText: "Signup form: ticking the Terms box" });
add("n_terms_check", "evaluate", cx + 180, cy + 220, { into: "termsTicked", script: TERMS_CHECK });
add("n_terms_ok", "branch", cx + 180, cy + 330, { op: "truthy", left: "{{termsTicked}}" });
add("n_terms_force", "evaluate", cx, cy + 330, { into: "termsTicked", script: TERMS_FORCE });
add("n_terms_force_log", "log", cx, cy + 220, { level: "warn", message: "Terms box: {{termsBox.why}}; ticking the checkbox directly" });
add("n_terms_already", "branch", cx - 180, cy + 220, { op: "truthy", left: "{{termsBox.ticked}}" });
add("n_terms_forced", "branch", cx, cy + 440, { op: "truthy", left: "{{termsTicked}}" });
add("n_terms_fail", "fail", cx, cy + 550, { message: "Signup form: the Terms/Privacy checkbox could not be ticked, so Next stays disabled. Ticketmaster may have changed the signup form." });
link("n_v4hxs2nq", "next", "n_terms_found");
link("n_terms_found", "true", "n_terms_click");
link("n_terms_found", "false", "n_terms_already");
link("n_terms_already", "true", "n_c0qokk55");
link("n_terms_already", "false", "n_terms_force_log");
link("n_terms_click", "next", "n_terms_check");
link("n_terms_check", "next", "n_terms_ok");
link("n_terms_ok", "true", "n_c0qokk55");
link("n_terms_ok", "false", "n_terms_force_log");
link("n_terms_force_log", "next", "n_terms_force");
link("n_terms_force", "next", "n_terms_forced");
link("n_terms_forced", "true", "n_c0qokk55");
link("n_terms_forced", "false", "n_terms_fail");

// ---- 4. Run dialog + listing.
const rs = graph.runSchema;
if (rs.inputs.some((i) => i.id === "region")) throw new Error("region input already present");
const about = rs.inputs.find((i) => i.id === "about");
about.hint = about.hint.replace(
  "Creates and verifies one Ticketmaster account per run,",
  "Creates and verifies one Ticketmaster account per run on the region chosen below,",
);
rs.inputs.push({
  id: "region",
  type: "select",
  label: "Ticketmaster region",
  default: "US",
  options: REGIONS.map((r) => ({ value: r.code, label: `${r.name} (${r.site})`, group: r.group })),
  hint: "The Ticketmaster site the account is created on. Pick addresses from the same country on the Identity tab, since Ticketmaster checks the postal code, and prefer proxies in that country. Accounts are saved to the Database under that site, with its session cookies.",
});
const DESC = "Ticketmaster account generator for 23 Ticketmaster sites (US, Canada, Mexico, UK, Ireland, France, Germany and the rest of Europe, Australia, New Zealand, UAE, South Africa): pick the region, then signup -> email verification -> SMS verification, then confirms the signed-in account (email + phone verified) from the identity token and saves the session cookies with the account under that region's site.";
graph.version = VERSION;
graph.metadata.description = DESC;
entry.version = VERSION;
entry.description = DESC;
entry.tags = Array.from(new Set([...entry.tags, "region"]));
manifest.updatedAt = "2026-12-03";
bundle.exportedAt = new Date().toISOString();
// The signature covers the graph; it is re-signed at release.
graph.author.signature = "";

// ---- 5. Sanity: every edge endpoint exists, nothing hard-codes the US site.
const ids = new Set(graph.nodes.map((n) => n.id));
for (const e of graph.edges) if (!ids.has(e.from) || !ids.has(e.to)) throw new Error(`dangling edge ${e.id}`);
const leftover = graph.nodes.filter((n) => n.id !== "n_region_pick" && /ticketmaster\.com(?!\.au)/.test(JSON.stringify(n.config)));
if (leftover.length) throw new Error(`still hard-coded: ${leftover.map((n) => n.id).join(", ")}`);

write(taskPath, bundle);
write(manifestPath, manifest);
console.log(`tm ${VERSION}: ${graph.nodes.length} nodes, ${graph.edges.length} edges`);
