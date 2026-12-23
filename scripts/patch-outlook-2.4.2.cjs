#!/usr/bin/env node
// outlook 2.4.2: make the birthdate month/day picker survive Fluent re-renders.
//
// Findings (2026-12-23, real Scrolls run through a rotating LemonClub US
// residential pool): the run got past email + password to the birthdate page
// and failed there with "birthdate fields not set: month=failed:button#BirthMonthDropdown"
// (day was set). pickByIndex() queried the dropdown button ONCE before its
// retry loop. The birthdate form mounts progressively and Fluent replaces the
// button node on re-render, so both attempts used a detached element: click()
// and synthetic keys did nothing, no listbox appeared, and it returned
// failed:... The day dropdown ran a second later with a fresh query and worked.
//
// Fix: re-query the button on every attempt (4 attempts, short backoff), poll
// for the committed value (waitChange) instead of a fixed sleep, and fall back
// to matching the open option by the readable month name / day text.
//
// Usage: node scripts/patch-outlook-2.4.2.cjs   (guarded by version)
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
if (graph.version !== "2.4.1" || entry.version !== "2.4.1") {
  throw new Error(`expected outlook 2.4.1, found graph ${graph.version} / manifest ${entry.version}`);
}
const VERSION = "2.4.2";

const node = (id) => {
  const value = graph.nodes.find((n) => n.id === id);
  if (!value) throw new Error(`missing node ${id}`);
  return value;
};
const replaceOnce = (text, from, to, label) => {
  if (!text.includes(from)) throw new Error(`${label}: snippet not found`);
  const out = text.replace(from, to);
  if (out === text) throw new Error(`${label}: replacement did nothing`);
  return out;
};

const OLD_PICK = [
  "async function pickByIndex(btnSel, idx1, isSet){",
  '  var btn = document.querySelector(btnSel); if (!btn) return "no-btn:" + btnSel;',
  "  for (var attempt = 0; attempt < 2; attempt++) {",
  "    var before = getVal(btn);",
  "    var lb = await openCombo(btn);",
  "    if (lb) {",
  "      // keyboard: ArrowDown idx1 times from the top, then Enter",
  '      var i; for (i = 0; i < idx1; i++) { press(btn, "ArrowDown"); await sleep(90); }',
  '      press(btn, "Enter"); await sleep(300);',
  '      if (getVal(btn) !== before && getVal(btn) !== "") return "kbd:" + getVal(btn);',
  "      // fallback: click the nth option in the open listbox (portal-safe query)",
  "      var opts = document.querySelectorAll(\"[role='listbox'] [role='option'], [role='option'], .fui-Option\");",
  "      if (opts.length) {",
  "        var j = Math.max(1, Math.min(opts.length, idx1)) - 1;",
  "        try { opts[j].scrollIntoView({block:'nearest'}); } catch(e){}",
  "        opts[j].click(); await sleep(300);",
  '        if (getVal(btn) !== before && getVal(btn) !== "") return "click:" + getVal(btn);',
  "      }",
  "      // close any open list before retrying",
  '      press(btn, "Escape"); try { document.body.click(); } catch(e){} await sleep(300);',
  "    }",
  "  }",
  '  return "failed:" + btnSel;',
  "}",
  "",
].join("\n");

const NEW_PICK = [
  "async function waitChange(btn, before, ms){ var t = Date.now() + ms; while (Date.now() < t) { var v = getVal(btn); if (v !== before && v !== \"\") return v; await sleep(100); } return \"\"; }",
  "async function pickByIndex(btnSel, idx1, wantText){",
  "  // Re-query the button on every attempt: the birthdate form mounts",
  "  // progressively and a Fluent re-render replaces the button node, which",
  "  // would leave a stale (detached) reference that ignores clicks/keys.",
  "  for (var attempt = 0; attempt < 4; attempt++) {",
  "    var btn = document.querySelector(btnSel);",
  "    if (!btn) { await sleep(400); continue; }",
  "    var before = getVal(btn);",
  "    var lb = await openCombo(btn);",
  "    if (lb) {",
  "      // keyboard: ArrowDown idx1 times from the top, then Enter",
  "      var i; for (i = 0; i < idx1; i++) { press(btn, \"ArrowDown\"); await sleep(90); }",
  "      press(btn, \"Enter\");",
  "      var got = await waitChange(btn, before, 600);",
  "      if (got) return \"kbd:\" + got;",
  "      // fallback: click the nth option in the open listbox (portal-safe query)",
  "      var opts = document.querySelectorAll(\"[role='listbox'] [role='option'], [role='option'], .fui-Option\");",
  "      if (opts.length) {",
  "        var j = Math.max(1, Math.min(opts.length, idx1)) - 1;",
  "        try { opts[j].scrollIntoView({block:'nearest'}); } catch(e){}",
  "        opts[j].click();",
  "        got = await waitChange(btn, before, 500);",
  "        if (got) return \"click:\" + got;",
  "        if (wantText) {",
  "          var w = String(wantText).trim().toLowerCase();",
  "          for (var k = 0; k < opts.length; k++) {",
  "            var tx = (opts[k].innerText || \"\").trim().toLowerCase();",
  "            if (tx === w || tx.indexOf(w) === 0) {",
  "              opts[k].click();",
  "              got = await waitChange(btn, before, 500);",
  "              if (got) return \"text:\" + got;",
  "              break;",
  "            }",
  "          }",
  "        }",
  "      }",
  "      // close any open list before retrying",
  "      press(btn, \"Escape\"); try { document.body.click(); } catch(e){} await sleep(300);",
  "    }",
  "    await sleep(350 + Math.random() * 400);",
  "  }",
  "  return \"failed:\" + btnSel;",
  "}",
  "",
].join("\n");

const geo = node("n_geo");
geo.config.script = replaceOnce(geo.config.script, OLD_PICK, NEW_PICK, "n_geo pickByIndex");
geo.config.script = replaceOnce(
  geo.config.script,
  'results.month = await pickByIndex("button#BirthMonthDropdown", monthNum);',
  'results.month = await pickByIndex("button#BirthMonthDropdown", monthNum, parts[0]);',
  "n_geo month call"
);
geo.config.script = replaceOnce(
  geo.config.script,
  'results.day = await pickByIndex("button#BirthDayDropdown", dayNum);',
  'results.day = await pickByIndex("button#BirthDayDropdown", dayNum, String(dayNum));',
  "n_geo day call"
);

graph.version = VERSION;
entry.version = VERSION;
manifest.updatedAt = "2026-12-23";
bundle.exportedAt = new Date().toISOString();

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
