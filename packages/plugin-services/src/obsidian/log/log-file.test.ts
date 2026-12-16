import { Cause, DateTime, Effect, Layer } from "effect";
import { strFromU8, unzipSync } from "fflate";
import type { DataAdapter, Plugin } from "obsidian";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { layerVaultFrom } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import {
  currentLogOutputs,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { LogTimestamp } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { logLibrary } from "@zotlit/shared/logging";

import { layerLogging, layerLogOutput, LOG_FILENAME } from "./service.ts";
import { reportClearLogFile, saveLogArchive } from "./settings-rows.ts";

import { platformSettings } from "#__fixtures__/platform-settings.ts";
import { layerTestSettings } from "#__fixtures__/settings.ts";
import { PluginSettings } from "#obsidian/settings/service.ts";

const NOW = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-11-20T09:30:00.125Z"),
);
const WORKER_TIME = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2001-02-03T04:05:06.007Z"),
);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  resetMockPlatform();
});

const failure = () => {
  const error = new Error("disk full", { cause: "quota" });
  error.stack = "Error: disk full\n    at write (vault.ts:1:1)";
  return error;
};

async function logFileLines(
  records: readonly Effect.Effect<void>[],
): Promise<string[]> {
  const appended: string[] = [];
  const adapter = stubService<DataAdapter>("Adapter", {
    stat: async () => null,
    write: async () => {},
    append: async (_path, data) => {
      appended.push(data);
    },
  });
  const plugin = stubService<Plugin>("Plugin", {
    app: stubService<Plugin["app"]>("App", {
      vault: stubService<Plugin["app"]["vault"]>("Vault", { adapter }),
    }),
    manifest: stubService<Plugin["manifest"]>("Manifest", {
      id: "zotlit",
      dir: "zotlit",
    }),
    loadData: async () => ({
      __VERSION__: 11,
      "log.level": "trace",
      "log.to-file": true,
    }),
    saveData: async () => {},
  });
  const stack = new AsyncDisposableStack();
  const graph = buildRuntime(
    layerLogging.pipe(
      Layer.provide(layerLogOutput(plugin.manifest.dir, adapter)),
      Layer.provideMerge(
        layerTestSettings(plugin, { definition: platformSettings }),
      ),
    ),
    stack,
  );
  await graph.context();
  await vi.waitFor(
    () => {
      graph.runSync(Effect.logTrace("probe"));
      expect(appended.join("")).toContain('"message":"probe"');
    },
    { timeout: 10_000, interval: 200 },
  );
  appended.length = 0;
  vi.setSystemTime(NOW);
  for (const record of records) graph.runSync(record);
  await stack.disposeAsync();
  return appended
    .join("")
    .split("\n")
    .filter((line) => line.length > 0)
    .filter((line) => !line.includes('"message":"probe"'));
}

it("writes a record with a value it cannot read to the console and the log file, with a marker in its place", async () => {
  using consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
  using consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const loop: Record<string, unknown> = { name: "loop" };
  loop["self"] = loop;
  class Snapshot {
    toJSON(): never {
      throw new Error("The snapshot is gone");
    }
  }
  const { proxy: watched, revoke } = Proxy.revocable({}, {});
  revoke();

  const lines = await logFileLines([
    Effect.logWarning("Saved {item} from {snapshot}").pipe(
      Effect.annotateLogs({
        item: "ABCD2345",
        loop,
        snapshot: new Snapshot(),
        watched,
      }),
    ),
  ]);

  expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
    expect.objectContaining({
      message: 'Saved "ABCD2345" from "[unreadable]"',
      properties: {
        item: "ABCD2345",
        loop: "[unreadable]",
        snapshot: "[unreadable]",
        watched: "[unreadable]",
      },
    }),
  ]);
  expect(consoleWarn.mock.calls).toContainEqual(
    expect.arrayContaining([expect.stringMatching(/WRN.*Saved %o from %o/)]),
  );
  expect(consoleError).not.toHaveBeenCalled();
});

it("writes the same JSON lines as LogTape 2.1.0's JSON-lines formatter", async () => {
  const lines = await logFileLines([
    Effect.logInfo("Opened Zotero database"),
    Effect.logWarning("Unknown tag type {type}").pipe(
      Effect.annotateLogs({ type: 99 }),
    ),
    Effect.logInfo("Moved {from} to {to}").pipe(
      Effect.annotateLogs({ from: "a.md", to: "b.md" }),
      withLogCategory("notes"),
    ),
    Effect.logDebug("Kept {{braces}} and {missing}"),
    Effect.logDebug({ id: 1, name: "item" }),
    Effect.logInfo("Saved", 42, "extra"),
    Effect.logInfo("Timed").pipe(Effect.withLogSpan("load")),
    Effect.logError("Write failed").pipe(
      Effect.annotateLogs({ error: failure() }),
      withLogCategory("citations", "export"),
    ),
    Effect.logError("Refresh failed", Cause.fail(failure())),
    Effect.logWarning("Unknown tag type {type}").pipe(
      Effect.annotateLogs({ type: 7 }),
      Effect.provideService(LogTimestamp, WORKER_TIME),
      withLogCategory("zotlit", "db", "tags"),
    ),
    Effect.logFatal("Lost {library.name}").pipe(
      Effect.annotateLogs({ library: { name: "My Library" } }),
    ),
    Effect.sync(() =>
      logLibrary({
        level: "warn",
        category: ["zotlit", "db", "creators"],
        message: "Creator {id} has no name",
        properties: { id: 5 },
      }),
    ),
  ]);

  expect(lines).toEqual([
    '{"@timestamp":"2026-11-20T09:30:00.125Z","level":"INFO","message":"Opened Zotero database","logger":"zotlit.obsidian","properties":{}}',
    '{"@timestamp":"2026-11-20T09:30:00.125Z","level":"WARN","message":"Unknown tag type 99","logger":"zotlit.obsidian","properties":{"type":99}}',
    '{"@timestamp":"2026-11-20T09:30:00.125Z","level":"INFO","message":"Moved \\"a.md\\" to \\"b.md\\"","logger":"zotlit.obsidian.notes","properties":{"from":"a.md","to":"b.md"}}',
    '{"@timestamp":"2026-11-20T09:30:00.125Z","level":"DEBUG","message":"Kept {braces} and undefined","logger":"zotlit.obsidian","properties":{}}',
    '{"@timestamp":"2026-11-20T09:30:00.125Z","level":"DEBUG","message":"{\\"id\\":1,\\"name\\":\\"item\\"}","logger":"zotlit.obsidian","properties":{"message":{"id":1,"name":"item"}}}',
    '{"@timestamp":"2026-11-20T09:30:00.125Z","level":"INFO","message":"Saved","logger":"zotlit.obsidian","properties":{"details":[42,"extra"]}}',
    '{"@timestamp":"2026-11-20T09:30:00.125Z","level":"INFO","message":"Timed","logger":"zotlit.obsidian","properties":{"spans":{"load":0}}}',
    '{"@timestamp":"2026-11-20T09:30:00.125Z","level":"ERROR","message":"Write failed","logger":"zotlit.obsidian.citations.export","properties":{"error":{"name":"Error","message":"disk full","stack":"Error: disk full\\n    at write (vault.ts:1:1)","cause":"quota"}}}',
    '{"@timestamp":"2026-11-20T09:30:00.125Z","level":"ERROR","message":"Refresh failed","logger":"zotlit.obsidian","properties":{"error":{"name":"Error","message":"disk full","stack":"Error: disk full\\n    at write (vault.ts:1:1)","cause":"quota"}}}',
    '{"@timestamp":"2001-02-03T04:05:06.007Z","level":"WARN","message":"Unknown tag type 7","logger":"zotlit.db.tags","properties":{"type":7}}',
    '{"@timestamp":"2026-11-20T09:30:00.125Z","level":"FATAL","message":"Lost \\"My Library\\"","logger":"zotlit.obsidian","properties":{"library":{"name":"My Library"}}}',
    '{"@timestamp":"2026-11-20T09:30:00.125Z","level":"WARN","message":"Creator 5 has no name","logger":"zotlit.db.creators","properties":{"id":5}}',
  ]);
});

function vaultAdapter(vault: MemoryVault): DataAdapter {
  return stubService<DataAdapter>("Adapter", {
    stat: async (path) => {
      const text = vault.contents.get(path);
      if (text === undefined) return null;
      const size = new TextEncoder().encode(text).length;
      return { type: "file", ctime: 0, mtime: 0, size };
    },
    read: (path) => vault.adapter.read(path),
    write: async (path, data) => {
      vault.contents.set(path, data);
    },
    append: async (path, data) => {
      vault.contents.set(path, (vault.contents.get(path) ?? "") + data);
    },
  });
}

async function startPlugin(vault: MemoryVault) {
  const adapter = vaultAdapter(vault);
  const plugin = stubService<Plugin>("Plugin", {
    app: stubService<Plugin["app"]>("App", {
      vault: stubService<Plugin["app"]["vault"]>("Vault", { adapter }),
    }),
    manifest: stubService<Plugin["manifest"]>("Manifest", {
      id: "zotlit",
      dir: "zotlit",
    }),
    loadData: async () => ({
      __VERSION__: 11,
      "log.level": "info",
      "log.to-file": true,
    }),
    saveData: async () => {},
  });
  const stack = new AsyncDisposableStack();
  const graph = buildRuntime(
    layerLogging.pipe(
      Layer.provide(layerLogOutput(plugin.manifest.dir, adapter)),
      Layer.provideMerge(
        layerTestSettings(plugin, { definition: platformSettings }),
      ),
    ),
    stack,
  );
  await graph.context();
  await vi.waitFor(() => expect(currentLogOutputs().sinks).toHaveLength(2));
  return {
    log: (message: string) => graph.runSync(Effect.logWarning(message)),
    setLevel: async (level: "debug") => {
      const settings = graph.runSync(PluginSettings);
      await graph.runPromise(settings.update({ "log.level": level }));
      await vi.waitFor(() =>
        expect(vault.contents.get(LOG_PATH)).toContain(
          '"message":"before level change"',
        ),
      );
    },
    saveArchive: async () => {
      await graph.runPromise(
        saveLogArchive(LOG_PATH).pipe(
          Effect.provide([layerVaultFrom(vault), testNotifier().layer]),
        ),
      );
    },
    written: (message: string) =>
      vi.waitFor(
        () =>
          expect(vault.contents.get(LOG_PATH)).toContain(
            `"message":${JSON.stringify(message)}`,
          ),
        { timeout: 3000 },
      ),
    clear: async (notifier: ReturnType<typeof testNotifier>) => {
      await graph.runPromise(
        reportClearLogFile(adapter, LOG_PATH, Effect.succeed(true)).pipe(
          Effect.provide(notifier.layer),
        ),
      );
    },
    close: () => stack.disposeAsync(),
  };
}

const LOG_PATH = `zotlit/${LOG_FILENAME}`;

const archivedMessages = (vault: MemoryVault) => {
  const [archive] = [...vault.binaries.values()];
  return strFromU8(unzipSync(new Uint8Array(archive!))[LOG_FILENAME]!)
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => (JSON.parse(line) as { message: string }).message);
};

it("saves an archive with the records from before a restart and a level change", async () => {
  setMockPlatform({ isMobile: true });
  const vault = new MemoryVault();

  const first = await startPlugin(vault);
  first.log("before restart");
  await first.close();

  const second = await startPlugin(vault);
  second.log("before level change");
  await second.setLevel("debug");
  second.log("after level change");
  await second.written("after level change");
  await second.saveArchive();
  await second.close();

  expect(archivedMessages(vault)).toEqual([
    "before restart",
    "before level change",
    "after level change",
  ]);
});

it("saves an archive with only the records written after a clear", async () => {
  setMockPlatform({ isMobile: true });
  const vault = new MemoryVault();
  const notifier = testNotifier();

  const plugin = await startPlugin(vault);
  plugin.log("before clear");
  await plugin.written("before clear");
  await plugin.clear(notifier);
  expect(vault.contents.get(LOG_PATH)).toBe("");
  expect(notifier.notices.map((notice) => notice.messages)).toEqual([
    [m.notice_log_file_cleared()],
  ]);

  plugin.log("after clear");
  await plugin.written("after clear");
  await plugin.saveArchive();
  await plugin.close();

  expect(archivedMessages(vault)).toEqual(["after clear"]);
});
