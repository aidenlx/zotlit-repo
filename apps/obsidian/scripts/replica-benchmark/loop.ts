#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { format } from "node:util";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  packageRoot,
  buildPlugin,
  buildWorker,
  PLUGIN_FILES,
  PLUGIN_ID,
  workspaceRoot,
} from "./build.ts";
import {
  commonCases,
  desktopCases,
  perceivedCases,
  startBenchServer,
} from "./server.ts";

const args = await yargs(hideBin(process.argv))
  .usage(
    "$0 [options]\n\nRun the replica benchmark in the test vault of a phone or of desktop Obsidian.",
  )
  .options({
    label: {
      type: "string",
      requiresArg: true,
      describe: "the name of the result file; defaults to the Git branch",
    },
    runs: {
      type: "string",
      default: "3",
      requiresArg: true,
      describe: "the number of runs of each case",
    },
    items: {
      type: "string",
      default: "50000",
      requiresArg: true,
      describe:
        "the numbers of items, separated by commas; one number with --matrix apply",
    },
    changed: {
      type: "string",
      default: "5000",
      requiresArg: true,
      describe: "with --matrix apply: the number of changed items",
    },
    daily: {
      type: "string",
      default: "100",
      requiresArg: true,
      describe: "with --matrix apply: the number of items in a daily change",
    },
    cases: {
      type: "string",
      default: "",
      requiresArg: true,
      describe: "the cases to run, separated by commas; empty runs each case",
    },
    target: {
      type: "string",
      default: "ios",
      requiresArg: true,
      describe: "ios, desktop, or none to only serve",
    },
    host: {
      type: "string",
      requiresArg: true,
      describe: "the address of this Mac; defaults to the address of en0",
    },
    port: {
      type: "string",
      default: "8765",
      requiresArg: true,
      describe: "the control port",
    },
    vault: {
      type: "string",
      default: "Test",
      requiresArg: true,
      describe: "the name of the test vault",
    },
    "vault-id": {
      type: "string",
      requiresArg: true,
      describe: "the ID of the vault; --target desktop needs it",
    },
    "keep-serving": {
      type: "boolean",
      default: false,
      describe: "serve until Ctrl-C after the runs",
    },
    matrix: {
      type: "string",
      default: "perceived",
      requiresArg: true,
      describe: "perceived, common, apply or workloads",
    },
    profiles: {
      type: "string",
      default: "small",
      requiresArg: true,
      describe: "with --matrix workloads: the library profiles",
    },
    scale: {
      type: "string",
      default: "1",
      requiresArg: true,
      describe: "with --matrix workloads: the scale of the profiles",
    },
    "interact-ops": {
      type: "string",
      requiresArg: true,
      describe: "the interactive operations to run, separated by commas",
    },
  })
  .parserConfiguration({ "duplicate-arguments-array": false })
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();
const label =
  args.label ??
  execFileSync(
    "git",
    ["-C", workspaceRoot, "rev-parse", "--abbrev-ref", "HEAD"],
    {
      encoding: "utf8",
    },
  )
    .trim()
    .replaceAll("/", "-");
const host =
  args.host ??
  execFileSync("ipconfig", ["getifaddr", "en0"], { encoding: "utf8" }).trim();
const pluginDir = join(packageRoot, ".scratch/replica-benchmark/plugin");
const resultsDir = join(packageRoot, ".scratch/replica-benchmark/results");
const IOS_EVAL = join(
  workspaceRoot,
  ".agents/skills/obsidian-debug-mobile/scripts/ios-eval.py",
);
const log = (...line: unknown[]) =>
  process.stdout.write(
    `${format(Temporal.Now.instant().toString().slice(11, 19), ...line)}\n`,
  );
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const OBSIDIAN_CLI = join(
  workspaceRoot,
  "packages/scripts/scripts/obsidian-cli.ts",
);

function desktopEval(
  expression: string,
  timeoutSeconds = 30,
): Promise<unknown> {
  return new Promise((done, fail) => {
    const wrapped = `(async () => JSON.stringify(await ${expression}))()`;
    const child = spawn(
      process.execPath,
      [
        OBSIDIAN_CLI,
        "--timeout",
        String(timeoutSeconds),
        "--code",
        wrapped,
        `vault=${args["vault-id"]}`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("close", (code) => {
      const text = out.trim();
      if (code !== 0 || !text.startsWith("=> "))
        return fail(
          new Error(
            `obsidian-cli failed (${code}): ${text || err.trim().slice(-2000)}`,
          ),
        );
      const value = text.slice(3);
      try {
        done(JSON.parse(value));
      } catch {
        done(value);
      }
    });
  });
}

const evaluate = (expression: string, timeoutSeconds = 30) =>
  args.target === "desktop"
    ? desktopEval(expression, timeoutSeconds)
    : iosEval(expression, timeoutSeconds);

function iosEval(expression: string, timeoutSeconds = 30): Promise<unknown> {
  return new Promise((done, fail) => {
    const child = spawn(
      "uv",
      [
        "run",
        "--no-project",
        "--with",
        "pymobiledevice3==11.54.0",
        "python",
        IOS_EVAL,
        "-",
        String(timeoutSeconds),
      ],
      {
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", fail);
    child.on("close", (code) => {
      const text = out.trim();
      if (code === 4) {
        done(iosEval(expression, timeoutSeconds));
        return;
      }
      if (code !== 0)
        return fail(
          new Error(
            `ios-eval failed (${code}): ${text || err.trim().slice(-2000)}.`,
          ),
        );
      try {
        done(JSON.parse(text));
      } catch {
        done(text);
      }
    });
    child.stdin.end(expression);
  });
}

log("building the Worker of", workspaceRoot);
const build = await buildWorker(pluginDir, label);
log(
  "Worker",
  build.branch,
  build.commit.slice(0, 9),
  build.dirty ? "(dirty)" : "",
  build.workerBytes,
  "bytes",
);
await buildPlugin(pluginDir, `http://${host}:${args.port}`);
const workloads =
  args.matrix === "workloads"
    ? await (
        await import("./workloads.ts")
      ).serveBenchWorkloads({
        host,
        profiles: args.profiles,
        scale: Number(args.scale),
        selection: args.cases,
        ops: args["interact-ops"]?.split(","),
      })
    : null;
const server = await startBenchServer({
  host,
  port: Number(args.port),
  pluginDir,
  ...(workloads && { workload: workloads }),
  cases:
    workloads?.cases ??
    (args.matrix === "apply"
      ? desktopCases({
          items: Number(args.items),
          changed: Number(args.changed),
          daily: Number(args.daily),
        })
      : args.items.split(",").flatMap((items) =>
          args.matrix === "common"
            ? commonCases(
                Number(items),
                Boolean(args.cases),
                args["interact-ops"]?.split(","),
              )
            : perceivedCases({
                items: Number(items),
                interactOps: args["interact-ops"]
                  ? args["interact-ops"].split(",")
                  : null,
              }),
        )),
});
log("serving", server.controlUrl, "fake Zotero API", server.apiUrl);
const settings = {
  serverUrl: server.controlUrl,
  platform: args.target === "ios" ? "mobile" : "desktop",
  runs: Number(args.runs),
  cases: args.cases,
};
const plugin = JSON.stringify(PLUGIN_ID);

try {
  if (args.target === "none") {
    log(
      'serving only; run the command "Run replica benchmark" on the device. Ctrl-C ends.',
    );
    await new Promise(() => undefined);
  }
  if (args.target !== "ios" && args.target !== "desktop")
    throw new Error("--target must be ios, desktop or none");
  if (args.target === "desktop" && !args["vault-id"])
    throw new Error("--target desktop needs --vault-id");
  const vault = await evaluate("(async () => app.vault.getName())()");
  if (vault !== args.vault)
    throw new Error(
      `The open vault is ${JSON.stringify(vault)}, not ${args.vault}; nothing written.`,
    );
  log("installing into vault", vault);
  const installed = (await evaluate(
    `(async () => {
    const id = ${plugin};
    const dir = app.vault.configDir + "/plugins/" + id;
    if (!(await app.vault.adapter.exists(dir))) await app.vault.adapter.mkdir(dir);
    for (const name of ${JSON.stringify(PLUGIN_FILES)}) {
      const response = await requestUrl({ url: ${JSON.stringify(server.controlUrl)} + "/__fixture/plugin/" + name });
      await app.vault.adapter.writeBinary(dir + "/" + name, response.arrayBuffer);
    }
    await app.plugins.disablePlugin(id);
    await app.plugins.loadManifests();
    await app.plugins.setEnable(true);
    const errors = [];
    const original = console.error;
    console.error = (...a) => { errors.push(a.map((x) => x instanceof Error ? x.name + ": " + x.message : String(x)).join(" ")); original(...a); };
    let ok;
    try { ok = await app.plugins.enablePluginAndSave(id); } finally { console.error = original; }
    return { ok, errors };
  })()`,
    120,
  )) as { ok: boolean };
  log("installed", installed);
  if (!installed.ok) throw new Error("The plugin did not enable");
  if (args.target === "desktop")
    await evaluate(
      `(async () => { require("@electron/remote").getCurrentWebContents().setBackgroundThrottling(false); return true; })()`,
    );
  const origin = (await evaluate(
    `(async () => {
      const end = performance.now() + 45000;
      while (!app.plugins.plugins[${plugin}]?.replicaBenchmark && performance.now() < end) await new Promise(resolve => setTimeout(resolve, 200));
      const host = app.plugins.plugins[${plugin}];
      if (!host?.replicaBenchmark) throw Error("The ZotLit development benchmark command did not load");
      host.replicaBenchmark.configure(${JSON.stringify(settings)});
      if (!app.commands.executeCommandById("zotlit:run-replica-benchmark")) throw Error("The replica benchmark command could not start");
      return performance.timeOrigin;
    })()`,
    55,
  )) as number;
  let shown = 0;
  for (;;) {
    await sleep(10_000);
    const state = (await evaluate(
      `(async () => { const s = app.plugins.plugins[${plugin}]?.replicaBenchmark?.state; return { phase: s?.phase ?? "unavailable", error: s?.error, log: s?.log ?? [], origin: performance.timeOrigin }; })()`,
    )) as {
      phase: string;
      error: string | null;
      log: string[];
      origin: number;
    };
    if (Math.abs(state.origin - origin) > 1_000) {
      const progress = await evaluate(
        `(async () => app.vault.adapter.read(app.vault.configDir + "/plugins/" + ${plugin} + "/replica-benchmark/progress.json"))()`,
      ).catch(() => null);
      await mkdir(resultsDir, { recursive: true });
      const path = join(
        resultsDir,
        `${label}-reloaded-${Temporal.Now.instant().toString().replaceAll(/[:.]/g, "-")}.json`,
      );
      await writeFile(
        path,
        typeof progress === "string" ? progress : JSON.stringify(progress),
      );
      throw new Error(
        `The page reloaded at ${Temporal.Instant.fromEpochMilliseconds(Math.round(state.origin)).toString()} during the run (a WebContent process restart); the progress before it is in ${path}`,
      );
    }
    if (state.phase === "unavailable" || state.phase === "idle")
      throw new Error("The active benchmark was unloaded");
    for (const line of state.log.slice(shown)) log("device:", line);
    shown = state.log.length;
    if (state.phase === "failed")
      throw new Error(`The benchmark failed on the device: ${state.error}`);
    if (state.phase === "done") break;
  }
  const result = await evaluate(
    `(async () => JSON.stringify(app.plugins.plugins[${plugin}].replicaBenchmark.state.result))()`,
    60,
  );
  const parsed = (
    typeof result === "string" ? JSON.parse(result) : result
  ) as Record<string, unknown>;
  await mkdir(resultsDir, { recursive: true });
  const path = join(
    resultsDir,
    `${label}-${Temporal.Now.instant().toString().replaceAll(/[:.]/g, "-")}.json`,
  );
  await writeFile(path, JSON.stringify(parsed, null, 1));
  if (workloads)
    await workloads.writeResult({ path, parsed, build, target: args.target });
  log("result", path);
  process.stdout.write(`${JSON.stringify(parsed.summary, null, 1)}\n`);
  if (args["keep-serving"]) await new Promise(() => undefined);
} finally {
  if (!args["keep-serving"]) {
    await server.close();
    await workloads?.close();
  }
}
