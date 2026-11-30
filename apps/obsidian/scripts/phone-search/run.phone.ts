import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { webkit } from "playwright-core";
import { describe, expect, it } from "vitest";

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
import { phoneQueries } from "./queries.ts";
import type { PhoneReport } from "./report.ts";
import {
  footprintOf,
  markdownOf,
  monitorSampled,
  parseSysmon,
  problemsOf,
} from "./report.ts";

const REPO = join(import.meta.dirname, "../../../..");
const MODE = process.env.PHONE_MODE ?? "phone";
const SIZES = (process.env.PHONE_SIZES ?? "6936,51690,99364")
  .split(",")
  .map(Number);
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

async function freshProcess(): Promise<void> {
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
    if ((await device([EVAL, PING, "20"])).status === 0) return;
  }
  throw new Error(
    "Obsidian on the phone did not answer after the relaunch; unlock the phone and keep Obsidian in the foreground",
  );
}

function library(size: number) {
  const papers = syntheticLibrary(size);
  const update = Math.min(5_000, Math.floor(size / 2));
  const queries = phoneQueries(papers);
  let seeded = syntheticApi(papers, ACCOUNT);
  return {
    papers,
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
  readonly sysmon: string;
  readonly launchedAt: number;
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
    const launchedAt =
      Math.floor(Temporal.Now.instant().epochMilliseconds / 1000) * 1000;
    await freshProcess();
    const expression = join(OUT, `expression-${size}.js`);
    writeFileSync(expression, pageExpression(server.base, job));
    const evaluated = await device([
      EVAL,
      expression,
      String(DEADLINE_SECONDS),
    ]);
    stop(monitor.pid);
    return {
      result: server.result(),
      sysmon: readFileSync(log, "utf8"),
      launchedAt,
      output: `exit ${evaluated.status}: ${evaluated.stdout.trim().slice(0, 2000)}`,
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
  readonly sysmon: string;
  readonly launchedAt: number;
  readonly output: string;
}> {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${server.base}_/page.html`);
    const output = JSON.stringify(
      await page.evaluate(pageExpression(server.base, job)),
    );
    return { result: server.result(), sysmon: "", launchedAt: 0, output };
  } finally {
    await browser.close();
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

describe.skipIf(MODE === "clean")(`the phone search pass (${MODE})`, () => {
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
        };
        const mac = await passInNode(server, files, {
          ...job,
          storage: "memory",
          queries: state.queries,
        });
        writeFileSync(join(OUT, `mac-${size}.json`), JSON.stringify(mac));
        expect(mac.summary.failure).toBeNull();
        expect(mac.answers).toHaveLength(state.queries.length);
        expect(mac.answers.some(({ hits }) => hits.length > 0)).toBe(true);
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
          storage: MODE === "phone" ? "opfs-sahpool" : "memory",
          poolDirectory: `/zotlit/phone-search-${size}-${Temporal.Now.instant().epochMilliseconds}`,
        } as const;
        const phone =
          MODE === "phone"
            ? await onPhone(server, size, deviceJob)
            : await inWebKit(server, deviceJob);
        const comparison = phone.result
          ? compareAnswers(phone.result.answers, mac.answers)
          : null;
        reports.push({
          size,
          device: phone.result?.summary ?? null,
          mac: mac.summary,
          comparison,
          footprint: footprintOf(
            parseSysmon(phone.sysmon),
            server.marks,
            phone.launchedAt,
          ),
          problems: [
            ...problemsOf(phone.result, comparison, SEARCH_BUDGET_MIB),
            ...(phone.result ? [] : [phone.output]),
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
});
