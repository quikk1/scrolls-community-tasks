#!/usr/bin/env node
// tm 0.4.9: the Run dialog offers Scrolls Alpha Browser too.
//
// The module now states which browsers it may run on (run schema,
// tabs.options.browser): the three it could always run on, plus Scrolls
// Alpha Browser ("alt"). Nothing changes for a run on the other three: with
// no choice made, the run still opens the browser chosen in Settings.
//
// On Scrolls Alpha Browser the runs are spread over every kind of device and
// both browser versions it ships: Windows, Mac and Android in equal shares,
// versions 148 and 159 in equal shares. One account keeps its device. The
// device shares are stated for that browser only, so the Compatibility
// engine stays on Windows.
//
// Apps older than the release that reads this statement ignore it.
// No node or edge changes.
//
// Usage: node scripts/patch-tm-0.4.9.cjs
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
if (graph.version !== "0.4.8" || entry.version !== "0.4.8") throw new Error(`expected tm 0.4.8, found ${graph.version}`);

const options = graph.runSchema.tabs.options;
if (!options || options.browser) throw new Error("unexpected options tab");
options.browser = {
  allow: ["nova", "chrome", "compat", "alt"],
  devices: { alt: { windows: 34, mac: 33, android: 33 } },
  versions: { 148: 50, 159: 50 },
};

graph.version = "0.4.9";
entry.version = "0.4.9";
bundle.exportedAt = new Date().toISOString();
graph.author.signature = "";

write(taskPath, bundle);
write(manifestPath, manifest);
console.log(`tm 0.4.9: ${graph.nodes.length} nodes, ${graph.edges.length} edges`);
