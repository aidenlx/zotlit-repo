#!/usr/bin/env node
/**
 * The TypeScript functions take each step of the model UnsentDelivery. TLC writes
 * the whole graph of a config, and this script compares each state and step.
 */
import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { regex } from "@zotlit/config/regex";

import type { Setting, World } from "./unsent-delivery-world.ts";
import { inModel, nexts, starts } from "./unsent-delivery-world.ts";

const CONFIGS = [
  "live-own",
  "live-group",
  "live-stuckOwn",
  "live-stuckGroup",
  "live-local",
];
const MODELS = join(import.meta.dirname, "../models");
const TLC =
  "http:tla2tools[url=https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar,checksum=sha256:936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88]@1.7.4";
const JAVA = "java@temurin-25";

/** Each state, by its text, with the states after it. */
type Graph = Map<string, Set<string>>;

const NO_SETTING: Setting = {
  groupAt: [],
  budget: 0,
  stuck: [],
  hasOne: false,
  isLocal: false,
};
const VARIABLES = Object.keys(inModel(starts(NO_SETTING)[0]!));

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join()}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value).toSorted(([a], [b]) =>
    a < b ? -1 : 1,
  );
  return `{${entries.map(([key, of]) => `${key}:${canonical(of)}`).join()}}`;
}
const idOf = (state: Record<string, unknown>) =>
  VARIABLES.map((name) => canonical(state[name])).join("|");

const mise = (...args: string[]) =>
  execFileSync("mise", args, { encoding: "utf8" }).trim();

const SETTING = regex(
  "GroupAt = \\{(?<groupAt>.*)}\\s+Budget = (?<budget>\\d+)\\s+Stuck = \\{(?<stuck>.*)}",
);

function settingOf(cfg: string): Setting {
  const { groupAt, budget, stuck } = SETTING.exec(cfg)!.groups;
  const listOf = (text: string) => (text.match(/\d+/g) ?? []).map(Number);
  return {
    groupAt: listOf(groupAt),
    budget: Number(budget),
    stuck: listOf(stuck),
    hasOne: cfg.includes("Annotations <- One"),
    isLocal: cfg.includes("IsLocal <- Yes"),
  };
}

const ESCAPED = regex("\\\\(?<char>.)", "g");
const RECORD = regex("\\[(?<fields>[^\\[\\]]*)\\]", "g");
const FIELD = regex("(?<name>\\w+) \\|->", "g");

const jsonOf = (text: string) =>
  text
    .replaceAll(FIELD, '"$<name>":')
    .replaceAll(RECORD, "{$<fields>}")
    .replaceAll("<<", "[")
    .replaceAll(">>", "]")
    .replaceAll("TRUE", "true")
    .replaceAll("FALSE", "false");

function stateOf(label: string): string {
  const text = label.replaceAll("\\n", "\n").replaceAll(ESCAPED, "$<char>");
  const state: Record<string, unknown> = {};
  for (const part of text.split(/^\/\\ /m)) {
    const [name = "", ...value] = part.split(" = ");
    if (VARIABLES.includes(name))
      state[name] = JSON.parse(jsonOf(value.join(" = ")));
  }
  return idOf(state);
}

const EDGE = regex("^(?<from>-?\\d+) -> (?<to>-?\\d+)");
const NODE = regex('^(?<id>-?\\d+) \\[label="(?<label>(?:[^"\\\\]|\\\\.)*)"');

async function modelGraph(dot: string): Promise<Graph> {
  const graph: Graph = new Map();
  const byNode = new Map<string, string>();
  const edges: [string, string][] = [];
  for await (const line of createInterface({ input: createReadStream(dot) })) {
    const edge = EDGE.exec(line)?.groups;
    const node = NODE.exec(line)?.groups;
    if (edge) edges.push([edge.from, edge.to]);
    else if (node) {
      const id = stateOf(node.label);
      byNode.set(node.id, id);
      if (!graph.has(id)) graph.set(id, new Set());
    }
  }
  for (const [a, b] of edges) {
    const from = byNode.get(a)!;
    const to = byNode.get(b)!;
    if (from !== to) graph.get(from)!.add(to);
  }
  return graph;
}

function codeGraph(setting: Setting): Graph {
  const graph: Graph = new Map();
  let ends: [string, World][] = starts(setting).map((world) => [
    idOf(inModel(world)),
    world,
  ]);
  for (const [id] of ends) graph.set(id, new Set());
  while (ends.length > 0) {
    const later: typeof ends = [];
    for (const [from, world] of ends)
      for (const next of nexts(world)) {
        const to = idOf(inModel(next));
        if (to === from) continue;
        graph.get(from)!.add(to);
        if (graph.has(to)) continue;
        graph.set(to, new Set());
        later.push([to, next]);
      }
    ends = later;
  }
  return graph;
}

function differencesOf(model: Graph, code: Graph): string[] {
  const found: string[] = [];
  const tell = (where: string, from: string, to: string) => {
    const before = from.split("|");
    const after = to.split("|");
    const changes = VARIABLES.flatMap((name, i) =>
      before[i] === after[i] ? [] : [`${name} = ${after[i]}`],
    );
    found.push(`only in ${where}: ${changes.join("  ")}\n  from ${from}`);
  };
  for (const [from, steps] of model) {
    const own = code.get(from);
    // The step to this state is told already.
    if (!own) continue;
    for (const to of steps.difference(own)) tell("the model", from, to);
    for (const to of own.difference(steps)) tell("the code", from, to);
  }
  return found;
}

const java = mise("which", "java", "--tool", JAVA);
const jar = join(mise("where", TLC), "tla2tools.jar");
const folder = await mkdtemp(join(tmpdir(), "zotlit-replay-"));
try {
  for (const name of CONFIGS) {
    const cfg = await readFile(
      join(MODELS, `UnsentDelivery-${name}.cfg`),
      "utf8",
    );
    const config = join(folder, `${name}.cfg`);
    await writeFile(config, cfg.slice(0, cfg.indexOf("PROPERTIES")));
    const dot = join(folder, `${name}.dot`);
    const args = [
      "-cp",
      jar,
      "tlc2.TLC",
      "-workers",
      "auto",
      "-metadir",
      folder,
    ];
    execFileSync(
      java,
      [...args, "-config", config, "-dump", "dot", dot, "UnsentDelivery.tla"],
      { cwd: MODELS, stdio: ["ignore", "ignore", "inherit"] },
    );
    const model = await modelGraph(dot);
    const code = codeGraph(settingOf(cfg));
    const differences = differencesOf(model, code);
    const steps = [...model.values()].reduce((sum, to) => sum + to.size, 0);
    process.stdout.write(
      `${name}: ${model.size} states and ${steps} steps in the model, ${code.size} states in the code, ${differences.length} differences\n`,
    );
    for (const difference of differences.slice(0, 3))
      process.stdout.write(`${difference}\n`);
    if (differences.length > 0 || model.size !== code.size)
      process.exitCode = 1;
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}
