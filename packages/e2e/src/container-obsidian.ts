import { execFile, spawn } from "node:child_process";
import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { refuseAgentOnHost } from "@zotlit/scripts/host-obsidian";
import type { CdpSession } from "@zotlit/scripts/obsidian-cdp";
import {
  DEFAULT_CDP_PORT,
  openCdpSession,
  listObsidianWindows,
} from "@zotlit/scripts/obsidian-cdp";
import {
  createObsidianCall,
  obsidianCliSocketPath,
  obsidianUserData,
} from "@zotlit/scripts/obsidian-cli";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import type { GpuFeatureStatus } from "./gpu-mode.ts";
import {
  GPU_ENV,
  GPU_LAUNCH,
  featuresOffGpu,
  gpuRequested,
} from "./gpu-mode.ts";
import { OBSIDIAN_VERSION, OBSIDIAN_VERSION_PAIR } from "./obsidian-version.ts";
import { e2eResultsDir } from "./results-dir.ts";

const execFileAsync = promisify(execFile);
export const HOST_VAULT = "0123456789abcdef";

export function obsidianLaunch(): { binary: string; args: string[] } {
  const native = process.env.ZOTLIT_E2E_NATIVE_OBSIDIAN;
  return {
    binary: native ?? "/opt/obsidian/obsidian",
    args: [
      `--user-data-dir=${obsidianUserData()}`,
      ...(native ? [] : ["--no-sandbox"]),
    ],
  };
}

export default async function setup() {
  const native = process.env.ZOTLIT_E2E_NATIVE_OBSIDIAN;
  if (!process.env.ZOTLIT_RUN_CONTAINER && !native)
    throw new Error(
      "The End-to-end Run runs in its Run Container. Start it from the repo root with `pnpm e2e`.",
    );
  refuseAgentOnHost("The End-to-end Run on ZOTLIT_E2E_NATIVE_OBSIDIAN");
  if (process.env.ZOTLIT_E2E_OBSIDIAN_READY) return;
  const root = await getWorkspaceRoot(import.meta.dirname);
  const profile = obsidianUserData();
  const vault = join(profile, "bootstrap-vault");
  const log = join(e2eResultsDir(), "obsidian.log");
  const call = createObsidianCall({
    socketPath: obsidianCliSocketPath(),
    timeoutMs: 1_000,
  });

  try {
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    await writeFile(
      join(profile, "obsidian.json"),
      JSON.stringify({
        cli: true,
        frame: "native",
        updateDisabled: true,
        vaults: { [HOST_VAULT]: { path: vault, ts: 0, open: true } },
      }),
    );
    await using output = await open(log, "w");
    const launch = obsidianLaunch();
    const gpu = !native && gpuRequested(process.env);
    const child = spawn(
      launch.binary,
      [
        ...launch.args,
        ...(gpu ? GPU_LAUNCH.args : []),
        ...(native
          ? [
              "--enable-logging=stderr",
              "--log-level=0",
              "--enable-features=LogJsConsoleMessages",
              ...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
            ]
          : []),
        `--remote-debugging-port=${DEFAULT_CDP_PORT}`,
      ],
      {
        stdio: ["ignore", output.fd, output.fd],
        env: gpu ? { ...process.env, ...GPU_LAUNCH.env } : process.env,
      },
    );
    let launchError: Error | undefined;
    child.on("error", (error) => {
      launchError = error;
    });
    child.unref();

    const deadline = performance.now() + 30_000;
    let version: string | undefined;
    while (performance.now() < deadline) {
      if (launchError) throw launchError;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `Obsidian exited (${child.exitCode ?? child.signalCode})`,
        );
      }
      version = await call(["version"]).catch(() => undefined);
      if (version === OBSIDIAN_VERSION_PAIR) break;
      await delay(250);
    }
    if (version !== OBSIDIAN_VERSION_PAIR) {
      throw new Error(
        `Expected Obsidian ${OBSIDIAN_VERSION_PAIR}; got ${version ?? "no CLI reply"}`,
      );
    }

    await call([
      `vault=${HOST_VAULT}`,
      "eval",
      `code=localStorage.setItem("most-recently-installed-version", ${JSON.stringify(OBSIDIAN_VERSION)});localStorage.setItem("enable-plugin-${HOST_VAULT}", "true");true`,
    ]);
    await checkPaint(root);
    if (gpu) await checkGpu(call);
    process.env.ZOTLIT_E2E_OBSIDIAN_READY = "1";
  } catch (cause) {
    throw new Error(`Obsidian setup failed. See ${log}`, { cause });
  }
}

async function checkGpu(
  call: (args: string[]) => Promise<string>,
): Promise<void> {
  const reply = await call([
    `vault=${HOST_VAULT}`,
    "eval",
    'code=JSON.stringify(require("@electron/remote").app.getGPUFeatureStatus())',
  ]);
  const off = featuresOffGpu(
    JSON.parse(reply.slice(reply.indexOf("{"))) as GpuFeatureStatus,
  );
  if (off.length > 0)
    throw new Error(
      `${GPU_ENV}=1, but Obsidian does not draw on the GPU (${off.join(", ")}). Run without ${GPU_ENV} to draw in software.`,
    );
}

async function checkPaint(root: string): Promise<void> {
  const window = (await listObsidianWindows(DEFAULT_CDP_PORT)).find(
    (candidate) => candidate.vault === HOST_VAULT,
  );
  if (!window)
    throw new Error("Obsidian CDP could not find the bootstrap vault");
  using cdp = await openCdpSession(window.webSocketDebuggerUrl);
  await paintCheck(cdp, async () => {
    const { stdout } = await execFileAsync(process.execPath, [
      join(root, "packages/scripts/scripts/obsidian-cli.ts"),
      "--shot",
      join(e2eResultsDir(), "display.png"),
      "--selector",
      "#run-container-paint",
      "--sample",
      "10,10",
      `vault=${HOST_VAULT}`,
    ]);
    return stdout;
  });
}

export async function paintCheck(
  cdp: Pick<CdpSession, "send">,
  shoot: () => Promise<string>,
): Promise<void> {
  await cdp.send("Runtime.evaluate", {
    expression: `document.body.insertAdjacentHTML("beforeend", '<div id="run-container-paint" style="position:fixed;inset:0 auto auto 0;width:20px;height:20px;background:rgb(34, 85, 136);z-index:2147483647"></div>');new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
    awaitPromise: true,
  });
  const stdout = await shoot();
  if (!stdout.includes("rgb(34, 85, 136)")) {
    throw new Error(
      `The window did not paint the expected color: ${stdout.trim()}`,
    );
  }
  await cdp.send("Runtime.evaluate", {
    expression: 'document.getElementById("run-container-paint").remove()',
  });
}
