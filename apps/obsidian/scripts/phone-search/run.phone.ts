import { execFileSync, spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { webkit } from "playwright-core";
import { describe, expect, it } from "vitest";

import { parseItemDate } from "@zotlit/db";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  syntheticApi,
  syntheticLibrary,
} from "@zotlit/zotero-reads/__fixtures__/synthetic-library.ts";
import { SEARCH_BUDGET_MIB } from "@zotlit/zotero-reads/worker/replica-driver.ts";

import type { PassServer } from "../__fixtures__/search-pass/host.ts";
import {
  compareAnswers,
  pageExpression,
  passFiles,
  passInNode,
  servePass,
} from "../__fixtures__/search-pass/host.ts";
import type { PassResult } from "../__fixtures__/search-pass/pass.ts";
import type {
  PluginReport,
  PluginRowState,
  PluginSync,
} from "./plugin-report.ts";
import {
  pluginMarkdown,
  pluginProblems,
  pollStep,
  syncStep,
} from "./plugin-report.ts";
import type { PluginStep, PluginStepArgs } from "./plugin-steps.ts";
import { pluginExpression, POLL_EXPRESSION, SERVED } from "./plugin-steps.ts";
import { phoneQueries } from "./queries.ts";
import type { PhoneReport } from "./report.ts";
import {
  footprintOf,
  markdownOf,
  monitorSampled,
  parseSysmon,
  problemsOf,
  progressProblems,
  recordProblems,
  restartProblems,
} from "./report.ts";
import { recordRules, rulePapers, ruleQueries } from "./rule-papers.ts";

const REPO = join(import.meta.dirname, "../../../..");
const MODE = process.env.PHONE_MODE ?? "phone";
const SIZES = (process.env.PHONE_SIZES ?? "6936,51690,99364")
  .split(",")
  .map(Number);
const VAULT = process.env.PHONE_VAULT;
const PORT = Number(process.env.PHONE_PORT ?? "8765");
const DEADLINE_SECONDS = Number(process.env.PHONE_DEADLINE ?? "1800");
const LOCK =
  process.env.PHONE_DEVICE_LOCK ?? join(tmpdir(), "zotlit-phone-search.lock");
const ACCOUNT = { userID: 42, username: "reader" } as const;
const PYMOBILEDEVICE3 = "pymobiledevice3==11.54.0";
const EVAL = join(REPO, ".agents/skills/obsidian-debug/mobile/ios-eval.py");
const PING = join(REPO, ".agents/skills/obsidian-debug/mobile/ios-ping.js");
const OUT = join(
  REPO,
  "apps/obsidian/.scratch/phone-search",
  Temporal.Now.instant().toString().replaceAll(":", "-"),
);

const lan = () =>
  process.env.PHONE_HOST ??
  Object.values(networkInterfaces())
    .flat()
    .find((address) => address?.family === "IPv4" && !address.internal)!
    .address;

const device = (args: readonly string[]) =>
  new Promise<{ readonly status: number | null; readonly stdout: string }>(
    (resolve) => {
      const child = spawn(
        "uv",
        ["run", "--no-project", "--with", PYMOBILEDEVICE3, "python", ...args],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.on("close", (status) => resolve({ status, stdout }));
    },
  );

const pymobiledevice3 = (args: readonly string[]) =>
  device(["-m", "pymobiledevice3", ...args]);

function stop(group: number | undefined): void {
  try {
    if (group) process.kill(-group);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EPERM" && code !== "ESRCH") throw error;
  }
}

async function deviceLock(): Promise<Disposable> {
  const deadline = performance.now() + 30 * 60_000;
  for (;;) {
    try {
      mkdirSync(LOCK);
      writeFileSync(
        join(LOCK, "owner"),
        `phone search pass, pid ${process.pid}\n`,
      );
      return {
        [Symbol.dispose]: () => rmSync(LOCK, { recursive: true, force: true }),
      };
    } catch {
      if (performance.now() > deadline)
        throw new Error(`The device lock ${LOCK} stayed held for 30 min`);
      await new Promise((resolve) => setTimeout(resolve, 15_000));
    }
  }
}

async function pinged(): Promise<{
  readonly vault: string;
  readonly timeOrigin: number;
} | null> {
  const answer = await device([EVAL, PING, "20"]);
  if (answer.status !== 0) return null;
  try {
    return JSON.parse(answer.stdout.trim().split("\n").at(-1)!) as {
      vault: string;
      timeOrigin: number;
    };
  } catch {
    return null;
  }
}

async function freshProcess(): Promise<void> {
  const before = await pinged();
  for (let launch = 0; launch < 2; launch++) {
    const launched = await pymobiledevice3([
      "developer",
      "dvt",
      "launch",
      "--userspace",
      "--kill-existing",
      "md.obsidian",
    ]);
    if (launched.status !== 0)
      throw new Error(
        `The relaunch of Obsidian on the phone exited ${launched.status}`,
      );
    for (let attempt = 0; attempt < 6; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      const after = await pinged();
      if (after === null) continue;
      if (VAULT && after.vault !== VAULT)
        throw new Error(
          `Obsidian on the phone opened the vault "${after.vault}", not the test vault "${VAULT}"`,
        );
      if (
        before === null ||
        Math.abs(after.timeOrigin - before.timeOrigin) > 1000
      )
        return;
    }
  }
  throw new Error(
    "Obsidian on the phone did not start again after the relaunch; unlock the phone and keep Obsidian in the foreground",
  );
}

const yearOf = (date: string) => parseItemDate(date)?.year?.toString() ?? "";

function library(size: number) {
  const rules = rulePapers();
  const papers = [...syntheticLibrary(size), ...rules];
  const update = Math.min(5_000, Math.floor(size / 2));
  const queries = [
    ...phoneQueries(papers.slice(0, size)),
    ...ruleQueries(rules),
  ];
  let seeded = syntheticApi(papers, ACCOUNT);
  return {
    papers,
    rules,
    update,
    queries,
    api: { handle: (request: Request) => seeded.api.handle(request) },
    key: () => seeded.key,
    reset: () => {
      seeded = syntheticApi(papers, ACCOUNT);
    },
    mutate: (count: number) =>
      papers.slice(0, count).forEach((paper, index) =>
        seeded.api.user.updateItem(paper.key, {
          title: `${paper.title} revised ${index}`,
        }),
      ),
  };
}

async function onPhone(
  server: PassServer,
  size: number,
  job: Parameters<typeof pageExpression>[1],
): Promise<{
  readonly result: PassResult | null;
  readonly restart: PassResult | null;
  readonly sysmon: string;
  readonly launchedAt: number;
  readonly restartedAt: number;
  readonly output: string;
}> {
  const log = join(OUT, `sysmon-${size}.log`);
  const monitor = spawn(
    "sh",
    [
      "-c",
      `uv run --no-project --with ${PYMOBILEDEVICE3} python -m pymobiledevice3 developer dvt sysmon process monitor threshold 0 --userspace --key name --key pid --key physFootprint --duration ${DEADLINE_SECONDS * 1000} 2>&1 | while IFS= read -r line; do printf '%s %s\\n' "$(/bin/date +%s)" "$line"; done > ${JSON.stringify(log)}`,
    ],
    { stdio: "ignore", detached: true },
  );
  try {
    await sampling(log);
    const launchedAt = Temporal.Now.instant().epochMilliseconds;
    await freshProcess();
    const expression = join(OUT, `expression-${size}.js`);
    writeFileSync(expression, pageExpression(server.base, job));
    const evaluated = await device([
      EVAL,
      expression,
      String(DEADLINE_SECONDS),
    ]);
    const result = server.result();
    const restartedAt = Temporal.Now.instant().epochMilliseconds;
    await freshProcess();
    const again = join(OUT, `expression-${size}-restart.js`);
    writeFileSync(
      again,
      pageExpression(server.base, { ...job, keep: false, restart: true }),
    );
    const restarted = await device([EVAL, again, String(DEADLINE_SECONDS)]);
    const after = server.result();
    stop(monitor.pid);
    return {
      result,
      restart: after === result ? null : after,
      sysmon: readFileSync(log, "utf8"),
      launchedAt,
      restartedAt,
      output: `exit ${evaluated.status}: ${evaluated.stdout.trim().slice(0, 2000)}; restart exit ${restarted.status}: ${restarted.stdout.trim().slice(0, 2000)}`,
    };
  } finally {
    stop(monitor.pid);
  }
}

async function sampling(log: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (monitorSampled(readFileSync(log, "utf8"))) return;
  }
  throw new Error("The process monitor of the phone gave no samples in 60 s");
}

async function inWebKit(
  server: PassServer,
  job: Parameters<typeof pageExpression>[1],
): Promise<{
  readonly result: PassResult | null;
  readonly restart: PassResult | null;
  readonly sysmon: string;
  readonly launchedAt: number;
  readonly restartedAt: number;
  readonly output: string;
}> {
  const profile = mkdtempSync(join(tmpdir(), "zotlit-phone-search-webkit-"));
  const context = await webkit.launchPersistentContext(profile);
  try {
    const evaluated = async (pageJob: typeof job) => {
      const page = await context.newPage();
      await page.goto(`${server.base}_/page.html`);
      const output = JSON.stringify(
        await page.evaluate(pageExpression(server.base, pageJob)),
      );
      await page.close();
      return output;
    };
    const output = await evaluated(job);
    const result = server.result();
    const restarted = await evaluated({ ...job, keep: false, restart: true });
    const after = server.result();
    return {
      result,
      restart: after === result ? null : after,
      sysmon: "",
      launchedAt: 0,
      restartedAt: 0,
      output: `${output}; restart: ${restarted}`,
    };
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

const CLEAN_EXPRESSION = `(async () => {
  const root = await navigator.storage.getDirectory();
  let zotlit;
  try { zotlit = await root.getDirectoryHandle("zotlit"); } catch { return []; }
  const removed = [];
  for await (const name of zotlit.keys())
    if (name.startsWith("phone-verify-") || name.startsWith("phone-search-")) {
      await zotlit.removeEntry(name, { recursive: true });
      removed.push(name);
    }
  return removed;
})()`;

describe.runIf(MODE === "clean")(
  "the pools that earlier phone passes left",
  () => {
    it("are removed from the phone's OPFS", async () => {
      mkdirSync(OUT, { recursive: true });
      using _lock = await deviceLock();
      await freshProcess();
      const expression = join(OUT, "clean.js");
      writeFileSync(expression, CLEAN_EXPRESSION);
      const cleaned = await device([EVAL, expression, "60"]);
      process.stdout.write(`Removed: ${cleaned.stdout.trim()}\n`);
      expect(cleaned.status).toBe(0);
    }, 0);
  },
);

describe.skipIf(["clean", "plugin", "restore"].includes(MODE))(
  `the phone search pass (${MODE})`,
  () => {
    it(`gives the Mac's answers on the phone at ${SIZES.join(", ")} items`, async () => {
      mkdirSync(OUT, { recursive: true });
      const files = await passFiles();
      const reports: PhoneReport[] = [];
      using _lock =
        MODE === "phone"
          ? await deviceLock()
          : { [Symbol.dispose]: () => undefined };
      for (const size of SIZES) {
        const state = library(size);
        const server = await servePass({
          host: MODE === "phone" ? lan() : "127.0.0.1",
          port: PORT,
          api: state.api,
          files: { ...files, "queries.json": JSON.stringify(state.queries) },
          mutate: state.mutate,
        });
        try {
          const job = {
            key: state.key(),
            userID: ACCOUNT.userID,
            poolDirectory: `/zotlit/phone-search-${size}`,
            update: state.update,
            recordKeys: state.rules.map(({ key }) => key),
          };
          const rules = recordRules(state.rules);
          const mac = await passInNode(server, files, {
            ...job,
            storage: "memory",
            queries: state.queries,
          });
          writeFileSync(join(OUT, `mac-${size}.json`), JSON.stringify(mac));
          expect(mac.summary.failure).toBeNull();
          expect(mac.answers).toHaveLength(state.queries.length);
          expect(mac.answers.some(({ hits }) => hits.length > 0)).toBe(true);
          expect(
            recordProblems(
              { device: mac.records, mac: mac.records },
              rules,
              yearOf,
            ),
          ).toEqual([]);
          state.reset();
          if (MODE === "mac") {
            reports.push({
              size,
              device: null,
              mac: mac.summary,
              comparison: null,
              footprint: footprintOf([], []),
              problems: [],
            });
            continue;
          }
          server.clearMarks();
          const deviceJob = {
            ...job,
            key: state.key(),
            storage: "opfs-sahpool",
            keep: true,
            poolDirectory: `/zotlit/phone-search-${size}-${Temporal.Now.instant().epochMilliseconds}`,
          } as const;
          const phone =
            MODE === "phone"
              ? await onPhone(server, size, deviceJob)
              : await inWebKit(server, deviceJob);
          const comparison = phone.result
            ? compareAnswers(phone.result.answers, mac.answers)
            : null;
          const finalComparison = phone.result
            ? compareAnswers(phone.result.finalAnswers, mac.finalAnswers)
            : null;
          const restartComparison = phone.restart
            ? compareAnswers(phone.restart.finalAnswers, mac.finalAnswers)
            : null;
          const samples = parseSysmon(phone.sysmon);
          reports.push({
            size,
            device: phone.result?.summary ?? null,
            mac: mac.summary,
            comparison,
            restart: phone.restart?.summary ?? null,
            footprint: footprintOf(
              MODE === "phone"
                ? samples.filter(({ at }) => at < phone.restartedAt)
                : samples,
              server.marks,
              phone.launchedAt,
            ),
            restartFootprint: footprintOf(
              samples,
              server.marks,
              phone.restartedAt,
            ),
            problems: [
              ...problemsOf(phone.result, comparison, SEARCH_BUDGET_MIB),
              ...(phone.result
                ? [
                    ...progressProblems(phone.result.summary, mac.summary),
                    ...recordProblems(
                      { device: phone.result.records, mac: mac.records },
                      rules,
                      yearOf,
                    ),
                    ...(finalComparison &&
                    finalComparison.missing +
                      finalComparison.extra +
                      finalComparison.differ >
                      0
                      ? [
                          `after the update ${finalComparison.differ} queries differ from the Mac`,
                        ]
                      : []),
                  ]
                : [phone.output]),
              ...restartProblems(
                phone.restart,
                restartComparison,
                SEARCH_BUDGET_MIB,
              ),
            ],
          });
        } finally {
          await server.close();
        }
      }
      writeFileSync(join(OUT, "report.json"), JSON.stringify(reports, null, 1));
      writeFileSync(join(OUT, "report.md"), `${markdownOf(reports)}\n`);
      process.stdout.write(`The report is in ${OUT}/report.md\n`);
      expect(reports.flatMap((report) => report.problems)).toEqual([]);
    }, 0);
  },
);

const PLUGIN_SECRET = "zotlit-phone-pass-key";
const PLUGIN_SYNC_SECONDS = Number(process.env.PHONE_PLUGIN_SYNC ?? "900");
const PLUGIN_NAMES = {
  searchIndex: m.settings_search_index_name(),
  ready: m.settings_search_index_ready(),
  status: m.settings_online_status_name(),
  removeRow: m.settings_online_data_this_name(),
  removeAction: m.modal_online_remove_action(),
  pack: "ZotLit Resource Pack",
} as const;
const PLUGIN_CHECK = {
  ready: PLUGIN_NAMES.ready,
  upToDate: m
    .settings_online_status_up_to_date({ time: "@TIME@" })
    .split("@TIME@")[0]!,
  downloading: m
    .settings_online_status_downloading({ done: "@COUNT@", total: "@COUNT@" })
    .split("@COUNT@")[0]!,
  keyRecord: "zotlit-zotero-web-api-key-secret",
} as const;
const PLUGIN_BUILDS = {
  zotlit: { filter: "@zotlit/obsidian", dir: "apps/obsidian/dist-dev" },
  "zotlit-resources": {
    filter: "@zotlit/resources",
    dir: "apps/resources/dist-dev",
  },
} as const;

function pluginFiles(): Record<string, Uint8Array<ArrayBuffer>> {
  for (const { filter } of Object.values(PLUGIN_BUILDS))
    execFileSync("pnpm", ["--filter", filter, "build:dev"], {
      cwd: REPO,
      stdio: "inherit",
    });
  return Object.fromEntries(
    Object.entries(SERVED).flatMap(([plugin, names]) =>
      names.map((name) => [
        `${plugin}/${name}`,
        new Uint8Array(
          readFileSync(
            join(
              REPO,
              PLUGIN_BUILDS[plugin as keyof typeof PLUGIN_BUILDS].dir,
              name,
            ),
          ),
        ),
      ]),
    ),
  );
}

async function onPage<T>(
  args: PluginStepArgs,
  step: PluginStep,
  seconds = 120,
): Promise<T> {
  const at = Temporal.Now.instant().epochMilliseconds;
  const expression = join(OUT, `plugin-${step.step}-${at}.js`);
  const poll = join(OUT, "plugin-poll.js");
  const id = `${step.step}-${at}`;
  writeFileSync(expression, pluginExpression(args, step, id));
  writeFileSync(poll, POLL_EXPRESSION);
  const started = await device([EVAL, expression, "30"]);
  if (
    started.status !== 2 &&
    (started.status !== 0 || started.stdout.trim() !== "started")
  )
    throw new Error(
      `The plugin step ${step.step} did not start on the phone (exit ${started.status}): ${started.stdout.trim().slice(0, 500)}`,
    );
  let origin: number | null = null;
  const deadline = performance.now() + seconds * 1000;
  while (performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const next = pollStep(step.step, await device([EVAL, poll, "20"]), {
      id,
      origin,
    });
    if (next.kind === "fail") throw new Error(next.message);
    if (next.kind === "done") return next.value as T;
    origin = next.origin;
  }
  throw new Error(`The plugin step ${step.step} did not end in ${seconds} s`);
}

type PluginState = PluginRowState & {
  readonly pack: string | null;
  readonly version: string | null;
  readonly resources: string | null;
};

async function untilReady(
  args: PluginStepArgs,
  started: number,
  probe: readonly string[],
): Promise<PluginSync & { readonly last: PluginState }> {
  const seen: PluginSync["seen"][number][] = [];
  let duringSync: PluginSync["duringSync"] = null;
  const deadline = performance.now() + PLUGIN_SYNC_SECONDS * 1000;
  for (;;) {
    const now = await onPage<PluginState>(args, { step: "read" });
    const at = Temporal.Now.instant().epochMilliseconds - started;
    const previous = seen.at(-1);
    if (
      previous?.searchIndex !== now.searchIndex ||
      previous?.status !== now.status
    )
      seen.push({ at, searchIndex: now.searchIndex, status: now.status });
    const next = syncStep(now, PLUGIN_CHECK, duringSync !== null);
    if (next === "ready") return { ms: at, seen, duringSync, last: now };
    if (next === "probe")
      duringSync = {
        at,
        searchIndex: now.searchIndex,
        status: now.status,
        answers: await onPage(args, { step: "search", queries: probe }, 120),
      };
    if (performance.now() > deadline)
      return { ms: null, seen, duringSync, last: now };
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

async function restoreVault(
  vault: string,
  base: string,
): Promise<PluginReport["restore"]> {
  return await onPage<{ readonly same: boolean }>(
    { vault, base, secret: PLUGIN_SECRET, names: PLUGIN_NAMES },
    { step: "restore" },
    600,
  ).catch((error: unknown) => String(error));
}

describe.runIf(MODE === "restore")("the restore of the test vault", () => {
  it("puts back the plugin files, records and keychain that the plugin steps kept aside", async () => {
    if (!VAULT)
      throw new Error("Set PHONE_VAULT to the name of the test vault");
    mkdirSync(OUT, { recursive: true });
    using _lock = await deviceLock();
    const restored = await restoreVault(VAULT, "http://unused/");
    process.stdout.write(`Restore: ${JSON.stringify(restored)}\n`);
    await freshProcess();
    expect(restored).toMatchObject({ same: true });
  }, 0);
});

describe.runIf(MODE === "plugin")("the plugin steps of the phone pass", () => {
  it("shows the Search index row, removes the data of this vault and searches again after a new sync", async () => {
    if (!VAULT)
      throw new Error("Set PHONE_VAULT to the name of the test vault");
    mkdirSync(OUT, { recursive: true });
    const plugins = pluginFiles();
    using _lock = await deviceLock();
    const size = SIZES[0]!;
    const state = library(size);
    const files = await passFiles();
    const server = await servePass({
      host: lan(),
      port: PORT,
      api: state.api,
      files: {
        ...files,
        ...plugins,
        "queries.json": JSON.stringify(state.queries),
      },
      mutate: state.mutate,
    });
    const report: { -readonly [K in keyof PluginReport]: PluginReport[K] } & {
      [key: string]: unknown;
    } = { items: state.papers.length };
    const log = join(OUT, "sysmon-plugin.log");
    const monitor = spawn(
      "sh",
      [
        "-c",
        `uv run --no-project --with ${PYMOBILEDEVICE3} python -m pymobiledevice3 developer dvt sysmon process monitor threshold 0 --userspace --key name --key pid --key physFootprint --duration ${PLUGIN_SYNC_SECONDS * 4000} 2>&1 | while IFS= read -r line; do printf '%s %s\\n' "$(/bin/date +%s)" "$line"; done > ${JSON.stringify(log)}`,
      ],
      { stdio: "ignore", detached: true },
    );
    const picked = [
      ...state.queries
        .filter((query) => query.class === "typing-2")
        .slice(0, 10),
      ...state.queries.filter((query) => query.class === "name").slice(0, 10),
      ...state.queries.filter((query) => query.class.startsWith("rule")),
    ].map(({ q }) => q);
    let mac: PassResult["answers"] = [];
    let installed = false;
    try {
      mac = (
        await passInNode(server, files, {
          key: state.key(),
          userID: ACCOUNT.userID,
          poolDirectory: `/zotlit/phone-search-${size}`,
          update: 0,
          storage: "memory",
          queries: picked.map((q) => ({ q, class: "plugin" })),
        })
      ).answers;
      state.reset();
      const args: PluginStepArgs = {
        vault: VAULT,
        base: server.base,
        secret: PLUGIN_SECRET,
        names: PLUGIN_NAMES,
      };
      await sampling(log);
      installed = true;
      report.install = await onPage(
        args,
        { step: "install", key: state.key() },
        600,
      );
      const firstAt = Temporal.Now.instant().epochMilliseconds;
      await freshProcess();
      report.firstSync = await untilReady(args, firstAt, picked.slice(0, 3));
      if (report.firstSync.ms === null)
        throw new Error("The first sync did not end in time");
      report.firstSearch = await onPage(
        args,
        { step: "search", queries: picked },
        300,
      );
      const removeAt = Temporal.Now.instant().epochMilliseconds;
      report.remove = await onPage(args, { step: "remove" }, 240);
      report.afterRemove = {
        state: await onPage<PluginState>(args, { step: "read" }),
        search: await onPage(
          args,
          { step: "search", queries: picked.slice(0, 3) },
          120,
        ),
      };
      report.link = await onPage(args, { step: "link" });
      const againAt = Temporal.Now.instant().epochMilliseconds;
      await freshProcess();
      report.secondSync = await untilReady(args, againAt, picked.slice(0, 3));
      if (report.secondSync.ms === null)
        throw new Error("The new sync did not end in time");
      report.secondSearch = await onPage(
        args,
        { step: "search", queries: picked },
        300,
      );
      const samples = parseSysmon(readFileSync(log, "utf8"));
      report.footprint = {
        firstSync: footprintOf(
          samples.filter(({ at }) => at < removeAt),
          [],
          firstAt,
        ),
        secondSync: footprintOf(samples, [], againAt),
      };
    } catch (error) {
      report.failure = String(error);
    } finally {
      if (installed) {
        report.restore = await restoreVault(VAULT, server.base);
        await freshProcess().catch((error: unknown) => {
          report.restart = String(error);
        });
        report.restored = await pinged();
      }
      stop(monitor.pid);
      await server.close();
    }
    const problems = pluginProblems(report, mac, PLUGIN_CHECK);
    writeFileSync(
      join(OUT, "plugin-report.json"),
      JSON.stringify(report, null, 1),
    );
    writeFileSync(
      join(OUT, "plugin-report.md"),
      `${pluginMarkdown(report, problems)}\n`,
    );
    process.stdout.write(`The report is in ${OUT}/plugin-report.md\n`);
    expect(problems).toEqual([]);
  }, 0);
});
