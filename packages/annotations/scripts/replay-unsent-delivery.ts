#!/usr/bin/env node
/**
 * The TypeScript functions take each step of the model UnsentDelivery. TLC writes
 * the whole graph of a config, and this script compares each state and step.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { regex } from "@zotlit/config/regex";
import { tlaValue, tlcGraph } from "@zotlit/scripts/tlc-graph";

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

async function modelGraph(cfg: string): Promise<Graph> {
  const { states, steps } = await tlcGraph({
    folder: MODELS,
    module: "UnsentDelivery",
    config: cfg.slice(0, cfg.indexOf("PROPERTIES")),
    read: (variables) =>
      idOf(
        Object.fromEntries(
          Object.entries(variables).map(([name, text]) => [
            name,
            tlaValue(text),
          ]),
        ),
      ),
  });
  const graph: Graph = new Map(
    [...states.values()].map((id) => [id, new Set()]),
  );
  for (const step of steps) {
    const from = states.get(step.from)!;
    const to = states.get(step.to)!;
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

for (const name of CONFIGS) {
  const cfg = await readFile(
    join(MODELS, `UnsentDelivery-${name}.cfg`),
    "utf8",
  );
  const model = await modelGraph(cfg);
  const code = codeGraph(settingOf(cfg));
  const differences = differencesOf(model, code);
  const steps = [...model.values()].reduce((sum, to) => sum + to.size, 0);
  process.stdout.write(
    `${name}: ${model.size} states and ${steps} steps in the model, ${code.size} states in the code, ${differences.length} differences\n`,
  );
  for (const difference of differences.slice(0, 3))
    process.stdout.write(`${difference}\n`);
  if (differences.length > 0 || model.size !== code.size) process.exitCode = 1;
}
