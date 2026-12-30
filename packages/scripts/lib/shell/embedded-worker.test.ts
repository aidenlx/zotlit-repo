import type { Runtime } from "#runtime-table";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";

import { regex } from "@zotlit/config/regex";

import type { EmbeddedWorkerOptions } from "./embedded-worker.ts";
import { embeddedWorker } from "./embedded-worker.ts";

import { RUNTIMES } from "#runtime-table";

const ID = "virtual:scheduler-worker";

async function emptyManifest(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "zt-licences-"));
  const file = join(dir, "manifest.json");
  await writeFile(file, "[]");
  return file;
}

const DECLARED_NAME = regex("^[\\p{ID_Start}$_][\\p{ID_Continue}$]*$", "u");

async function workerModule(
  minify: boolean,
  form?: EmbeddedWorkerOptions["form"],
  {
    fixture = "scheduler-worker.ts",
    runtime = RUNTIMES.desktopWorker,
    licenceManifest,
    fill,
    pack,
  }: {
    fixture?: string;
    runtime?: Runtime;
    licenceManifest?: string;
    fill?: EmbeddedWorkerOptions["fill"];
    pack?: EmbeddedWorkerOptions["pack"];
  } = {},
): Promise<string> {
  const plugin = embeddedWorker({
    id: ID,
    entry: resolve(import.meta.dirname, "__fixtures__", fixture),
    runtime,
    form,
    licenceManifest,
    fill,
    pack,
    config: {
      mode: "production",
      define: {},
      minify,
      sourcemap: false,
      target: "es2025",
    },
  });
  const load = plugin.load as (
    this: unknown,
    id: string,
  ) => Promise<{ code: string }>;
  const { code } = await load.call(
    {
      addWatchFile: () => {},
      error: (message: string) => {
        throw new Error(message);
      },
    },
    `\0${ID}`,
  );
  return code;
}

const exportedValue = (module: string): unknown =>
  JSON.parse(module.replace(/^export default /, "").replace(/;$/, ""));

async function workerSource(
  minify: boolean,
  options?: Parameters<typeof workerModule>[2],
): Promise<string> {
  const module = await workerModule(minify, "string", options);
  return JSON.parse(
    module.replace(/^export default /, "").replace(/;$/, ""),
  ) as string;
}

describe("embeddedWorker", () => {
  it.each([false, true])(
    "keeps the bundle's declarations off the worker global (minify: %s)",
    async (minify) => {
      const source = await workerSource(minify);
      const hostSetImmediate = vi.fn(setImmediate);
      const done = Promise.withResolvers<void>();
      const scope = createContext({
        setImmediate: hostSetImmediate,
        clearImmediate,
        setTimeout,
        clearTimeout,
        reportDone: done.resolve,
      });
      const globalsBefore = Object.keys(scope);

      runInContext(source, scope);
      await done.promise;

      expect(scope.setImmediate).toBe(hostSetImmediate);
      expect(hostSetImmediate).toHaveBeenCalled();
      const added = Object.keys(scope).filter(
        (key) => !globalsBefore.includes(key),
      );
      expect(added.filter((key) => DECLARED_NAME.test(key))).toEqual([]);
    },
  );

  it("keeps the deflated text in a function body until it is called", async () => {
    const module = await workerModule(true, "deflated");
    const thunk = runInContext(
      module.replace(/^export default /, "").replace(/;$/, ""),
      createContext({}),
    ) as () => string;
    expect(typeof thunk).toBe("function");
    expect(thunk()).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(inflateRawSync(Buffer.from(thunk(), "base64")).toString()).toBe(
      await workerSource(true),
    );
  });

  it("gives the text inline as a script, with no pack", async () => {
    const module = await workerModule(true, "script");
    expect(exportedValue(module)).toEqual({
      kind: "inline",
      text: await workerSource(true),
    });
  });

  it("writes the text and its pin as a Pack Entry, and gives main.js only the pin", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zt-pack-entries-"));
    const module = await workerModule(true, "script", {
      pack: { dir, version: "2.3.0" },
    });
    const text = await readFile(join(dir, "scheduler-worker.js"), "utf8");
    const sha256 = createHash("sha256").update(text).digest("hex");
    expect(text).toBe(await workerSource(true));
    expect(
      JSON.parse(await readFile(join(dir, "scheduler-worker.json"), "utf8")),
    ).toEqual({ version: "2.3.0", sha256 });
    expect(exportedValue(module)).toEqual({
      kind: "pack",
      entry: { name: "scheduler-worker", version: "2.3.0", sha256 },
    });
    expect(module).not.toContain("reportDone");
  });

  it("stops the build of a Web Worker root that requires a Node built-in", async () => {
    await expect(
      workerModule(false, "deflated", {
        fixture: "requires-node-worker.ts",
        runtime: RUNTIMES.webWorker,
      }),
    ).rejects.toThrow(
      'worker.js requires "node:path", which a Web Worker does not give',
    );
  });

  it.each([["Temporal", "floor-global-worker.ts"]])(
    "stops the build of a Web Worker root that reads %s with no fill before it",
    async (api, fixture) => {
      const failure = await workerModule(false, "deflated", {
        fixture,
        runtime: RUNTIMES.webWorker,
      }).catch(String);
      expect(failure).toContain(
        `worker.js reads the free global "${api}", which a Web Worker does not give`,
      );
      expect(failure).toContain(
        "; give the root `fill` in its EmbeddedWorkerOptions, which starts it after the floor fill, or write the code without this API",
      );
    },
  );

  it("runs no module of a root with a fill before the fill loads it", async () => {
    const source = await workerSource(false, {
      fixture: "floor-global-worker.ts",
      runtime: RUNTIMES.webWorker,
      fill: {
        start: resolve(import.meta.dirname, "__fixtures__/start-after-fill.ts"),
        scriptUrlGlobal: "pieceUrl",
      },
    });
    const fromEpochMilliseconds = vi.fn();
    const scope = createContext({});
    runInContext("delete globalThis.Temporal", scope);
    runInContext(source, scope);
    scope.Temporal = { Instant: { fromEpochMilliseconds } };
    await (scope.loadRest as () => Promise<unknown>)();
    expect(fromEpochMilliseconds).toHaveBeenCalledWith(0);
  });

  it("stops the build of a root that bundles a package with no licence file", async () => {
    await expect(
      workerModule(false, "deflated", {
        fixture: "unlicensed-package-worker.ts",
        runtime: RUNTIMES.webWorker,
        licenceManifest: await emptyManifest(),
      }),
    ).rejects.toThrow(
      /worker\.js bundles @sqlite\.org\/sqlite-wasm \S+, which ships no licence file/,
    );
  });
});
