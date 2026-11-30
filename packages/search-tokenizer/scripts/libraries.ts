import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const LIBRARIES_DIR = resolve(import.meta.dirname, "../libraries");

export interface LibraryTarget {
  readonly name: string;
  readonly platform: "darwin" | "linux" | "win32";
  readonly arch: "arm64" | "x64";
  readonly file: string;
}

const SUFFIX = { darwin: "dylib", linux: "so", win32: "dll" } as const;

export const LIBRARY_TARGETS: readonly LibraryTarget[] = (
  ["darwin", "linux", "win32"] as const
).flatMap((platform) =>
  (["arm64", "x64"] as const).map((arch) => {
    const name = `search-tokenizer-${platform}-${arch}`;
    return { name, platform, arch, file: `${name}.${SUFFIX[platform]}` };
  }),
);

export const SQLITE_ENGINE = {
  name: "sqlite-engine",
  file: "sqlite-engine.wasm",
} as const;

export const LOCAL_BUILD = "local";

export interface CiBuild {
  readonly run: string;
  readonly revision: string;
  readonly sourceDigest?: string;
}

export type Provenance = Readonly<
  Record<string, CiBuild | typeof LOCAL_BUILD | null>
>;

export function readProvenance(directory = LIBRARIES_DIR): Provenance {
  return JSON.parse(
    readFileSync(join(directory, "provenance.json"), "utf8"),
  ) as Provenance;
}

export function hostLibrary(
  platform: string = process.platform,
  arch: string = process.arch,
): string | null {
  const target = LIBRARY_TARGETS.find(
    (candidate) => candidate.platform === platform && candidate.arch === arch,
  );
  return target && readProvenance()[target.name] !== null
    ? join(LIBRARIES_DIR, target.file)
    : null;
}
