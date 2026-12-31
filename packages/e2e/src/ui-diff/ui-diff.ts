import { realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { Argv } from "yargs";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { EXIT_ADMISSION_BLOCKED } from "@zotlit/scripts/desktop-slot";
import { refuseAgentOnHost } from "@zotlit/scripts/host-obsidian";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import {
  buildBundle,
  copyBundle,
  readBundle,
  resolveWorktree,
  StepError,
} from "./bundles.ts";
import { THEMES } from "./capture-folder.ts";
import type { DiffOptions } from "./diff.ts";
import { DIFF_DEFAULTS, diffCaptures } from "./diff.ts";
import { serveInstance } from "./explore.ts";
import { buildUiFixture } from "./fixture.ts";
import { startInstance } from "./instance.ts";
import { obsidianTarget, requireFixture } from "./obsidian-target.ts";
import {
  CLOCK,
  DIRS,
  EXIT,
  OBSIDIAN_DIRS,
  OFFLINE_ZOTERO_PORT,
  OUT_ROOT,
  WINDOW,
} from "./paths.ts";
import { SCENES } from "./scenes.ts";
import type { CaptureOptions, Target } from "./target.ts";
import { zoteroTarget } from "./zotero-target.ts";

const TARGETS = { obsidian: obsidianTarget, zotero: zoteroTarget } as const;

const repo = await getWorkspaceRoot(import.meta.dirname);
const logFile = join(
  DIRS.logs,
  `${Temporal.Now.instant().toString().replaceAll(":", "-")}.log`,
);
const say = (message: string): void => console.error(message);
const io = { log: logFile, say };

const buildStepLines = ({ buildSteps }: Target) =>
  buildSteps.map((step) => `    ${step}`);

const reference = [
  "Compares the UI of two builds, scene by scene, in light and dark. A capture",
  "of a scene is a screenshot and the computed styles of each element, keyed by",
  "a class-free DOM path, so a class rename alone shows no difference.",
  "",
  "Common use, from the repo root:",
  "  pnpm ui-diff <base>          base = a git ref or a worktree path; the",
  "                               head is this worktree",
  "  pnpm ui-diff <base> <head>",
  "It builds both sides (a base equal to the head is built once), captures base",
  "and head, and prints the diff.",
  "A ref is checked out once to .scratch/ui-diff/worktrees/<sha> with",
  "pnpm install; remove it with git worktree remove <path>.",
  "",
  "--target obsidian (default): the plugin UI",
  "  Each side runs in a separate desktop Obsidian (launchInstance of",
  "  packages/e2e/src/startup-instance.ts, own HOME, user data and CDP port) on",
  "  a copy of one shared Fixture vault. It takes the Desktop Slot. A capture is",
  `  ${WINDOW.width}x${WINDOW.height} at DPR 1, with the elements under .zt-root and .zpr-root and each overlay.`,
  "  The settings modal of Obsidian takes 85% of the window height and is centered.",
  "  A window height that is a multiple of 40 keeps its edges on whole pixels; on a",
  "  half pixel, equal builds can differ in the pixels of its scrolling pane.",
  `  Clock: every page and Worker runs on a clock that starts at ${CLOCK}`,
  "  when the window loads, in time zone UTC, and the vault files carry a time",
  "  one hour before it, so relative dates are the same on any day.",
  `  The plugin meets no Zotero: the Fixture points it at port ${OFFLINE_ZOTERO_PORT}, where`,
  "  the tool listens and closes each connection.",
  "  Screenshots hide the text cursor and the wavy underline of editor problems,",
  "  whose pixels vary between captures; the computed styles still hold the",
  "  underline.",
  "  Build steps, run in each worktree (they also copy the bundles into that",
  "  worktree's Development Vault):",
  ...buildStepLines(obsidianTarget),
  "",
  "--target zotero: the ZotLit settings pane in Zotero",
  "  Each side runs in a separate headless Zotero on an empty profile and shows",
  "  no window. Each scene of apps/zotero/src/prefs/pane/scenes.tsx is drawn with",
  "  fixed values in the settings window. The scenes come from the source of each",
  "  side, so a new scene shows as only in B. ZOTLIT_PAIRED_ZOTERO=10 and",
  "  ZOTERO_APP choose the version of Zotero.",
  "  Build steps, run in each worktree:",
  ...buildStepLines(zoteroTarget),
  "",
  "Diff: a pixel differs when a channel differs by more than --px; a scene",
  "differs on its pixels when more than --floor pixels differ, the level",
  "below which two captures of one build differ from GPU dithering. Style,",
  "text, attribute and layout-box changes always count.",
  "",
  `Output: ${OUT_ROOT} (its zotero folder for --target zotero)`,
  "  bundles/<label>, fixture/, captures/<name>, diffs/<a>__<b>/report.txt",
  "  and a mask PNG per differing scene, logs/<time>.log",
  "",
  "Exit codes:",
  `  ${EXIT.same} no difference, ${EXIT.differ} the captures differ, ${EXIT.usage} usage error,`,
  `  ${EXIT.incomparable} not comparable (other app version, Fixture, clock, or a scene not captured),`,
  `  ${EXIT.failed} a step failed (its log path is printed), ${EXIT_ADMISSION_BLOCKED} blocked at Desktop Slot or Memory Gate admission`,
  "",
  "Scene groups of the plugin UI (ui-diff scenes prints their steps):",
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
      describe: `differing pixels a scene may have and still count as equal; default ${Object.entries(
        TARGETS,
      )
        .map(([name, { floor }]) => `${floor} for ${name}`)
        .join(", ")}`,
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

const targetOf = (argv: { target: keyof typeof TARGETS }): Target =>
  TARGETS[argv.target];

const outDir = ({ dirs }: Target, name: string) =>
  isAbsolute(name) ? name : join(dirs.captures, name);

function capture(
  target: Target,
  { out: name, ...options }: Omit<CaptureOptions, "say">,
): Promise<string[]> {
  const out = outDir(target, name);
  say(`capture ${options.bundle.label} -> ${out}`);
  return target.capture({ out, say, ...options });
}

async function printDiff(
  target: Target,
  { a, b }: { a: string; b: string },
  argv: Omit<DiffOptions, "floor"> & { floor?: number },
): Promise<void> {
  const { scene, all, geometry, max, px, floor = target.floor, force } = argv;
  const { lines, exitCode } = await diffCaptures(
    target.dirs.diffs,
    { a: outDir(target, a), b: outDir(target, b) },
    { scene, all, geometry, max, px, floor, force },
  );
  console.log(lines.join("\n"));
  process.exitCode = exitCode;
}

function failCaptures(failures: readonly string[]): never {
  say(
    `FAILED: ${failures.length} captures not reached:\n  ${failures.join("\n  ")}`,
  );
  process.exit(EXIT.failed);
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
      "$0 <base> [head]: compare the UI of two builds, scene by scene, in light and dark",
    )
    .option("target", {
      choices: ["obsidian", "zotero"] as const,
      default: "obsidian" as const,
      describe:
        "obsidian: the plugin UI; zotero: the ZotLit settings pane in Zotero",
    })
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
        if (argv.target === "obsidian") refuseAgentOnHost("ui-diff");
        const base = await resolveWorktree(argv.base, repo, io);
        const head = argv.head
          ? await resolveWorktree(argv.head, repo, io)
          : await realpath(repo);
        const target = targetOf(argv);
        const build = { ...io, build: argv.build };
        const headBundle = await buildBundle(
          target,
          { label: "head", worktree: head },
          build,
        );
        const baseBundle =
          base === head
            ? await copyBundle(target, "head", "base")
            : await buildBundle(
                target,
                { label: "base", worktree: base },
                build,
              );
        await target.prepare({ reuse: argv.reuseFixture, say });
        {
          using _admission = await target.admit("ui-diff");
          const failures: string[] = [];
          for (const bundle of [baseBundle, headBundle])
            failures.push(
              ...(await capture(target, { bundle, out: bundle.label })),
            );
          if (failures.length > 0) failCaptures(failures);
        }
        await printDiff(target, { a: "base", b: "head" }, argv);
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
        const info = await buildBundle(
          targetOf(argv),
          { label: argv.label, worktree },
          { ...io, build: argv.build },
        );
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
        const target = targetOf(argv);
        const bundle = await readBundle(target, argv.bundle);
        using _admission = await target.admit("ui-diff capture");
        const failures = await capture(target, {
          bundle,
          out: argv.out,
          groups: argv.group?.split(",").filter(Boolean),
          themes: argv.theme ? [argv.theme] : undefined,
        });
        if (failures.length > 0) failCaptures(failures);
        console.log(`captured ${bundle.label} to ${outDir(target, argv.out)}`);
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
        await printDiff(targetOf(argv), argv, argv);
      }),
    )
    .command(
      "scenes",
      "print each scene group with its steps and captures",
      (y) => y,
      (argv) => console.log(targetOf(argv).sceneList()),
    )
    .command(
      "explore <bundle>",
      "start an instance of one bundle and serve it over local HTTP, to write a scene",
      (y) => y.positional("bundle", { type: "string", demandOption: true }),
      guarded(async (argv) => {
        await requireFixture();
        using _slot = await obsidianTarget.admit("ui-diff explore");
        await using run = await startInstance({
          bundleDir: join(OBSIDIAN_DIRS.bundles, argv.bundle),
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
