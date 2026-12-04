import { realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { Argv } from "yargs";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  acquireDesktopSlotOrExit,
  EXIT_ADMISSION_BLOCKED,
  SILENCE_LIMIT_MS,
} from "@zotlit/scripts/desktop-slot";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import type { BundleInfo } from "./bundles.ts";
import {
  BUILD_STEPS,
  buildBundle,
  copyBundle,
  readBundle,
  resolveWorktree,
  StepError,
} from "./bundles.ts";
import type { Theme } from "./capture.ts";
import { captureScenes, THEMES } from "./capture.ts";
import type { DiffOptions } from "./diff.ts";
import { DIFF_DEFAULTS, diffCaptures } from "./diff.ts";
import { serveInstance } from "./explore.ts";
import type { FixtureIdentity } from "./fixture.ts";
import { buildUiFixture, readFixture } from "./fixture.ts";
import { startInstance } from "./instance.ts";
import {
  CLOCK,
  DIRS,
  EXIT,
  OFFLINE_ZOTERO_PORT,
  OUT_ROOT,
  WINDOW,
} from "./paths.ts";
import { SCENES } from "./scenes.ts";

const repo = await getWorkspaceRoot(import.meta.dirname);
const logFile = join(
  DIRS.logs,
  `${Temporal.Now.instant().toString().replaceAll(":", "-")}.log`,
);
const say = (message: string): void => console.error(message);
const io = { log: logFile, say };

function sceneList(): string {
  return SCENES.map((group) =>
    [
      `${group.id}: ${group.title}`,
      ...group.steps.map((step, i) => `  ${i + 1}. ${step}`),
      ...Object.entries(group.captures).map(
        ([name, what]) => `  - ${group.id}.${name}: ${what}`,
      ),
    ].join("\n"),
  ).join("\n\n");
}

const reference = [
  "Compares the plugin UI of two builds. Each side runs in a separate desktop",
  "Obsidian (launchInstance of packages/e2e/src/startup-instance.ts, own HOME,",
  "user data and CDP port) on a copy of one shared Fixture vault, and captures",
  `every scene in ${THEMES.join(" and ")}: a ${WINDOW.width}x${WINDOW.height} screenshot at DPR 1 and the`,
  "computed styles of each element under .zt-root and of each overlay, keyed",
  "by a class-free DOM path, so a class rename alone shows no difference.",
  "",
  "Common use, from the repo root:",
  "  pnpm ui-diff <base>          base = a git ref or a worktree path; the",
  "                               head is this worktree",
  "  pnpm ui-diff <base> <head>",
  "It builds both sides (a base equal to the head is built once), builds the",
  "Fixture, takes the Desktop Slot, captures base and head, and prints the diff.",
  "A ref is checked out once to .scratch/ui-diff/worktrees/<sha> with",
  "pnpm install; remove it with git worktree remove <path>.",
  "",
  "Build steps, run in each worktree (they also copy the bundles into that",
  "worktree's Development Vault):",
  ...BUILD_STEPS.map((step) => `  ${step}`),
  "",
  `Clock: every page and Worker runs on a clock that starts at ${CLOCK} when`,
  "the window loads, in time zone UTC, and the vault files carry a time one",
  "hour before it, so relative dates are the same on any day.",
  `The plugin meets no Zotero: the Fixture points it at port ${OFFLINE_ZOTERO_PORT}, where the`,
  "tool listens and closes each connection.",
  "",
  "Diff: a pixel differs when a channel differs by more than --px; a scene",
  "differs on its pixels when more than --floor pixels differ, the level",
  "below which two captures of one build differ from GPU dithering. Style,",
  "text, attribute and layout-box changes always count. Screenshots hide the",
  "text cursor and the wavy underline of editor problems, whose pixels vary",
  "between captures; the computed styles still hold the underline.",
  "",
  `Output: ${OUT_ROOT}`,
  "  bundles/<label>, fixture/, captures/<name>, diffs/<a>__<b>/report.txt",
  "  and a mask PNG per differing scene, logs/<time>.log",
  "",
  "Exit codes:",
  `  ${EXIT.same} no difference, ${EXIT.differ} the captures differ, ${EXIT.usage} usage error,`,
  `  ${EXIT.incomparable} not comparable (other Obsidian, Fixture, clock, or a scene not captured),`,
  `  ${EXIT.failed} a step failed (its log path is printed), ${EXIT_ADMISSION_BLOCKED} blocked at Desktop Slot admission`,
  "",
  "Scene groups (ui-diff scenes prints their steps):",
  ...SCENES.map((group) => `  ${group.id}: ${group.title}`),
].join("\n");

const diffOptions = <T>(y: Argv<T>) =>
  y
    .option("scene", {
      type: "string",
      describe: "compare only scenes whose key starts with this",
    })
    .option("all", {
      type: "boolean",
      default: false,
      describe: "list every changed element",
    })
    .option("geometry", {
      type: "boolean",
      default: false,
      describe: "list layout-box changes",
    })
    .option("max", {
      type: "number",
      default: DIFF_DEFAULTS.max,
      describe: "elements listed per change",
    })
    .option("px", {
      type: "number",
      default: DIFF_DEFAULTS.px,
      describe: "largest channel delta that still counts as equal",
    })
    .option("floor", {
      type: "number",
      default: DIFF_DEFAULTS.floor,
      describe: "differing pixels a scene may have and still count as equal",
    })
    .option("force", {
      type: "boolean",
      default: false,
      describe: "compare captures that are not comparable",
    });

const captureOptions = <T>(y: Argv<T>) =>
  y
    .option("group", {
      type: "string",
      describe:
        "comma-separated scene groups; replaces only those scenes in the output",
    })
    .option("theme", {
      type: "string",
      choices: THEMES,
      describe: "capture one theme; replaces only its scenes in the output",
    });

const groupsOf = (value: string | undefined) =>
  value?.split(",").filter(Boolean);
const themesOf = (value: string | undefined): readonly Theme[] | undefined =>
  value ? [value as Theme] : undefined;

async function fixture(reuse: boolean): Promise<FixtureIdentity> {
  const found = reuse ? await readFixture() : undefined;
  if (found) return found;
  say("build the Fixture");
  return buildUiFixture();
}

async function requireFixture(): Promise<FixtureIdentity> {
  const found = await readFixture();
  if (!found) throw new Error("no Fixture yet: run ui-diff fixture first");
  return found;
}

async function captureOne({
  bundle,
  out,
  identity,
  pick,
}: {
  bundle: BundleInfo;
  out: string;
  identity: FixtureIdentity;
  pick?: { groups?: readonly string[]; themes?: readonly Theme[] };
}): Promise<string[]> {
  say(`capture ${bundle.label} -> ${out}`);
  await using run = await startInstance({
    bundleDir: join(DIRS.bundles, bundle.label),
    name: `capture-${bundle.label}`,
    log: (message) => say(`  [instance] ${message}`),
  });
  const failures = await captureScenes(run, {
    out,
    bundle,
    fixture: identity,
    say,
    ...pick,
  });
  return failures;
}

function holdSlot(command: string) {
  return acquireDesktopSlotOrExit({
    cwd: repo,
    command,
    silenceMs: SILENCE_LIMIT_MS.e2e,
  });
}

const outDir = (name: string) =>
  isAbsolute(name) ? name : join(DIRS.captures, name);

function printDiff(lines: readonly string[]): void {
  console.log(lines.join("\n"));
}

function failCaptures(failures: readonly string[]): never {
  say(
    `FAILED: ${failures.length} captures not reached:\n  ${failures.join("\n  ")}`,
  );
  process.exit(EXIT.failed);
}

function diffArgs(argv: DiffOptions): DiffOptions {
  const { scene, all, geometry, max, px, floor, force } = argv;
  return { scene, all, geometry, max, px, floor, force };
}

function report(error: unknown): void {
  say(
    error instanceof StepError
      ? `FAILED: ${error.message}\nlog: ${error.log}`
      : `FAILED: ${(error as Error).stack ?? String(error)}`,
  );
  process.exitCode = EXIT.failed;
}

function guarded<A>(handler: (argv: A) => Promise<void> | void) {
  return async (argv: A): Promise<void> => {
    try {
      await handler(argv);
    } catch (error) {
      report(error);
    }
  };
}

async function main(): Promise<void> {
  await yargs(hideBin(process.argv))
    .scriptName("ui-diff")
    .usage(
      "$0 <base> [head]: compare the plugin UI of two builds, scene by scene, in light and dark",
    )
    .command(
      "$0 <base> [head]",
      "build both sides, capture both, print the diff",
      (y) =>
        diffOptions(y)
          .positional("base", {
            type: "string",
            demandOption: true,
            describe: "git ref or worktree path",
          })
          .positional("head", {
            type: "string",
            describe: "git ref or worktree path; default this worktree",
          })
          .option("build", {
            type: "boolean",
            default: true,
            describe:
              "run the build steps; --no-build snapshots the dist-dev folders as they are",
          })
          .option("reuse-fixture", {
            type: "boolean",
            default: false,
            describe: "keep the Fixture of an earlier run",
          }),
      guarded(async (argv) => {
        const base = await resolveWorktree(argv.base, repo, io);
        const head = argv.head
          ? await resolveWorktree(argv.head, repo, io)
          : await realpath(repo);
        const build = { build: argv.build, log: logFile, say };
        const headBundle = await buildBundle("head", head, build);
        if (base === head) await copyBundle("head", "base");
        else await buildBundle("base", base, build);
        const baseBundle = await readBundle("base");
        const identity = await fixture(argv.reuseFixture);
        {
          using _slot = await holdSlot("ui-diff");
          const failures = [
            ...(await captureOne({
              bundle: baseBundle,
              out: outDir("base"),
              identity,
            })),
            ...(await captureOne({
              bundle: headBundle,
              out: outDir("head"),
              identity,
            })),
          ];
          if (failures.length > 0) failCaptures(failures);
        }
        const result = await diffCaptures(
          outDir("base"),
          outDir("head"),
          diffArgs(argv),
        );
        printDiff(result.lines);
        process.exitCode = result.exitCode;
      }),
    )
    .command(
      "build <label> <worktree>",
      "build a worktree's dev bundles and snapshot them to bundles/<label>",
      (y) =>
        y
          .positional("label", { type: "string", demandOption: true })
          .positional("worktree", {
            type: "string",
            demandOption: true,
            describe: "git ref or worktree path",
          })
          .option("build", {
            type: "boolean",
            default: true,
            describe: "--no-build snapshots the dist-dev folders as they are",
          }),
      guarded(async (argv) => {
        const worktree = await resolveWorktree(argv.worktree, repo, io);
        const info = await buildBundle(argv.label, worktree, {
          build: argv.build,
          log: logFile,
          say,
        });
        console.log(
          `bundle ${info.label}: ${info.head.slice(0, 9)}${info.dirty ? "+dirty" : ""} from ${info.worktree}`,
        );
      }),
    )
    .command(
      "fixture",
      "build the Fixture that every capture reads",
      (y) => y,
      guarded(async () => {
        const identity = await buildUiFixture();
        console.log(
          `fixture ${identity.vaultCase}/${identity.scopeCase}: database ${identity.sqliteSha256}`,
        );
      }),
    )
    .command(
      "capture",
      "capture the scenes of one bundle",
      (y) =>
        captureOptions(y)
          .option("bundle", {
            type: "string",
            demandOption: true,
            describe: "a label under bundles/",
          })
          .option("out", {
            type: "string",
            demandOption: true,
            describe: "a name under captures/, or an absolute path",
          }),
      guarded(async (argv) => {
        const identity = await requireFixture();
        const bundle = await readBundle(argv.bundle);
        const out = outDir(argv.out);
        using _slot = await holdSlot("ui-diff capture");
        const failures = await captureOne({
          bundle,
          out,
          identity,
          pick: { groups: groupsOf(argv.group), themes: themesOf(argv.theme) },
        });
        if (failures.length > 0) failCaptures(failures);
        console.log(`captured ${bundle.label} to ${out}`);
      }),
    )
    .command(
      "diff <a> <b>",
      "compare two captures; A is the base",
      (y) =>
        diffOptions(y)
          .positional("a", { type: "string", demandOption: true })
          .positional("b", { type: "string", demandOption: true }),
      guarded(async (argv) => {
        const result = await diffCaptures(
          outDir(argv.a),
          outDir(argv.b),
          diffArgs(argv),
        );
        printDiff(result.lines);
        process.exitCode = result.exitCode;
      }),
    )
    .command(
      "scenes",
      "print each scene group with its steps and captures",
      (y) => y,
      () => console.log(sceneList()),
    )
    .command(
      "explore <bundle>",
      "start an instance of one bundle and serve it over local HTTP, to write a scene",
      (y) => y.positional("bundle", { type: "string", demandOption: true }),
      guarded(async (argv) => {
        await requireFixture();
        using _slot = await holdSlot("ui-diff explore");
        await using run = await startInstance({
          bundleDir: join(DIRS.bundles, argv.bundle),
          name: `explore-${argv.bundle}`,
          log: (message) => say(`[instance] ${message}`),
        });
        await serveInstance(run, (port) =>
          console.log(
            [
              `port ${port}`,
              `  curl -s --data-binary '<js expression>' http://127.0.0.1:${port}/eval`,
              `  curl -s --data-binary '<async body using driver>' http://127.0.0.1:${port}/run`,
              `  curl -s -o shot.png http://127.0.0.1:${port}/shot`,
              `  curl -s http://127.0.0.1:${port}/quit`,
            ].join("\n"),
          ),
        );
      }),
    )
    .epilogue(reference)
    .strict()
    .demandCommand(1)
    .version(false)
    .wrap(null)
    .fail((message, error, y) => {
      if (error != null) throw error;
      y.showHelp();
      say(`\n${message}`);
      process.exit(EXIT.usage);
    })
    .parseAsync();
}

await main();
