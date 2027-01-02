#!/usr/bin/env node
import type { ShellEvent } from "#/core/shell/machine.ts";
import type { ShellState, Size } from "#/core/shell/state.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { regex } from "@zotlit/config/regex";
import { tlaValue, tlcGraph } from "@zotlit/scripts/tlc-graph";

import { step } from "#/core/shell/machine.ts";
import {
  backPlace,
  hidesHostBars,
  isNeedShown,
  pagePlace,
  shellAt,
} from "#/core/shell/state.ts";

const MODELS = join(import.meta.dirname, "../models");
const CONFIGS = ["design-phone", "design-pane", "design-fold"];

const PLAIN = [{}];
const TOUCH = [{ touch: true }, { touch: false }];
const IN_SIGHT = [{ inSight: true }, { inSight: false }];

const payloadsOf = (
  sizes: readonly Size[],
): Record<ShellEvent["type"], readonly object[]> => ({
  "press-search": PLAIN,
  "open-display": PLAIN,
  "open-pages": PLAIN,
  "press-tools": PLAIN,
  "press-tool-again": PLAIN,
  "open-list": PLAIN,
  "press-obsidian": PLAIN,
  "press-reader-bar": PLAIN,
  "touch-thin-line": PLAIN,
  "tap-paper": TOUCH,
  "tap-control": PLAIN,
  "tap-mark": PLAIN,
  "tap-chosen-words": PLAIN,
  "choose-words": PLAIN,
  "follow-link": [
    {
      link: {
        source: { pageIndex: 0, top: 0, left: 0, zoom: 1 },
        target: { kind: "target", pageIndex: 2, corners: [["edge", "edge"]] },
      },
    },
  ],
  "target-leaves": [{ line: true }, { line: false }],
  "target-returns": PLAIN,
  "read-down": TOUCH,
  "read-up": PLAIN,
  "pick-color": PLAIN,
  "comment-on-words": PLAIN,
  "copy-words": PLAIN,
  "close-strip": PLAIN,
  "start-writing": PLAIN,
  "type-words": PLAIN,
  "end-writing": PLAIN,
  "close-card": PLAIN,
  "delete-mark": IN_SIGHT,
  "close-message": PLAIN,
  "press-undo": PLAIN,
  "close-tool": PLAIN,
  "draw-on-paper": PLAIN,
  "place-note": PLAIN,
  "close-panel": PLAIN,
  "use-result": PLAIN,
  "touch-search-field": PLAIN,
  "go-from-list": PLAIN,
  "choose-row": PLAIN,
  "card-from-row": PLAIN,
  "close-list": PLAIN,
  "pin-list": PLAIN,
  "unpin-list": PLAIN,
  "close-passage": PLAIN,
  "go-back": PLAIN,
  escape: PLAIN,
  resize: [...sizes, null].map((size) => ({ size })),
  "form-follows": PLAIN,
  "go-behind": PLAIN,
  "come-back": PLAIN,
  "host-moved": PLAIN,
  "late-answer": IN_SIGHT,
  "passage-found": [{ told: true }, { told: false }],
  "passage-missing": PLAIN,
  "mark-goes": PLAIN,
  "link-arrives": PLAIN,
  "page-link-arrives": PLAIN,
  "message-ends": PLAIN,
  "tool-goes": PLAIN,
  "card-goes": PLAIN,
  "message-goes": PLAIN,
  "words-go": PLAIN,
  "need-comes": PLAIN,
  "need-goes": PLAIN,
});

const actionOf = (type: string) =>
  type
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");

const eventsOf = (sizes: readonly Size[]) =>
  Object.entries(payloadsOf(sizes)).map(([type, payloads]) => ({
    action: actionOf(type),
    events: payloads.map((payload) => ({ type, ...payload }) as ShellEvent),
  }));

const SIZES = regex("Sizes = (?<sizes>\\{.*})");

type ModelState = Omit<ShellState, "back"> & {
  readonly host: boolean;
  readonly back: NonNullable<ShellState["back"]>["at"] | "none";
};
const inModel = (state: ShellState): ModelState => ({
  ...state,
  back: state.back?.at ?? "none",
  host: hidesHostBars(state),
});

const FIELDS = Object.keys(inModel(shellAt("phone"))) as (keyof ModelState)[];
const idOf = (state: ModelState) => {
  const names = Object.keys(state);
  if (names.length !== FIELDS.length || FIELDS.some((name) => !(name in state)))
    throw new Error(
      `The fields differ. Model: ${names.join()}. Code: ${FIELDS.join()}`,
    );
  return FIELDS.map((name) => state[name]).join("|");
};

const changesOf = (from: string, to: string) => {
  const before = from.split("|");
  const after = to.split("|");
  return FIELDS.flatMap((name, i) =>
    before[i] === after[i] ? [] : [`${name} ${before[i]} -> ${after[i]}`],
  ).join(", ");
};

const edgesOf = (state: ShellState) =>
  JSON.stringify(
    [isNeedShown(state) || null, pagePlace(state), backPlace(state)].map(
      (place) => (place === null ? [] : [place]),
    ),
  );

interface Walk {
  readonly actions: ReadonlySet<string>;
  readonly states: number;
  readonly steps: number;
  readonly difference?: string;
}

async function walk(name: string): Promise<Walk> {
  const cfg = await readFile(join(MODELS, `ReaderShell-${name}.cfg`), "utf8");
  const sizes = tlaValue(SIZES.exec(cfg)!.groups.sizes) as Size[];
  const allEvents = eventsOf(sizes);
  const { states, steps, printed } = await tlcGraph({
    folder: MODELS,
    module: "ReaderShell",
    config: cfg.slice(0, cfg.indexOf("INVARIANTS")),
    read: (variables) => idOf(tlaValue(variables["s"]!) as ModelState),
    print:
      "<<s, IF NeedShown(s) THEN {TRUE} ELSE {}, PagePlaces(s), BackPlaces(s)>>",
  });
  const actions = new Set<string>();
  const model = new Map<string, Set<string>>();
  for (const { from, action, to } of steps) {
    const at = `${states.get(from)} ${action}`;
    const after = states.get(to)!;
    actions.add(action);
    if (after === states.get(from)) continue;
    model.set(at, (model.get(at) ?? new Set()).add(after));
  }
  const edges = new Map(
    printed.map((text) => {
      const [state, ...places] = tlaValue(text) as [ModelState, ...unknown[]];
      return [idOf(state), JSON.stringify(places)];
    }),
  );

  const start = shellAt(sizes.includes("roomy") ? "roomy" : "phone");
  const paths = new Map([[idOf(inModel(start)), ""]]);
  if (states.values().next().value !== idOf(inModel(start)))
    return {
      actions,
      states: 0,
      steps: 0,
      difference: `the start: ${idOf(inModel(start))}`,
    };
  let ends = [start];
  let count = 0;
  while (ends.length > 0) {
    const later: ShellState[] = [];
    for (const state of ends) {
      const from = idOf(inModel(state));
      const path = paths.get(from)!;
      const done = (difference: string) => ({
        actions,
        states: paths.size,
        steps: count,
        difference,
      });
      if (edgesOf(state) !== edges.get(from))
        return done(
          `after${path || " the start"}\n  the edges: the model ${edges.get(from)}, the code ${edgesOf(state)}\n  in ${from}`,
        );
      for (const { action, events } of allEvents) {
        const own = new Map(
          events
            .map((event) => step(state, event).state)
            .map((next) => [idOf(inModel(next)), next]),
        );
        own.delete(from);
        const theirs = model.get(`${from} ${action}`) ?? new Set();
        const differs = [
          ...[...theirs.difference(own)].map((to) => ["model", to] as const),
          ...[...own.keys()]
            .filter((to) => !theirs.has(to))
            .map((to) => ["code", to] as const),
        ];
        if (differs.length > 0)
          return done(
            `after${path || " the start"}\n  ${differs.map(([where, to]) => `${action}, only in the ${where}: ${changesOf(from, to)}`).join("\n  ")}\n  in ${from}`,
          );
        for (const [to, next] of own) {
          count++;
          if (paths.has(to)) continue;
          paths.set(to, `${path} ${action}`);
          later.push(next);
        }
      }
    }
    ends = later;
  }
  return {
    actions,
    states: paths.size,
    steps: count,
    difference:
      paths.size === states.size
        ? undefined
        : `the model has ${states.size} states`,
  };
}

const events = new Set(eventsOf([]).map(({ action }) => action));
const actions = new Set<string>();
for (const name of CONFIGS) {
  const { actions: walked, states, steps, difference } = await walk(name);
  for (const action of walked) actions.add(action);
  process.stdout.write(
    `${name}: ${states} states and ${steps} steps are the same${difference === undefined ? "" : `, then a difference ${difference}`}\n`,
  );
  if (difference !== undefined) process.exitCode = 1;
}
for (const [what, names] of [
  ["an action with no event of the code", actions.difference(events)],
  ["an event with no step of the model", events.difference(actions)],
] as const) {
  if (names.size === 0) continue;
  process.stdout.write(`${what}: ${[...names].join(", ")}\n`);
  process.exitCode = 1;
}
