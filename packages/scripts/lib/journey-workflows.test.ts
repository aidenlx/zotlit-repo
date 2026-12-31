import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { dynamicRegExp, regex } from "@zotlit/config/regex";

import { getWorkspaceRoot } from "./package-roots.ts";

const root = await getWorkspaceRoot(import.meta.dirname);
const read = (path: string) => readFileSync(join(root, path), "utf8");

type Files = Readonly<Record<string, string>>;
interface Runner {
  defaults?: { run?: { "working-directory"?: string } };
}
interface Step {
  run?: string;
  uses?: string;
  "working-directory"?: string;
}
interface Workflow extends Runner {
  name?: string;
  on: string | string[] | Record<string, unknown>;
  jobs: Record<string, Runner & { uses?: string; steps?: Step[] }>;
}
interface Action {
  runs: { steps?: Step[] };
}

const GITHUB: Files = Object.fromEntries(
  globSync(".github/{workflows/*,actions/*/action}.{yml,yaml}", {
    cwd: root,
  }).map((path) => [path, read(path)]),
);
const PULL_REQUEST_EVENTS = [
  "pull_request",
  "pull_request_target",
  "merge_group",
];

const scriptsOf = (path: string) =>
  Object.entries(
    (JSON.parse(read(path)) as { scripts: Record<string, string> }).scripts,
  );
const MISE_TASK = regex(
  '^\\[tasks\\."?([\\w:-]+)"?\\]\n(?:\\w+ = .*\n)*?run = "(.*)"$',
  "gm",
);

function journeyCommandPattern(): RegExp {
  const oneOf = (names: readonly string[]) =>
    `(?:${names.map((name) => RegExp.escape(name)).join("|")})(?![\\w:-])`;
  const suites = scriptsOf("packages/e2e/package.json")
    .filter(
      ([, command]) =>
        command.includes("vitest run") &&
        !command.includes("vitest.unit.config.ts"),
    )
    .map(([name]) => name);
  const commands = [
    ...scriptsOf("package.json"),
    ...read("mise.toml")
      .matchAll(MISE_TASK)
      .map(([, name = "", command = ""]) => [name, command] as const),
  ];
  const pattern = (names: readonly string[]) =>
    dynamicRegExp(
      "the names come from package.json and mise.toml",
      [
        "\\b(?:run-container|linux-test|verify-performance|walk/host)\\.ts\\b",
        "\\bpackages/e2e/vitest\\.(?!unit\\.)[\\w.-]*config\\.ts\\b",
        `(?:@zotlit|packages)/e2e["']?\\s+(?:run\\s+)?${oneOf(suites)}`,
        `(?:@zotlit|packages)/e2e["']?\\s+exec\\s+vitest\\b(?!.*vitest\\.unit\\.)`,
        "\\bturbo\\s+run\\s+(?:.*\\s)?e2e(?![\\w:-])",
        "\\bverify(?:\\.ts)?\\s(?:.*\\s)?--release\\b",
        ...(names.length > 0
          ? [
              `\\b(?:pnpm|mise\\s+run)\\s+(?:-\\S+\\s+)*(?:run\\s+)?${oneOf(names)}`,
            ]
          : []),
      ].join("|"),
    );
  let names: string[] = [];
  for (;;) {
    const known = pattern(names);
    const found = commands
      .filter(([, command]) => known.test(command))
      .map(([name]) => name);
    if (found.length === names.length) return known;
    names = found;
  }
}
const JOURNEY_COMMAND = journeyCommandPattern();

const folderOf = (...runners: Runner[]) =>
  runners
    .map((runner) => runner.defaults?.run?.["working-directory"])
    .find(Boolean);

function stepCommands(files: Files, step: Step, folder?: string): string[] {
  if (step.uses?.startsWith("./")) {
    const { runs } = parse(
      files[`${step.uses.slice(2)}/action.yml`]!,
    ) as Action;
    return (runs.steps ?? []).flatMap((inner) => stepCommands(files, inner));
  }
  const inE2e = (step["working-directory"] ?? folder)?.includes("packages/e2e");
  return (step.run ?? "")
    .replaceAll("\\\n", " ")
    .replaceAll(/\bpnpm\s/g, inE2e ? "pnpm --filter @zotlit/e2e " : "$&")
    .split("\n");
}

function workflowCommands(files: Files, path: string): string[] {
  const workflow = parse(files[path]!) as Workflow;
  return Object.values(workflow.jobs).flatMap((job) =>
    job.uses?.startsWith("./")
      ? workflowCommands(files, job.uses.slice(2))
      : (job.steps ?? []).flatMap((step) =>
          stepCommands(files, step, folderOf(job, workflow)),
        ),
  );
}

function journeyProblems(files: Files): string[] {
  return Object.keys(files)
    .filter((path) => path.startsWith(".github/workflows/"))
    .flatMap((path) => {
      const { name = "", on } = parse(files[path]!) as Workflow;
      const events =
        typeof on === "string"
          ? [on]
          : Array.isArray(on)
            ? on
            : Object.keys(on);
      const pullRequest = events.filter((event) =>
        PULL_REQUEST_EVENTS.includes(event),
      );
      const journeys =
        pullRequest.length > 0
          ? workflowCommands(files, path).filter((line) =>
              JOURNEY_COMMAND.test(line),
            )
          : [];
      const others = /nightly/i.test(`${path} ${name}`)
        ? events.filter((event) => event !== "workflow_dispatch")
        : [];
      return [
        ...journeys.map(
          (line) =>
            `${path} starts on ${pullRequest.join(", ")} and runs a journey: ${line.trim()}. The CI of a pull request runs no journey. Remove the command, and run the one journey that the change updates on your machine: pnpm e2e --project=desktop src/<file>.e2e.ts -t "<case>".`,
        ),
        ...others.map(
          (event) =>
            `${path} is a nightly and starts on ${event}. A nightly runs for no pull request and on no schedule: leave only workflow_dispatch in its triggers, and start it with gh workflow run. For a pull request, run the one journey that the change updates on your machine: pnpm e2e --project=desktop src/<file>.e2e.ts -t "<case>".`,
        ),
      ];
    });
}

const PLANTED = ".github/workflows/planted.yml";
const planted = (on: Workflow["on"], step: Step, runner: Runner = {}) => ({
  [PLANTED]: JSON.stringify({
    on,
    jobs: { check: { ...runner, steps: [step] } },
  }),
});

describe("the journeys in the workflows", () => {
  it("run in no workflow of a pull request, and each nightly starts only by hand", () => {
    expect(journeyProblems(GITHUB)).toEqual([]);
  });

  it.each<[Workflow["on"]]>([
    ["pull_request"],
    [["push", "pull_request_target"]],
    [{ merge_group: null }],
  ])("are refused in a workflow that starts on %j", (on) => {
    expect(journeyProblems(planted(on, { run: "pnpm e2e" }))).toEqual([
      expect.stringContaining("The CI of a pull request runs no journey."),
    ]);
  });

  it.each([
    "pnpm e2e --project=desktop src/reader.e2e.ts",
    "pnpm --silent run e2e:query",
    "timeout 35m pnpm e2e:mobile",
    "pnpm e2e:performance",
    "pnpm test:linux packages/db",
    "node packages/e2e/src/run-container.ts",
    "pnpm --filter @zotlit/e2e ios-reader",
    "pnpm --filter @zotlit/e2e exec vitest run --project=desktop",
    "pnpm exec vitest run --config packages/e2e/vitest.config.ts",
    "pnpm exec vitest run --config packages/e2e/vitest.mobile.config.ts",
    "pnpm exec turbo run e2e --filter=@zotlit/e2e",
    "mise run e2e:repeat 3 src/reader.e2e.ts",
    "mise run walk start",
    "pnpm verify \\\n  --release",
  ])("are found in the command %j", (run) => {
    expect(journeyProblems(planted("pull_request", { run }))).toHaveLength(1);
  });

  it("are found in the folder of packages/e2e and behind a local workflow or action", () => {
    const folder = { "working-directory": "packages/e2e" };
    expect(
      journeyProblems(
        planted(
          "pull_request",
          { run: "pnpm exec vitest run" },
          { defaults: { run: folder } },
        ),
      ),
    ).toHaveLength(1);
    expect(
      journeyProblems({
        ...planted("pull_request", { uses: "./.github/actions/journey" }),
        ".github/actions/journey/action.yml": JSON.stringify({
          runs: { steps: [{ run: "pnpm e2e" }] },
        }),
      }),
    ).toHaveLength(1);
    expect(
      journeyProblems({
        ...planted("workflow_call", { run: "pnpm e2e" }),
        ".github/workflows/caller.yml": JSON.stringify({
          on: "pull_request",
          jobs: { e2e: { uses: `./${PLANTED}` } },
        }),
      }),
    ).toHaveLength(1);
  });

  it.each([
    "pnpm --filter @zotlit/e2e test",
    "pnpm exec turbo run test --filter=@zotlit/e2e",
    "pnpm --filter @zotlit/e2e exec vitest run --config vitest.unit.config.ts",
    "pnpm exec vitest run --config packages/e2e/vitest.unit.config.ts",
    "pnpm e2e:gc",
    "pnpm verify --pr --all",
  ])("leave %j alone, which starts no journey", (run) => {
    expect(journeyProblems(planted("pull_request", { run }))).toEqual([]);
  });

  it("are refused in a nightly that starts on more than workflow_dispatch", () => {
    const nightly = (on: Workflow["on"]) =>
      journeyProblems({
        [PLANTED]: JSON.stringify({ name: "Nightly Test Run", on, jobs: {} }),
      });
    expect(nightly("workflow_dispatch")).toEqual([]);
    expect(nightly(["workflow_dispatch", "pull_request"])).toEqual([
      expect.stringContaining("starts on pull_request"),
    ]);
    expect(nightly({ workflow_dispatch: null, schedule: [] })).toEqual([
      expect.stringContaining("starts on schedule"),
    ]);
  });
});
