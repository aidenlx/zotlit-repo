import { Context, Effect, FileSystem, Layer, PlatformError } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { requireElectronRemote } from "@zotlit/obsidian-desktop/require.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { acceptedTokenizerVersion } from "@zotlit/resource-pack/pins.ts";
import type { SearchTokenizerFile } from "@zotlit/zotero-reads/desktop/replica-driver-node.ts";
import { loadSearchTokenizer } from "@zotlit/zotero-reads/desktop/search-tokenizer.ts";

import { coreEntry } from "#obsidian/managed-binary/core-entry.ts";
import { ResourcePackPlatform } from "#obsidian/managed-binary/pack-platform.ts";

export type SearchTokenizerStatus =
  | { readonly kind: "ready"; readonly file: SearchTokenizerFile }
  | { readonly kind: "unsupported-platform"; readonly platform: string }
  | { readonly kind: "failed"; readonly detail: string };

export class SearchTokenizer extends Context.Service<
  SearchTokenizer,
  {
    /** The library that this start of the plugin uses. The first read writes the file and loads it one time as a test. */
    readonly status: Effect.Effect<SearchTokenizerStatus>;
  }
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

const failed = (message: string, detail: string, library: string) =>
  Effect.logWarning(message).pipe(
    Effect.annotateLogs({ library, detail }),
    withLogCategory("managed-binary", "search-tokenizer"),
    Effect.as({ kind: "failed", detail } satisfies SearchTokenizerStatus),
  );

export const makeSearchTokenizer = Effect.fn("SearchTokenizer.make")(function* (
  device: SearchTokenizerDevice,
) {
  const fs = yield* FileSystem.FileSystem;
  const { core } = yield* ResourcePackPlatform;
  const name = `search-tokenizer-${device.platform}-${device.arch}`;
  const accepted = core.pin(name);
  const load = Effect.gen(function* () {
    if (accepted === null)
      return {
        kind: "unsupported-platform",
        platform: `${SYSTEM[device.platform] ?? device.platform} ${device.arch}`,
      } satisfies SearchTokenizerStatus;
    const entry = yield* coreEntry(core, {
      source: name,
      label: "Search Tokenizer",
    });
    const folder = yield* device.binDirectory;
    const library = join(folder, `${entry.sha256}.${SUFFIX[device.platform]}`);
    return yield* writeLibrary(library, entry).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.matchEffect({
        onFailure: (error) =>
          failed(
            "ZotLit could not write the Search Tokenizer",
            m.settings_search_tokenizer_unwritable({
              folder,
              error: messageOf(error),
            }),
            library,
          ),
        onSuccess: () =>
          Effect.try({
            try: () => probeLoad(library),
            catch: (cause) => messageOf(cause),
          }).pipe(
            Effect.as({
              kind: "ready",
              file: { library, version: acceptedTokenizerVersion(accepted) },
            } satisfies SearchTokenizerStatus),
            Effect.catch((error) =>
              failed(
                "The system refused to load the Search Tokenizer",
                m.settings_search_tokenizer_refused({ error }),
                library,
              ),
            ),
          ),
      }),
    );
  });
  const status = yield* Effect.cached(
    Effect.catchTag(load, "CorePackDamaged", ({ message }) =>
      Effect.succeed<SearchTokenizerStatus>({
        kind: "failed",
        detail: message,
      }),
    ),
  );
  return SearchTokenizer.of({
    status: status.pipe(Effect.withSpan("SearchTokenizer.status")),
  });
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
