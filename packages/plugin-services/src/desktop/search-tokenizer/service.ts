import type { PackStatusApi } from "#obsidian/managed-binary/pack-entry.ts";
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
import type { SearchTokenizerFile } from "@zotlit/zotero-reads/desktop/replica-driver-node.ts";
import { loadSearchTokenizer } from "@zotlit/zotero-reads/desktop/search-tokenizer.ts";

import { isOutcome } from "#obsidian/managed-binary/pack-entry-state.ts";
import { makePackEntry } from "#obsidian/managed-binary/pack-entry.ts";
import { ResourcePackPlatform } from "#obsidian/managed-binary/pack-platform.ts";

export interface SearchTokenizerApi extends PackStatusApi {
  readonly library: Effect.Effect<SearchTokenizerFile | null>;
  readonly libraries: Stream.Stream<SearchTokenizerFile | null>;
  readonly unsupportedSystem: string | null;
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
    Effect.andThen(Effect.fail({ detail })),
  );

export const makeSearchTokenizer = Effect.fn("SearchTokenizer.make")(function* (
  device: SearchTokenizerDevice,
) {
  const fs = yield* FileSystem.FileSystem;
  const name = `search-tokenizer-${device.platform}-${device.arch}`;
  const system = `${SYSTEM[device.platform] ?? device.platform} ${device.arch}`;
  const accepted = (yield* ResourcePackPlatform).core.pin(name);
  const pathOf = (sha256: string) =>
    Effect.map(device.binDirectory, (folder) =>
      join(folder, `${sha256}.${SUFFIX[device.platform]}`),
    );
  const entry = yield* makePackEntry({
    pack: "core",
    source: name,
    label: "Search Tokenizer",
    unpinnedMessage: m.settings_search_tokenizer_unsupported({
      platform: system,
    }),
    watched: true,
    prepare: Effect.fnUntraced(function* (read) {
      const library = yield* pathOf(read.sha256);
      yield* writeLibrary(library, read).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.catch((error) =>
          notStarted(
            "ZotLit could not write the Search Tokenizer",
            m.settings_search_tokenizer_unwritable({
              folder: dirname(library),
              error: messageOf(error),
            }),
            library,
          ),
        ),
      );
      yield* Effect.try({
        try: () => probeLoad(library),
        catch: (cause) => messageOf(cause),
      }).pipe(
        Effect.catch((error) =>
          notStarted(
            "The system refused to load the Search Tokenizer",
            m.settings_search_tokenizer_refused({ error }),
            library,
          ),
        ),
      );
    }),
  });
  const libraryOf = (sha256: string): Effect.Effect<SearchTokenizerFile> =>
    Effect.map(pathOf(sha256), (library) => ({
      library,
      version: acceptedTokenizerVersion(accepted!),
    }));
  return {
    pack: entry.pack,
    check: entry.check,
    current: entry.current,
    changes: entry.changes,
    library: entry.read.pipe(
      Effect.flatMap(({ sha256 }) => libraryOf(sha256)),
      Effect.orElseSucceed(() => null),
      Effect.withSpan("SearchTokenizer.library"),
    ),
    libraries: entry.states.pipe(
      Stream.filter((state) => isOutcome(state)),
      Stream.mapEffect((state) =>
        state.state === "ready"
          ? libraryOf(state.sha256)
          : Effect.succeed(null),
      ),
    ),
    unsupportedSystem: accepted === null ? system : null,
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
