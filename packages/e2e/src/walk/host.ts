import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { latestSession, postReport } from "./report.ts";
import { WALK_ASK_PERMISSION_ENV, WALK_ENV } from "./walk-mode.ts";

import { HOLD_ENV, HOLD_FILE } from "#hold-mode.ts";

const HELP = String.raw`Walk the plugin in the Run Container the way a user does, and record each step.

  mise run walk start [--paired] [--ask-permission]
                                      start Obsidian with the Fixture vault in a Run Container and open a walk session;
                                      --paired also starts Zotero on the same library and prints the command that
                                      reads or changes Zotero; --ask-permission with --paired starts with no saved
                                      edit permission, so the first edit shows Obsidian's notice whose Allow editing
                                      action opens Zotero's permission window
  mise run walk look [<css>]          list the visible named controls: role "name" <element> in <view type>;
                                      an element with no role shows its tag in place of the role
  mise run walk shot <name>           save a screenshot of the main window and print its path
  mise run walk eval '<js>'           read app state in the main window (an expression; wrap statements in an async IIFE)
  mise run walk click <loc>           also: dblclick, rightclick, hover
  mise run walk fill <loc> <text>     click a field, select its text and type the new text
  mise run walk type <text>           type into the focused control
                                      fill <loc> --secret WALK_SECRET_<NAME> and type --secret WALK_SECRET_<NAME> type
                                      the value of that environment variable: the evidence names the variable, and
                                      the focused element shows dots until a reload (in a note: the whole editor).
                                      pnpm e2e passes WALK_SECRET_* variables to a journey, so the line replays
  mise run walk press <key>           Enter, Escape, Tab, ArrowDown, Ctrl+p, Shift+Tab, a
  mise run walk command <id>          run an Obsidian command, such as zotlit:open-library-view
  mise run walk open <path>           open a vault file in a new tab
  mise run walk sees <loc>            wait until the control is visible; gone <loc> waits until it is not
  mise run walk reload                reload the Obsidian window and wait until ZotLit is back
  mise run walk zotero look [<css>]   list the visible named controls in Zotero's windows (paired walk only)
  mise run walk zotero shot <name>    raise the current Zotero window and save a screenshot of the display
  mise run walk zotero click <loc>    also: dblclick, rightclick
  mise run walk zotero type <text>    type text into the focused Zotero field; refuses a password field, a field that
                                      does not take text, or text that does not arrive; has no --secret because
                                      Zotero shows the typed text in its window
  mise run walk zotero press <key>    press a key in Zotero; refuses a password field
  mise run walk zotero sees <loc>     wait until the control shows in Zotero; gone <loc> waits until it does not
  mise run walk drop                  remove the step line and screenshot of the last step; the app keeps its
                                      effect, and the video still shows it, with no caption
  mise run walk steps                 print the step lines so far
  mise run walk stop                  end the session, let the run finish, and print the evidence folder
  mise run walk report <pr> [<dir>]  publish the steps, shots and recording of the last session (or <dir>/walk) as
                                      artifacts of a pull request, and post their links as a comment;
                                      it refuses a walk whose copied files are not those of the PR head
                                      (--other-source posts it with a warning); --dry-run writes report-1.md and
                                      uploads nothing

<loc> is a JSON object or a CSS selector. Fields of the object: role (button, link, textbox, checkbox,
tab, menuitem, ...; native elements count), name (accessible name: aria-label, label or text), text,
textIncludes, label (aria-label), labelIncludes, placeholder, sel (CSS), within (CSS of a container),
nth, last, hidden, any. Example: '{"role":"button","name":"Show steps"}'. Every verb searches the
elements that look lists (controls, headings, dialogs, menus, notices); "any": true searches every
element. textIncludes takes the innermost element that holds the text.

Each successful step prints one TypeScript line for a journey, such as
  await walk.click(run.vaultId, { role: "button", name: run.m.welcome_show_steps() });
or in a paired walk
  await walk.zoteroClick(run.vaultId, { role: "button", name: "Allow" });
and saves a screenshot of the display for Zotero steps and of the window for Obsidian steps. A step
that fails prints Missing:, Not visible: or Covered: and is not recorded. look, shot and eval are not
recorded. The session folder holds steps.ts, steps.json (with the commit and a hash of the files that
the Run Container copied), steps/*.png and shots/; stop adds recording.mkv, steps.srt and walk.mp4.
Every typed text is in the step line, the caption, steps.json, the screenshots and the video: for
Obsidian use --secret for a key, a password or a sign-in code. Zotero has no --secret because its
window shows the text.

Zotero clicks and key presses use real X11 input, and 'zotero type' enters text through the input
method. Zotero steps take screenshots of the display. A Zotero step or 'zotero shot' brings its
window to the front; the next Obsidian step brings Obsidian back. 'zotero type' and 'zotero press'
act in the window of the last Zotero step, or a window or dialog that opened on top of it since
then. Menu items count only while their menu is open, and unreadable focused fields are refused.

The walk holds a Run Container: stop it before you run pnpm e2e, and run one walk at a time.
mise run walk help prints this text.`;

interface Current {
  results: string;
  container: string;
  vault: string;
  launcher: number;
}

const root = await getWorkspaceRoot(import.meta.dirname);
const currentFile = join(root, ".scratch", "walk", "current.json");

function readCurrent(): Current {
  if (!existsSync(currentFile))
    throw new Error("No walk session. Run mise run walk start.");
  return JSON.parse(readFileSync(currentFile, "utf8")) as Current;
}

function guest(
  container: string,
  args: string[],
  { detach = false, env = [] }: { detach?: boolean; env?: string[] } = {},
) {
  return spawnSync(
    "docker",
    [
      "exec",
      ...(detach ? ["-d"] : []),
      ...env.flatMap((name) => ["--env", name]),
      container,
      "node",
      "packages/e2e/src/walk/cli.ts",
      ...args,
    ],
    { encoding: "utf8" },
  );
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function start(args: string[]): Promise<void> {
  const allowed = new Set(["--paired", "--ask-permission"]);
  const [unknown] = args.filter((arg) => !allowed.has(arg));
  if (unknown !== undefined)
    throw new Error(
      `start takes only --paired and --ask-permission, not ${unknown}. See mise run walk help.`,
    );
  const paired = args.includes("--paired");
  const askPermission = args.includes("--ask-permission");
  if (askPermission && !paired)
    throw new Error(
      "--ask-permission needs --paired: run mise run walk start --paired --ask-permission.",
    );
  if (existsSync(currentFile) && alive(readCurrent().launcher))
    throw new Error(
      `A walk session is open: ${
        readCurrent().results
      }. Run mise run walk stop first.`,
    );
  const time = Temporal.Now.instant()
    .toString()
    .replaceAll(":", "-")
    .slice(0, 19);
  const results = resolve(root, ".scratch", "walk", time);
  mkdirSync(results, { recursive: true });
  const log = openSync(join(results, "launcher.log"), "a");
  const launcher = spawn(
    process.execPath,
    [
      "packages/e2e/src/run-container.ts",
      ...(paired
        ? ["--project=paired", "src/paired-walk.e2e.ts"]
        : ["--project=desktop", "src/walk.e2e.ts"]),
    ],
    {
      cwd: root,
      detached: true,
      stdio: ["ignore", log, log],
      env: {
        ...process.env,
        [HOLD_ENV]: "1",
        [WALK_ENV]: "1",
        ...(askPermission ? { [WALK_ASK_PERMISSION_ENV]: "1" } : {}),
        ZOTLIT_E2E_RESULTS: results,
      },
    },
  );
  launcher.unref();
  console.log(
    `Starting the Run Container; the log is ${join(results, "launcher.log")}`,
  );
  const held = join(results, HOLD_FILE);
  while (!existsSync(held)) {
    if (!alive(launcher.pid!))
      throw new Error(
        `The run ended before it held:\n${readFileSync(join(results, "launcher.log"), "utf8").trimEnd().split("\n").slice(-4).join("\n")}`,
      );
    await delay(1000);
  }
  const { container, vaults, zoteroPort } = JSON.parse(
    readFileSync(held, "utf8"),
  ) as {
    container: string;
    vaults: string[];
    zoteroPort: number | null;
  };
  const vault = vaults[0]!;
  const commit = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).stdout.trim();
  guest(
    container,
    [
      "serve",
      vault,
      "--commit",
      commit,
      ...(zoteroPort === null ? [] : ["--zotero-port", String(zoteroPort)]),
    ],
    { detach: true },
  );
  for (let attempt = 0; ; attempt++) {
    const ping = guest(container, ["ping"]);
    if (ping.status === 0) break;
    if (attempt > 50)
      throw new Error(`The walk session did not start: ${ping.stderr}`);
    await delay(200);
  }
  writeFileSync(
    currentFile,
    `${JSON.stringify(
      { results, container, vault, launcher: launcher.pid! } satisfies Current,
      null,
      2,
    )}\n`,
  );
  console.log(
    `Walk session ready on vault ${vault}. Evidence: ${join(results, "walk")}`,
  );
  if (zoteroPort !== null)
    console.log(
      `Paired Zotero: docker exec ${container} node packages/scripts/scripts/zotero-rdp.ts --port ${zoteroPort} '<js>'`,
    );
}

async function stop(): Promise<void> {
  const current = readCurrent();
  const reply = guest(current.container, ["stop"]);
  process.stdout.write(reply.stdout);
  process.stderr.write(reply.stderr);
  rmSync(join(current.results, HOLD_FILE), { force: true });
  for (let waited = 0; alive(current.launcher) && waited < 300; waited++)
    await delay(1000);
  rmSync(currentFile, { force: true });
  console.log(`Evidence: ${join(current.results, "walk")}`);
}

async function report(args: string[]): Promise<void> {
  const [number, dir] = args.filter((arg) => !arg.startsWith("--"));
  const pr = Number(number);
  if (!Number.isInteger(pr) || pr < 1)
    throw new Error(
      "Give the pull request number: mise run walk report <number> [<session folder>] [--dry-run] [--other-source]",
    );
  console.log(
    await postReport({
      root,
      pr,
      walkDir: dir === undefined ? latestSession(root) : resolve(dir, "walk"),
      dryRun: args.includes("--dry-run"),
      otherSource: args.includes("--other-source"),
    }),
  );
}

async function main(argv: string[]): Promise<void> {
  if (argv.length === 0 || ["help", "--help", "-h"].includes(argv[0]!))
    console.log(HELP);
  else if (argv[0] === "start") await start(argv.slice(1));
  else if (argv[0] === "stop") await stop();
  else if (argv[0] === "report") await report(argv.slice(1));
  else {
    const secret = argv.indexOf("--secret");
    const result = guest(readCurrent().container, argv, {
      env:
        secret === -1 || argv[secret + 1] === undefined
          ? []
          : [argv[secret + 1]!],
    });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exitCode = result.status ?? 1;
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
