import {
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { CallExpression, Expression, Super } from "oxc-parser";
import { parseSync, Visitor } from "oxc-parser";

import { regex } from "@zotlit/config/regex";

export const SIMULATED_DOM_BASELINE =
  "packages/scripts/lib/simulated-dom-baseline";

const primitivePackages = ["packages/ui/", "packages/obsidian-kit/"];

/** The pattern of Vitest, which reads the text of the file and not only its comments. */
const environmentDirective = regex(
  "@(?:vitest|jest)-environment\\s+([\\w-]+)\\b",
);

const caseNames = new Set(["it", "test"]);
const suiteNames = new Set(["describe", "suite"]);
const caseModifiers = new Set([
  "concurrent",
  "each",
  "effect",
  "fails",
  "flakyTest",
  "for",
  "live",
  "only",
  "prop",
  "runIf",
  "scoped",
  "scopedLive",
  "sequential",
  "skip",
  "skipIf",
  "todo",
]);
const caseReturningModifiers = new Set(["each", "for", "runIf", "skipIf"]);
const pollCalls = new Set(["waitFor", "waitUntil"]);

export interface VitestProject {
  environment?: string;
  files: readonly string[];
}

export interface TestUse {
  cases: number;
  polls: number;
}

export type SimulatedDomCounts = Record<keyof TestUse, Record<string, number>>;

export function testEnvironment(
  source: string,
  projects: readonly VitestProject[],
): string {
  const directive = environmentDirective.exec(source)?.[1];
  if (directive !== undefined) return directive;
  return (
    projects
      .map(({ environment = "node" }) => environment)
      .find((environment) => environment !== "node") ?? "node"
  );
}

function memberName(node: Expression | Super): string | undefined {
  if (node.type !== "MemberExpression") return undefined;
  if (!node.computed && node.property.type === "Identifier")
    return node.property.name;
  return node.property.type === "Literal"
    ? String(node.property.value)
    : undefined;
}

export function countTestUse(file: string, source: string): TestUse {
  const use: TestUse = { cases: 0, polls: 0 };
  const names = new Set(caseNames);
  const constants = new Map<string, Expression>();
  const inner = new Set<unknown>();
  const repeats = [1];
  const repeat = (rows: number) => repeats.push(repeats.at(-1)! * rows);

  function tableRows(table: CallExpression["arguments"][number] | undefined) {
    let at = table?.type === "Identifier" ? constants.get(table.name) : table;
    while (
      at?.type === "TSAsExpression" ||
      at?.type === "TSSatisfiesExpression"
    )
      at = at.expression;
    return at?.type === "ArrayExpression" ? at.elements.length : 1;
  }

  function declaredRows(
    call: CallExpression,
    roots: ReadonlySet<string>,
  ): number | undefined {
    if (caseReturningModifiers.has(memberName(call.callee) ?? ""))
      return undefined;
    let rows = 1;
    let at: Expression | Super = call.callee;
    for (;;) {
      if (at.type === "Identifier")
        return roots.has(at.name) ? rows : undefined;
      if (at.type === "MemberExpression") {
        if (!caseModifiers.has(memberName(at) ?? "")) return undefined;
        at = at.object;
      } else if (at.type === "CallExpression") {
        inner.add(at);
        const table = memberName(at.callee);
        if (table === "each" || table === "for")
          rows = tableRows(at.arguments[0]);
        at = at.callee;
      } else if (at.type === "TaggedTemplateExpression") at = at.tag;
      else return undefined;
    }
  }

  new Visitor({
    ImportSpecifier({ imported, local }) {
      if (imported.type === "Identifier" && caseNames.has(imported.name))
        names.add(local.name);
    },
    VariableDeclarator({ id, init }) {
      if (id.type === "Identifier" && init) constants.set(id.name, init);
    },
    ForOfStatement({ right }) {
      repeat(tableRows(right));
    },
    "ForOfStatement:exit"() {
      repeats.pop();
    },
    "CallExpression:exit"() {
      repeats.pop();
    },
    CallExpression(call) {
      if (!inner.has(call))
        use.cases += (declaredRows(call, names) ?? 0) * repeats.at(-1)!;
      repeat(declaredRows(call, suiteNames) ?? 1);
      const { callee } = call;
      const name =
        callee.type === "Identifier" ? callee.name : memberName(callee);
      if (
        pollCalls.has(name ?? "") ||
        (name === "poll" &&
          callee.type === "MemberExpression" &&
          callee.object.type === "Identifier" &&
          callee.object.name === "expect")
      )
        use.polls += 1;
    },
  }).visit(parseSync(file, source).program);
  return use;
}

export function simulatedDomCounts(
  uses: ReadonlyMap<string, TestUse>,
): SimulatedDomCounts {
  const counts: SimulatedDomCounts = { cases: {}, polls: {} };
  for (const [file, { cases, polls }] of uses) {
    if (!primitivePackages.some((folder) => file.startsWith(folder)))
      counts.cases[file] = cases;
    if (polls > 0) counts.polls[file] = polls;
  }
  return counts;
}

const LOWER = "pnpm lint:test-gates --lower-baseline";
const fixes: Record<keyof TestUse, string> = {
  cases: `Test the choice of the view in Node, through the typed value of the function or store below it, and prove what only the running app does in a journey (policies/ui-testing.md). Only a test of a DOM-output transform takes a new number, by hand in the file of its workspace in ${SIMULATED_DOM_BASELINE}, and the pull request names the transform.`,
  polls:
    "Await the completion signal of the operation, or prove the behaviour in the running app (policies/test-timing.md, policies/ui-testing.md).",
};
const nouns: Record<keyof TestUse, string> = {
  cases: "test cases",
  polls: "polling waits",
};

export function simulatedDomErrors(
  now: SimulatedDomCounts,
  baseline: SimulatedDomCounts,
): string[] {
  return (["cases", "polls"] as const).flatMap((kind) => {
    const present = now[kind];
    const allowed = baseline[kind];
    const raised = Object.entries(present)
      .filter(([file, count]) => count > (allowed[file] ?? -1))
      .map(
        ([file, count]) =>
          `${file}: ${nouns[kind]} in a simulated DOM: ${count}, and the baseline ${allowed[file] === undefined ? "does not list this file" : `allows ${allowed[file]}`}. ${fixes[kind]}`,
      );
    const stale = Object.entries(allowed)
      .filter(([file, count]) => (present[file] ?? -1) < count)
      .map(
        ([file, count]) =>
          `${file}: ${nouns[kind]} in a simulated DOM: ${present[file] ?? "none"}, and the baseline still allows ${count}. Run ${LOWER}.`,
      );
    return [...raised, ...stale];
  });
}

export function lowerSimulatedDomBaseline(
  now: SimulatedDomCounts,
  baseline: SimulatedDomCounts,
): SimulatedDomCounts {
  const lower = (kind: keyof TestUse) =>
    Object.fromEntries(
      Object.entries(baseline[kind]).flatMap(([file, count]) => {
        const present = now[kind][file];
        return present === undefined ? [] : [[file, Math.min(present, count)]];
      }),
    );
  return { cases: lower("cases"), polls: lower("polls") };
}

/** Each workspace has its own file, so pull requests of two workspaces change no line beside each other. A workspace without entries has no file. */
export function readSimulatedDomBaseline(folder: string): SimulatedDomCounts {
  const baseline: SimulatedDomCounts = { cases: {}, polls: {} };
  for (const file of globSync("*/*.json", { cwd: folder })) {
    const { cases, polls } = JSON.parse(
      readFileSync(join(folder, file), "utf8"),
    ) as SimulatedDomCounts;
    Object.assign(baseline.cases, cases);
    Object.assign(baseline.polls, polls);
  }
  return baseline;
}

export function writeSimulatedDomBaseline(
  folder: string,
  baseline: SimulatedDomCounts,
): void {
  const workspaces = new Map<string, SimulatedDomCounts>();
  for (const kind of ["cases", "polls"] as const)
    for (const file of Object.keys(baseline[kind]).sort()) {
      const workspace = file.split("/").slice(0, 2).join("/");
      const own = workspaces.get(workspace) ?? { cases: {}, polls: {} };
      own[kind][file] = baseline[kind][file]!;
      workspaces.set(workspace, own);
    }
  rmSync(folder, { recursive: true, force: true });
  for (const [workspace, own] of workspaces) {
    const file = join(folder, `${workspace}.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(own, null, 2)}\n`);
  }
}
