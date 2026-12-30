import { Effect, FileSystem, PlatformError } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

import { requireElectronRemote } from "@zotlit/obsidian-desktop/require.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type { AcceptedEntry } from "@zotlit/resource-pack/pins.ts";

import { ResourcePackPlatform } from "#obsidian/managed-binary/pack-platform.ts";
import { requiredEntry } from "#obsidian/managed-binary/required-entry.ts";

export interface PackLibraryDevice {
  readonly binDirectory: Effect.Effect<string>;
  readonly platform: string;
  readonly arch: string;
}

export const desktopDevice = (): PackLibraryDevice => ({
  binDirectory: Effect.sync(() =>
    join(requireElectronRemote().app.getPath("userData"), "zotlit", "bin"),
  ),
  platform: process.platform,
  arch: process.arch,
});

export interface PackLibraryRequest {
  readonly name: string;
  readonly label: string;
  readonly suffix: string | undefined;
  readonly load: (library: string) => void;
}

export type PackLibrary =
  | {
      readonly kind: "ready";
      readonly library: string;
      readonly entry: AcceptedEntry;
    }
  | { readonly kind: "unsupported-platform"; readonly platform: string }
  | { readonly kind: "pack-damaged"; readonly error: string }
  | {
      readonly kind: "unwritable";
      readonly folder: string;
      readonly error: string;
    }
  | { readonly kind: "refused"; readonly error: string };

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

const writeLibrary = Effect.fn("PackLibrary.write")(function* (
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

export const makePackLibrary = Effect.fn("PackLibrary.make")(function* (
  { binDirectory, platform, arch }: PackLibraryDevice,
  { name, label, suffix, load }: PackLibraryRequest,
) {
  const fs = yield* FileSystem.FileSystem;
  const { required } = yield* ResourcePackPlatform;
  const source = `${name}-${platform}-${arch}`;
  const entry = required.pin(source);
  const failed = (
    failure: Extract<PackLibrary, { kind: "unwritable" | "refused" }>,
    { message, library }: { message: string; library: string },
  ) =>
    Effect.logWarning(message).pipe(
      Effect.annotateLogs({ library, detail: failure.error }),
      withLogCategory("managed-binary", name),
      Effect.as(failure),
    );
  const open: Effect.Effect<PackLibrary> = Effect.gen(function* () {
    if (entry === null)
      return {
        kind: "unsupported-platform",
        platform: `${SYSTEM[platform] ?? platform} ${arch}`,
      } as const;
    const { bytes } = yield* requiredEntry(required, { source, label });
    const folder = yield* binDirectory;
    const { sha256 } = entry;
    const library = join(folder, `${sha256}.${suffix}`);
    return yield* writeLibrary(library, { bytes, sha256 }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.matchEffect({
        onFailure: (error) =>
          failed(
            { kind: "unwritable", folder, error: messageOf(error) },
            { message: `ZotLit could not write the ${label}`, library },
          ),
        onSuccess: () =>
          Effect.try({
            try: () => load(library),
            catch: (cause) => messageOf(cause),
          }).pipe(
            Effect.as({ kind: "ready", library, entry } as const),
            Effect.catch((error) =>
              failed(
                { kind: "refused", error },
                {
                  message: `The system refused to load the ${label}`,
                  library,
                },
              ),
            ),
          ),
      }),
    );
  }).pipe(
    Effect.catchTag("RequiredPackDamaged", ({ message }) =>
      Effect.succeed({ kind: "pack-damaged", error: message } as const),
    ),
  );
  return yield* Effect.cached(open);
});
