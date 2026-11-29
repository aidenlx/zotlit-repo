import type { PackStatusApi } from "#obsidian/managed-binary/pack-status.ts";
import { Context, Effect, Layer, Stream } from "effect";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { requireElectronRemote } from "@zotlit/obsidian-desktop/require.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { refusalStatus } from "@zotlit/resource-pack/status.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";
import type { SearchTokenizerFile } from "@zotlit/zotero-reads/desktop/replica-driver-node.ts";
import { loadSearchTokenizer } from "@zotlit/zotero-reads/desktop/search-tokenizer.ts";

import { ResourcePackPlatform } from "#obsidian/managed-binary/pack-platform.ts";
import { makePackStatus } from "#obsidian/managed-binary/pack-status.ts";

export interface SearchTokenizerApi extends PackStatusApi {
  readonly library: Effect.Effect<SearchTokenizerFile | null>;
}

export class SearchTokenizer extends Context.Service<
  SearchTokenizer,
  SearchTokenizerApi
>()("zotlit/search-tokenizer/SearchTokenizer") {}

export interface SearchTokenizerDevice {
  readonly binDirectory: Effect.Effect<string>;
  readonly platform: string;
  readonly arch: string;
}

const SUFFIX: Readonly<Record<string, string>> = {
  darwin: "dylib",
  linux: "so",
  win32: "dll",
};

const SYSTEM: Readonly<Record<string, string>> = {
  darwin: "macOS",
  linux: "Linux",
  win32: "Windows",
};

interface Prepared {
  readonly status: PackBinaryStatus;
  readonly library: SearchTokenizerFile | null;
}

const refused = (status: PackBinaryStatus): Prepared => ({
  status,
  library: null,
});

const sha256Of = (path: string) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

const messageOf = (cause: unknown) =>
  Error.isError(cause) ? cause.message : String(cause);

function writeLibrary(path: string, bytes: Uint8Array, sha256: string): void {
  if (existsSync(path) && sha256Of(path) === sha256) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

function probeLoad(library: string): void {
  using sqlite = new DatabaseSync(":memory:", { allowExtension: true });
  loadSearchTokenizer(sqlite, library);
}

const notStarted = (message: string, detail: string, library: string) =>
  Effect.logWarning(message).pipe(
    Effect.annotateLogs({ library, detail }),
    withLogCategory("managed-binary", "search-tokenizer"),
    Effect.as(refused({ kind: "failed", detail })),
  );

export const makeSearchTokenizer = Effect.fn("SearchTokenizer.make")(function* (
  device: SearchTokenizerDevice,
) {
  const platform = yield* ResourcePackPlatform;
  const entry = `search-tokenizer-${device.platform}-${device.arch}`;
  const prepare = Effect.gen(function* () {
    const location = yield* platform.locate;
    if (!location) return refused({ kind: "pack-absent" });
    if (!(yield* platform.accepts(entry)))
      return refused({
        kind: "failed",
        detail: m.settings_search_tokenizer_unsupported({
          platform: `${SYSTEM[device.platform] ?? device.platform} ${device.arch}`,
        }),
      });
    const read = yield* platform.readEntry(location, entry);
    if (!read.ok) return refused(refusalStatus(read.failure));
    const library = join(
      yield* device.binDirectory,
      `${read.sha256}.${SUFFIX[device.platform]}`,
    );
    const written = yield* Effect.try({
      try: () => writeLibrary(library, read.bytes, read.sha256),
      catch: messageOf,
    }).pipe(Effect.flip, Effect.option);
    if (written._tag === "Some")
      return yield* notStarted(
        "ZotLit could not write the Search Tokenizer",
        m.settings_search_tokenizer_unwritable({
          folder: dirname(library),
          error: written.value,
        }),
        library,
      );
    const loaded = yield* Effect.try({
      try: () => probeLoad(library),
      catch: messageOf,
    }).pipe(Effect.flip, Effect.option);
    if (loaded._tag === "Some")
      return yield* notStarted(
        "The system refused to load the Search Tokenizer",
        m.settings_search_tokenizer_refused({ error: loaded.value }),
        library,
      );
    const { version } = yield* platform.accepted(entry);
    return {
      status: { kind: "ready", version: location.version },
      library: { library, version: Number.parseInt(version, 10) },
    } satisfies Prepared;
  });
  const { publish, check, checkChanged, current, changes } =
    yield* makePackStatus(Effect.map(prepare, ({ status }) => status));
  yield* platform.changes.pipe(
    Stream.runForEach(() => checkChanged),
    Effect.forkScoped({ startImmediately: true }),
  );
  return {
    check,
    current,
    changes,
    library: prepare.pipe(
      Effect.tap(({ status }) => publish(status)),
      Effect.map(({ library }) => library),
      Effect.withSpan("SearchTokenizer.library"),
    ),
  } satisfies SearchTokenizerApi;
});

export const layerSearchTokenizer = Layer.effect(
  SearchTokenizer,
  Effect.suspend(() =>
    makeSearchTokenizer({
      binDirectory: Effect.sync(() =>
        join(requireElectronRemote().app.getPath("userData"), "zotlit", "bin"),
      ),
      platform: process.platform,
      arch: process.arch,
    }),
  ),
);
