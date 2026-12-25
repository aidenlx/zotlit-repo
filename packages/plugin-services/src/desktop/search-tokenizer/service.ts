import type { PackStatusApi } from "#obsidian/managed-binary/pack-status.ts";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  PlatformError,
  Stream,
} from "effect";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { requireElectronRemote } from "@zotlit/obsidian-desktop/require.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { acceptedTokenizerVersion } from "@zotlit/resource-pack/pins.ts";
import { refusalStatus } from "@zotlit/resource-pack/status.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";
import type { SearchTokenizerFile } from "@zotlit/zotero-reads/desktop/replica-driver-node.ts";
import { loadSearchTokenizer } from "@zotlit/zotero-reads/desktop/search-tokenizer.ts";

import { ResourcePackPlatform } from "#obsidian/managed-binary/pack-platform.ts";
import { makePackStatus } from "#obsidian/managed-binary/pack-status.ts";

export interface SearchTokenizerApi extends PackStatusApi {
  readonly library: Effect.Effect<SearchTokenizerFile | null>;
  readonly unsupported: Effect.Effect<string | null>;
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

const sha256Of = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const messageOf = (cause: unknown): string =>
  PlatformError.isPlatformError(cause) && cause.cause !== undefined
    ? messageOf(cause.cause)
    : Error.isError(cause)
      ? cause.message
      : String(cause);

const writeLibrary = Effect.fn("SearchTokenizer.writeLibrary")(function* (
  path: string,
  { bytes, sha256 }: { readonly bytes: Uint8Array; readonly sha256: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const onDisk = fs
    .readFile(path)
    .pipe(Effect.map((current) => sha256Of(current)));
  const present = yield* onDisk.pipe(
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)),
  );
  if (present === sha256) return;
  yield* fs.makeDirectory(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${randomUUID()}.zotlit-tmp`);
  yield* fs.writeFile(temporary, bytes).pipe(
    Effect.andThen(fs.rename(temporary, path)),
    Effect.tapCause(() => fs.remove(temporary, { force: true })),
    Effect.uninterruptible,
    Effect.catch((error) =>
      onDisk.pipe(
        Effect.orElseSucceed(() => null),
        Effect.flatMap((written) =>
          written === sha256 ? Effect.void : Effect.fail(error),
        ),
      ),
    ),
  );
});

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
  const platform = (yield* ResourcePackPlatform).core;
  const fs = yield* FileSystem.FileSystem;
  const entry = `search-tokenizer-${device.platform}-${device.arch}`;
  const unsupported = Effect.map(platform.accepts(entry), (accepted) =>
    accepted
      ? null
      : `${SYSTEM[device.platform] ?? device.platform} ${device.arch}`,
  );
  const prepare = Effect.gen(function* () {
    const location = yield* platform.locate;
    if (!location) return refused({ kind: "pack-absent" });
    const missing = yield* unsupported;
    if (missing !== null)
      return refused({
        kind: "failed",
        detail: m.settings_search_tokenizer_unsupported({ platform: missing }),
      });
    const read = yield* platform.readEntry(location, entry);
    if (!read.ok) return refused(refusalStatus(read.failure));
    const binDirectory = yield* device.binDirectory;
    const library = join(
      binDirectory,
      `${read.sha256}.${SUFFIX[device.platform]}`,
    );
    const written = yield* writeLibrary(library, read).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.mapError((error) => messageOf(error)),
      Effect.flip,
      Effect.option,
    );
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
    const accepted = yield* platform.accepted(entry);
    const version = acceptedTokenizerVersion(accepted);
    return {
      status: { kind: "ready", version: location.version },
      library: { library, version },
    } satisfies Prepared;
  });
  const { pack, publish, check, checkChanged, current, changes } =
    yield* makePackStatus(
      "core",
      Effect.map(prepare, ({ status }) => status),
    );
  yield* platform.changes.pipe(
    Stream.runForEach(() => checkChanged),
    Effect.forkScoped({ startImmediately: true }),
  );
  return {
    pack,
    check,
    current,
    changes,
    library: prepare.pipe(
      Effect.tap(({ status }) => publish(status)),
      Effect.map(({ library }) => library),
      Effect.withSpan("SearchTokenizer.library"),
    ),
    unsupported: unsupported.pipe(
      Effect.withSpan("SearchTokenizer.unsupported"),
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
