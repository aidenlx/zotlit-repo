import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { webkit } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";

import { parseItemDate } from "@zotlit/db/domain";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { DEFAULT_LIMIT } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { MAX_LEASE_MS } from "@zotlit/scripts/desktop-slot";
import { holdDevice } from "@zotlit/scripts/device-slot";
import {
  checkoutState,
  PASS_FOLDER,
  passStamp,
} from "@zotlit/scripts/phone-pass";
import { delay } from "@zotlit/shared/async";
import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import { generateAccount } from "@zotlit/web-library/fake-zotero-api/workload-library";
import type { ProfileName } from "@zotlit/web-library/fake-zotero-api/workloads";
import { PROFILES } from "@zotlit/web-library/fake-zotero-api/workloads";
import { isSingleFieldCreator } from "@zotlit/zotero-api/object";
import {
  syntheticApi,
  syntheticLibrary,
} from "@zotlit/zotero-reads/__fixtures__/synthetic-library.ts";
import { FAKE_API_URL } from "@zotlit/zotero-reads/__fixtures__/web-api.ts";
import { WEB_WORKER_NAME } from "@zotlit/zotero-reads/client/web-worker.ts";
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
import { androidModel, androidTransport } from "./android.ts";
import { told, watched } from "./hang.ts";
import { hangRecord, iosTransport } from "./ios.ts";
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
import type {
  ImeCell,
  ImeRun,
  PickerCell,
  PickerRun,
  QueryCell,
  QueryPassReport,
  ScopedAnswer,
  ScopedCell,
  ScopedRun,
  SurfaceRun,
} from "./query-report.ts";
import {
  CONTROL_SURFACE,
  phoneCells,
  queryMarkdown,
  queryProblems,
  sampleLine,
} from "./query-report.ts";
import type { PhoneReport } from "./report.ts";
import {
  footprintOf,
  markdownOf,
  monitorSampled,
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
const ANDROID = process.env.PHONE_DEVICE === "android";
const SERIAL = process.env.PHONE_SERIAL ?? "";
const PORT = Number(process.env.PHONE_PORT ?? (ANDROID ? "8766" : "8765"));
const DEADLINE_SECONDS = Number(process.env.PHONE_DEADLINE ?? "1800");
let phase = "the start";
let tier = "";
const PING = join(
  REPO,
  ".agents/skills/obsidian-debug-mobile/scripts/ios-ping.js",
);
const transport = ANDROID
  ? androidTransport({
      serial: SERIAL,
      cdpPort: Number(process.env.PHONE_CDP_PORT ?? "9234"),
    })
  : watched(iosTransport(REPO), {
      probe: PING,
      phase: () => `${phase}${tier}`,
      gap: (silence) =>
        process.stdout.write(`The page on the phone gave ${told(silence)}\n`),
      hang: async (silence) => {
        const record = await hangRecord(OUT, told(silence));
        process.stdout.write(`The record of the hang is in ${record}\n`);
        return record;
      },
    });
afterAll(() => transport.close());
const ACCOUNT = { userID: 42, username: "reader" } as const;
const OUT = join(
  REPO,
  PASS_FOLDER,
  Temporal.Now.instant().toString().replaceAll(":", "-"),
);
/** The tree that the pass builds, read before the build. */
const CHECKOUT = checkoutState(REPO);

/** The stamp that pnpm release reads back from each report. */
async function stamp(onPhone: boolean): Promise<string> {
  return passStamp({
    ...CHECKOUT,
    phone: onPhone
      ? ANDROID
        ? await androidModel(SERIAL)
        : (process.env.PHONE_NAME ?? "iPhone")
      : null,
  });
}

async function phoneReady(): Promise<void> {
  if (!ANDROID) return;
  if (!SERIAL)
    throw new Error(
      "Set PHONE_SERIAL to the serial that adb devices -l lists for the phone",
    );
  process.stdout.write(
    `Android phone ${SERIAL}: ${await androidModel(SERIAL)}\n`,
  );
}

const heldPhone = (): Promise<AsyncDisposable> =>
  holdDevice(ANDROID ? SERIAL : "iphone", {
    command: `phone search pass (${MODE})`,
    silenceMs: MAX_LEASE_MS,
    waitMs: 30 * 60_000,
  });

async function pinged(): Promise<{
  readonly vault: string;
  readonly timeOrigin: number;
} | null> {
  const answer = await transport.evaluate(PING, 20);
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
  phase = "the relaunch";
  const before = await pinged();
  for (let launch = 0; launch < 2; launch++) {
    await transport.relaunch();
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
  const monitor = transport.monitor(log, DEADLINE_SECONDS);
  try {
    await sampling(log);
    const launchedAt = Temporal.Now.instant().epochMilliseconds;
    await freshProcess();
    const expression = join(OUT, `expression-${size}.js`);
    writeFileSync(expression, pageExpression(server.base, job));
    const evaluated = await transport.evaluate(expression, DEADLINE_SECONDS);
    const result = server.result();
    const restartedAt = Temporal.Now.instant().epochMilliseconds;
    await freshProcess();
    const again = join(OUT, `expression-${size}-restart.js`);
    writeFileSync(
      again,
      pageExpression(server.base, { ...job, keep: false, restart: true }),
    );
    const restarted = await transport.evaluate(again, DEADLINE_SECONDS);
    const after = server.result();
    monitor.stop();
    return {
      result,
      restart: after === result ? null : after,
      sysmon: readFileSync(log, "utf8"),
      launchedAt,
      restartedAt,
      output: `exit ${evaluated.status}: ${evaluated.stdout.trim().slice(0, 2000)}; restart exit ${restarted.status}: ${restarted.stdout.trim().slice(0, 2000)}`,
    };
  } finally {
    monitor.stop();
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
      await phoneReady();
      await using _lock = await heldPhone();
      await freshProcess();
      const expression = join(OUT, "clean.js");
      writeFileSync(expression, CLEAN_EXPRESSION);
      const cleaned = await transport.evaluate(expression, 60);
      process.stdout.write(`Removed: ${cleaned.stdout.trim()}\n`);
      expect(cleaned.status).toBe(0);
    }, 0);
  },
);

describe.skipIf(["clean", "plugin", "restore", "query"].includes(MODE))(
  `the phone search pass (${MODE})`,
  () => {
    it(`gives the Mac's answers on the phone at ${SIZES.join(", ")} items`, async () => {
      mkdirSync(OUT, { recursive: true });
      const files = await passFiles(true);
      const reports: PhoneReport[] = [];
      if (MODE === "phone") await phoneReady();
      await using _lock = MODE === "phone" ? await heldPhone() : undefined;
      for (const size of SIZES) {
        const state = library(size);
        const server = await servePass({
          now: () => Temporal.Now.instant().epochMilliseconds,
          host: MODE === "phone" ? await transport.host(PORT) : "127.0.0.1",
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
          const samples = transport.samples(phone.sysmon);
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
              ...problemsOf(
                phone.result,
                comparison,
                phone.result?.summary.searchBudgetMiB ?? SEARCH_BUDGET_MIB,
              ),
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
                phone.restart?.summary.searchBudgetMiB ?? SEARCH_BUDGET_MIB,
              ),
            ],
          });
        } finally {
          await server.close();
        }
      }
      writeFileSync(join(OUT, "report.json"), JSON.stringify(reports, null, 1));
      writeFileSync(
        join(OUT, "report.md"),
        `${markdownOf(reports, transport.memory)}\n\n${await stamp(MODE === "phone")}\n`,
      );
      process.stdout.write(`The report is in ${OUT}/report.md\n`);
      expect(reports.flatMap((report) => report.problems)).toEqual([]);
    }, 0);
  },
);

const PLUGIN_SECRET = "zotlit-test-phone-pass-key";
const PLUGIN_SYNC_SECONDS = Number(process.env.PHONE_PLUGIN_SYNC ?? "900");
const PLUGIN_NAMES = {
  searchIndex: m.settings_search_index_name(),
  ready: m.settings_search_index_ready(),
  status: m.settings_online_status_name(),
  removeRow: m.settings_online_remove_name(),
  removeAction: m.modal_online_remove_action(),
  pack: "ZotLit Resource Pack",
  citationInstruction: m.instruction_insert_alternate_citation(),
  refusals: [
    m.online_library_read_large_record(),
    m.online_library_read_queue_full(),
    m.online_library_read_too_large(),
  ],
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
const RELEASE = process.env.PHONE_BUILD === "release";
interface PluginBuild {
  readonly filter: string;
  readonly dir: string;
  readonly command: readonly string[];
}
const PLUGIN_BUILDS: Record<"zotlit" | "zotlit-resources", PluginBuild> =
  RELEASE
    ? {
        zotlit: {
          filter: "@zotlit/obsidian",
          dir: "apps/obsidian/dist",
          command: ["exec", "vite", "build"],
        },
        "zotlit-resources": {
          filter: "@zotlit/resources",
          dir: "apps/resources/dist",
          command: ["exec", "node", "scripts/build.ts"],
        },
      }
    : {
        zotlit: {
          filter: "@zotlit/obsidian",
          dir: "apps/obsidian/dist-dev",
          command: ["build:dev"],
        },
        "zotlit-resources": {
          filter: "@zotlit/resources",
          dir: "apps/resources/dist-dev",
          command: ["build:dev"],
        },
      };

function pluginFiles(): Record<string, Uint8Array<ArrayBuffer>> {
  for (const { filter, command } of Object.values(PLUGIN_BUILDS))
    execFileSync("pnpm", ["--filter", filter, ...command], {
      cwd: REPO,
      stdio: "inherit",
      env: RELEASE
        ? { ...process.env, ZOTLIT_PHONE_FIXTURE_URL: "true" }
        : process.env,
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
  phase = `the step ${step.step}`;
  writeFileSync(expression, pluginExpression(args, step, id));
  writeFileSync(poll, POLL_EXPRESSION);
  const started = await transport.evaluate(expression, 30);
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
    const next = pollStep(step.step, await transport.evaluate(poll, 20), {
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
      previous?.status !== now.status ||
      previous?.lookup?._tag !== now.lookup?._tag
    )
      seen.push({
        at,
        searchIndex: now.searchIndex,
        status: now.status,
        lookup: now.lookup ?? null,
      });
    const next = syncStep(now, PLUGIN_CHECK, duringSync !== null);
    if (next === "ready") return { ms: at, seen, duringSync, last: now };
    if (next === "probe")
      duringSync = {
        at,
        searchIndex: now.searchIndex,
        status: now.status,
        lookup: now.lookup ?? null,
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
    await phoneReady();
    await using _lock = await heldPhone();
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
    await phoneReady();
    await using _lock = await heldPhone();
    const size = SIZES[0]!;
    const state = library(size);
    const files = await passFiles(true);
    const server = await servePass({
      now: () => Temporal.Now.instant().epochMilliseconds,
      host: await transport.host(PORT),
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
    const monitor = transport.monitor(log, PLUGIN_SYNC_SECONDS * 4);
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
      const samples = transport.samples(readFileSync(log, "utf8"));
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
      monitor.stop();
      await server.close();
    }
    const problems = pluginProblems(report, mac, PLUGIN_CHECK);
    writeFileSync(
      join(OUT, "plugin-report.json"),
      JSON.stringify(report, null, 1),
    );
    writeFileSync(
      join(OUT, "plugin-report.md"),
      `${pluginMarkdown(report, problems)}\n\n${await stamp(true)}\n`,
    );
    process.stdout.write(`The report is in ${OUT}/plugin-report.md\n`);
    expect(problems).toEqual([]);
  }, 0);
});

const QUERY_PROFILE = (process.env.PHONE_PROFILE ?? "collector") as ProfileName;
const QUERY_SAMPLES = Number(process.env.PHONE_SAMPLES ?? "3");
const CELLS = phoneCells(process.env.PHONE_CELLS);
const SUGGESTER_ONLY = CELLS === "suggester";
const LIBRARY_ONLY = CELLS === "library";
const WINDOW = { seconds: 60, settleMs: 2000 } as const;
interface Surface {
  readonly surface: string;
  readonly detail: string;
  readonly reset?: PluginStep;
  readonly prepare?: PluginStep;
  readonly measured: PluginStep;
}
const SCOPED_LIBRARY =
  process.env.PHONE_SCOPED_LIBRARY === undefined
    ? null
    : Number(process.env.PHONE_SCOPED_LIBRARY);
const SCOPED_QUERIES = ["a", "s", "m", "c", "t", "re"];
const STAGED = {
  block: "zotlit-phone-pass/Literature note.md",
  table: "zotlit-phone-pass/Reading list.zotquery",
  picker: "zotlit-phone-pass/Citations.md",
  typing: "zotlit-phone-pass/Long note.md",
} as const;
const TYPING_KEY_MS = 100;

function workload(size: number) {
  const profile = PROFILES[QUERY_PROFILE];
  const scale = size / profile.account(1).user.items;
  let api = new FakeZoteroApi({ ...ACCOUNT, baseUrl: FAKE_API_URL });
  let key = newApiKey();
  const reset = () => {
    api = new FakeZoteroApi({ ...ACCOUNT, baseUrl: FAKE_API_URL });
    generateAccount(api, profile.account(scale), 1);
    key = newApiKey();
    api.addKey(key, READ_ALL_ACCESS);
  };
  reset();
  const items = api.user.items;
  const parentOf = (data: {
    readonly parentItem?: string | false;
  }): string | null =>
    typeof data.parentItem === "string" && data.parentItem !== ""
      ? data.parentItem
      : null;
  const topOf = (itemKey: string): string | null => {
    const data = items.get(itemKey)?.data;
    if (!data || data.deleted === true || data.deleted === 1) return null;
    const parent = parentOf(data);
    return parent === null ? itemKey : topOf(parent);
  };
  const annotations = new Map<string, number>();
  for (const [itemKey, stored] of items)
    if (stored.data.itemType === "annotation") {
      const top = topOf(itemKey);
      if (top !== null) annotations.set(top, (annotations.get(top) ?? 0) + 1);
    }
  const annotated = [...annotations].toSorted((a, b) => a[1] - b[1]);
  const [annotatedKey, annotationCount] =
    annotated[Math.floor(annotated.length / 2)]!;
  const surnames = [...items.values()]
    .flatMap(({ data }) =>
      parentOf(data) !== null || !data.creators?.[0]
        ? []
        : [
            (isSingleFieldCreator(data.creators[0])
              ? data.creators[0].name
              : data.creators[0].lastName) ?? "",
          ],
    )
    .filter((name) => name.length >= 4);
  const step = Math.max(1, Math.floor(surnames.length / 10));
  return {
    api: { handle: (request: Request) => api.handle(request) },
    key: () => key,
    parents: [...items.values()].filter(({ data }) => parentOf(data) === null)
      .length,
    groupItems: [...api.groups.values()].map((library) => library.items.size),
    annotatedKey,
    annotationCount,
    picks: surnames
      .filter((_, index) => index % step === 0)
      .slice(0, 10)
      .map((name) => name.slice(0, 5)),
    citekeys: surnames
      .slice(0, 40)
      .map(
        (name, index) =>
          `${name.replaceAll(/[^\p{L}]/gu, "").toLowerCase()}${2000 + (index % 25)}`,
      ),
  };
}

const longNote = (citekeys: readonly string[]) => {
  const lines = ["# Phone pass long note", ""];
  for (let line = 0; lines.length < 300; line++) {
    if (line === 140)
      lines.push(
        "```zotquery",
        "views:",
        "  - type: table",
        "    name: Reading list",
        "    from: items",
        "    order:",
        "      - title",
        "      - firstAuthor",
        "    limit: 20",
        "```",
        "",
      );
    const cite = (shift: number) => citekeys[(line + shift) % citekeys.length];
    lines.push(
      line % 10 === 9
        ? ""
        : `Line ${line + 1} reads the claim of [@${cite(0)}, p. ${line + 1}] against [@${cite(7)}; @${cite(13)}].`,
    );
  }
  return lines.join("\n");
};

const blockNote = (key: string) =>
  [
    "# Phone pass literature note",
    "",
    "## Annotations",
    "",
    "```zotquery",
    "views:",
    "  - type: annotations",
    "    name: Annotations",
    "    from: annotations",
    `    filters: item.indexedKey == "${key}"`,
    "    sort:",
    "      - property: attachment.dateAdded",
    "        direction: ASC",
    "      - property: sortIndex",
    "        direction: ASC",
    "```",
    "",
  ].join("\n");

const TABLE_FILE = [
  "views:",
  "  - type: table",
  "    name: Reading list",
  "    from: items",
  "    sort:",
  "      - property: title",
  "        direction: ASC",
  "    order:",
  "      - title",
  "      - firstAuthor",
  "      - date",
  "      - vault.literatureNote",
  "    limit: 100",
  "",
].join("\n");

interface TableVariant {
  readonly name: string;
  readonly sort: readonly { property: string; direction: string }[] | null;
  readonly limit: number;
  readonly filters?: string;
}
const TABLES: readonly TableVariant[] | null = process.env.PHONE_TABLES
  ? (JSON.parse(process.env.PHONE_TABLES) as TableVariant[])
  : null;
const OTHER_SAMPLES = TABLES || LIBRARY_ONLY ? 0 : QUERY_SAMPLES;
const tablePath = (name: string) => `zotlit-phone-pass/T ${name}.zotquery`;
const tableFile = ({ sort, limit, filters }: TableVariant) =>
  [
    "views:",
    "  - type: table",
    "    name: Reading list",
    "    from: items",
    ...(filters ? [`    filters: ${filters}`] : []),
    ...(sort
      ? [
          "    sort:",
          ...sort.flatMap(({ property, direction }) => [
            `      - property: ${property}`,
            `        direction: ${direction}`,
          ]),
        ]
      : []),
    "    order:",
    "      - title",
    "      - firstAuthor",
    "      - date",
    "      - vault.literatureNote",
    `    limit: ${limit}`,
    "",
  ].join("\n");
const STAGED_PATHS = [
  ...Object.values(STAGED),
  ...(TABLES ?? []).map(({ name }) => tablePath(name)),
];

describe.runIf(MODE === "query")(
  "the Query View cells of the phone pass",
  () => {
    it(`opens a Query Block, a Query File and the Library View and types in the Citation Suggester at ${SIZES.join(", ")} items`, async () => {
      if (!VAULT)
        throw new Error("Set PHONE_VAULT to the name of the test vault");
      mkdirSync(OUT, { recursive: true });
      const plugins = pluginFiles();
      await phoneReady();
      await using _lock = await heldPhone();
      const files = await passFiles(true);
      const log = join(OUT, "sysmon-query.log");
      const monitor = transport.monitor(log, PLUGIN_SYNC_SECONDS * 20);
      const firstSyncMs: Record<number, number | null> = {};
      const cells: QueryCell[] = [];
      const pickers: PickerCell[] = [];
      const ime: ImeCell[] = [];
      const scoped: ScopedCell[] = [];
      const report: {
        -readonly [K in keyof QueryPassReport]: QueryPassReport[K];
      } = {
        phone: ANDROID
          ? await androidModel(SERIAL)
          : (process.env.PHONE_NAME ?? "iPhone"),
        memory: transport.memory,
        commit: execFileSync("git", ["rev-parse", "--short", "HEAD"], {
          cwd: REPO,
          encoding: "utf8",
        }).trim(),
        profile: QUERY_PROFILE,
        firstSyncMs,
        cells,
        pickers,
        ime,
        scoped,
      };
      try {
        await sampling(log);
        for (const size of SIZES) {
          const state = workload(size);
          tier = ` at ${state.parents} items`;
          const server = await servePass({
            now: () => Temporal.Now.instant().epochMilliseconds,
            host: await transport.host(PORT),
            port: PORT,
            api: state.api,
            files: { ...files, ...plugins },
            mutate: () => undefined,
          });
          const args: PluginStepArgs = {
            vault: VAULT,
            base: server.base,
            secret: PLUGIN_SECRET,
            names: PLUGIN_NAMES,
          };
          let installed = false;
          try {
            installed = true;
            await onPage(args, { step: "install", key: state.key() }, 600);
            const firstAt = Temporal.Now.instant().epochMilliseconds;
            await freshProcess();
            const sync = await untilReady(args, firstAt, []);
            firstSyncMs[state.parents] = sync.ms;
            if (sync.ms === null)
              throw new Error(
                `The first sync of ${state.parents} items did not end in time`,
              );
            await onPage(
              args,
              {
                step: "stage",
                files: {
                  [STAGED.block]: blockNote(state.annotatedKey),
                  [STAGED.table]: TABLE_FILE,
                  [STAGED.picker]: "",
                  [STAGED.typing]: longNote(state.citekeys),
                  ...Object.fromEntries(
                    (TABLES ?? []).map((table) => [
                      tablePath(table.name),
                      tableFile(table),
                    ]),
                  ),
                },
              },
              60,
            );
            const fresh = async (prepare?: PluginStep) => {
              const launchedAt = Temporal.Now.instant().epochMilliseconds;
              await freshProcess();
              const ready = await untilReady(args, launchedAt, []);
              const prepared = prepare
                ? await onPage<Pick<SurfaceRun, "settledMs">>(
                    args,
                    prepare,
                    180,
                  )
                : {};
              const probe = transport.worker
                ? await transport.worker(WEB_WORKER_NAME).catch(() => null)
                : null;
              return { launchedAt, ready: ready.ms, prepared, probe };
            };
            const footprint = (
              launchedAt: number,
              startedAt: number,
              endedAt: number,
            ) =>
              footprintOf(
                transport.samples(readFileSync(log, "utf8")),
                [
                  { phase: "open:start", at: startedAt },
                  { phase: "open:end", at: endedAt },
                ],
                launchedAt,
              ).byPhase.open ?? null;
            const opens = (
              path: string,
              selector: string,
              preview: boolean,
            ): PluginStep => ({
              step: "open",
              path,
              selector,
              preview,
              ...WINDOW,
            });
            const control: Surface = {
              surface: CONTROL_SURFACE,
              detail:
                "an empty note in reading view, the open cost of Obsidian alone",
              measured: opens(STAGED.picker, ".markdown-reading-view", true),
            };
            const library: readonly Surface[] = [
              {
                surface: "Library View, Recent",
                detail:
                  "the view in its first state, from the command that opens it",
                reset: { step: "libraryReset" },
                measured: { step: "library", keep: false, ...WINDOW },
              },
              {
                surface: "Library View, search",
                detail:
                  "the view open on Recent and settled, from the word put in the search box at once",
                reset: { step: "libraryReset" },
                prepare: { step: "library", keep: true, ...WINDOW },
                measured: {
                  step: "librarySearch",
                  queries: state.picks.filter((pick) => /^\p{L}+$/u.test(pick)),
                  ...WINDOW,
                },
              },
            ];
            const query: readonly Surface[] = [
              {
                surface: "Query Block, Annotations Layout",
                detail: `one item with ${state.annotationCount} annotations, the median annotated item`,
                measured: opens(STAGED.block, ".zt-annot-card", true),
              },
              {
                surface: "Query File, Table",
                detail: "all items by title, limit 100",
                measured: opens(
                  STAGED.table,
                  '[data-query-table-row="item"]',
                  false,
                ),
              },
            ];
            const surfaces: readonly Surface[] = TABLES
              ? [
                  ...TABLES.map((table) => ({
                    surface: `Table ${table.name}`,
                    detail: `sort ${JSON.stringify(table.sort)}, limit ${table.limit}`,
                    measured: opens(
                      tablePath(table.name),
                      '[data-query-table-row="item"]',
                      false,
                    ),
                  })),
                  control,
                ]
              : SUGGESTER_ONLY
                ? []
                : [...(LIBRARY_ONLY ? [] : query), ...library, control];
            const measured = surfaces.map((surface) => ({
              ...surface,
              runs: [] as SurfaceRun[],
            }));
            for (const { surface, detail, runs } of measured)
              cells.push({ surface, items: state.parents, detail, runs });
            for (let sample = 0; sample < QUERY_SAMPLES; sample++)
              for (const surface of measured) {
                if (surface.reset) await onPage(args, surface.reset, 60);
                const { launchedAt, ready, prepared, probe } = await fresh(
                  surface.prepare,
                );
                const load = loadavg()[0]!;
                const { startedAt, endedAt, ...opened } = await onPage<
                  Omit<
                    SurfaceRun,
                    "readyMs" | "webContentMiB" | "worker" | "load"
                  > & { readonly startedAt: number; readonly endedAt: number }
                >(args, surface.measured, 180);
                const worker = probe
                  ? await probe.stop().catch(() => null)
                  : null;
                await delay(3000);
                const sampled: SurfaceRun = {
                  ...prepared,
                  ...opened,
                  readyMs: ready,
                  webContentMiB: footprint(launchedAt, startedAt, endedAt),
                  worker,
                  load,
                };
                surface.runs.push(sampled);
                process.stdout.write(
                  `${sampleLine({ surface: surface.surface, items: state.parents, sample: sample + 1 }, sampled)}\n`,
                );
              }
            const pickerRuns: PickerRun[] = [];
            for (let sample = 0; sample < OTHER_SAMPLES; sample++) {
              const { launchedAt, ready, probe } = await fresh();
              const load = loadavg()[0]!;
              const startedAt = Temporal.Now.instant().epochMilliseconds;
              const typed = await onPage<
                Pick<
                  PickerRun,
                  "answers" | "control" | "longestBlockMs" | "blocksOver50"
                >
              >(
                args,
                {
                  step: "suggest",
                  path: STAGED.picker,
                  queries: state.picks,
                  controlRows: DEFAULT_LIMIT,
                },
                300,
              );
              const endedAt = Temporal.Now.instant().epochMilliseconds;
              const worker = probe
                ? await probe.stop().catch(() => null)
                : null;
              await delay(3000);
              pickerRuns.push({
                ...typed,
                readyMs: ready,
                webContentMiB: footprint(launchedAt, startedAt, endedAt),
                worker,
                load,
              });
            }
            if (OTHER_SAMPLES > 0)
              pickers.push({ items: state.parents, runs: pickerRuns });
            if (SCOPED_LIBRARY !== null) {
              const scopedRuns: ScopedRun[] = [];
              for (let sample = 0; sample < QUERY_SAMPLES; sample++) {
                const { probe } = await fresh();
                const load = loadavg()[0]!;
                const answers = await onPage<ScopedAnswer[]>(
                  args,
                  {
                    step: "scoped",
                    libraryID: SCOPED_LIBRARY,
                    queries: SCOPED_QUERIES,
                  },
                  300,
                );
                const worker = probe
                  ? await probe.stop().catch(() => null)
                  : null;
                scopedRuns.push({ answers, worker, load });
              }
              scoped.push({
                items: state.parents,
                libraryID: SCOPED_LIBRARY,
                libraryItems: state.groupItems[SCOPED_LIBRARY - 2] ?? null,
                runs: scopedRuns,
              });
            }
            const typingRuns: ImeRun[] = [];
            for (
              let sample = 0;
              !SUGGESTER_ONLY && sample < OTHER_SAMPLES;
              sample++
            ) {
              await freshProcess();
              await untilReady(
                args,
                Temporal.Now.instant().epochMilliseconds,
                [],
              );
              const load = loadavg()[0]!;
              const query = state.picks[sample % state.picks.length]!;
              await onPage(
                args,
                {
                  step: "imeStart",
                  path: STAGED.typing,
                  opening: "[@",
                  query,
                  everyMs: TYPING_KEY_MS,
                  scripted: !transport.ime,
                },
                120,
              );
              await transport.ime?.("[@", query, TYPING_KEY_MS);
              const typed = await onPage<Omit<ImeRun, "query" | "load">>(
                args,
                { step: "imeStop" },
                60,
              );
              typingRuns.push({ ...typed, query, load });
            }
            if (OTHER_SAMPLES > 0 && !SUGGESTER_ONLY)
              ime.push({
                items: state.parents,
                method: transport.ime
                  ? "CDP IME composition, one key each 100 ms"
                  : "editor input transactions, one key each 100 ms",
                runs: typingRuns,
              });
          } finally {
            if (installed) {
              await onPage(
                args,
                { step: "unstage", paths: STAGED_PATHS },
                60,
              ).catch(() => undefined);
              const restored = await restoreVault(VAULT, server.base);
              if (typeof restored !== "object" || !restored.same)
                report.failure = `the restore after ${size} items did not finish: ${JSON.stringify(restored)}`;
              await freshProcess().catch(() => undefined);
            }
            await server.close();
          }
          writeFileSync(
            join(OUT, "query-report.json"),
            JSON.stringify(report, null, 1),
          );
        }
      } catch (error) {
        report.failure = String(error);
      } finally {
        monitor.stop();
      }
      const problems = queryProblems(report);
      writeFileSync(
        join(OUT, "query-report.json"),
        JSON.stringify(report, null, 1),
      );
      writeFileSync(
        join(OUT, "query-report.md"),
        `${queryMarkdown(report, problems)}\n`,
      );
      process.stdout.write(`The report is in ${OUT}/query-report.md\n`);
      expect(report.failure).toBeUndefined();
    }, 0);
  },
);
