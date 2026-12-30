import { parse as parseJsonc } from "jsonc-parser";
import { createHash, randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import type { CacheHost } from "@zotlit/config/pinned-file";
import { zotlitCache } from "@zotlit/config/pinned-file";

import { REPOSITORY_ROOT, treeDigest } from "./source-digest.ts";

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

export interface Binary {
  readonly name: string;
  readonly file: string;
}

export const TOKENIZER_BINARIES: readonly Binary[] = [
  ...LIBRARY_TARGETS,
  SQLITE_ENGINE,
];

export const ADDON_TARGETS: readonly LibraryTarget[] = (
  ["arm64", "x64"] as const
).map((arch) => {
  const name = `native-darwin-${arch}`;
  return { name, platform: "darwin", arch, file: `${name}.node` };
});

export const BINARIES: readonly Binary[] = [
  ...TOKENIZER_BINARIES,
  ...ADDON_TARGETS,
];

const targetOf =
  (targets: readonly LibraryTarget[]) =>
  (
    platform: string = process.platform,
    arch: string = process.arch,
  ): LibraryTarget | undefined =>
    targets.find(
      (candidate) => candidate.platform === platform && candidate.arch === arch,
    );

export const hostTarget = targetOf(LIBRARY_TARGETS);
export const hostAddonTarget = targetOf(ADDON_TARGETS);

export const SUMS = "SHA256SUMS";
export const DIGEST = "SOURCE_DIGEST";
export const RUN = "RUN";
export const REVISION = "REVISION";
export const LOCAL = "LOCAL";
export const COMMAND =
  "node packages/search-tokenizer/scripts/tokenizer-build.ts";

export interface TokenizerBuild {
  readonly digest: string;
  readonly local: boolean;
  readonly run: string | undefined;
  readonly revision: string | undefined;
  readonly sha256: Readonly<Record<string, string>>;
}

export interface BuildPlaces {
  readonly folder: string;
  readonly copies: string;
}

export const copiesDirectory = (host?: CacheHost): string =>
  join(zotlitCache(host), "tokenizer-builds");

export const PLACES: BuildPlaces = {
  folder: LIBRARIES_DIR,
  copies: copiesDirectory(),
};

const record = (directory: string, name: string): string | undefined =>
  existsSync(join(directory, name))
    ? readFileSync(join(directory, name), "utf8").trim()
    : undefined;

function parseSums(text: string): Map<string, string> {
  return new Map(
    text
      .split("\n")
      .map((line) => line.trim().split(/\s+\*?/u))
      .filter((fields): fields is [string, string] => fields.length === 2)
      .map(([sha256, file]) => [file, sha256]),
  );
}

function readBuild(directory: string): TokenizerBuild | null {
  const digest = record(directory, DIGEST);
  const sums = record(directory, SUMS);
  if (digest === undefined || sums === undefined) return null;
  return {
    digest,
    local: existsSync(join(directory, LOCAL)),
    run: record(directory, RUN),
    revision: record(directory, REVISION),
    sha256: Object.fromEntries(parseSums(sums)),
  };
}

export const sha256Of = (path: string): string =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

export type Checked =
  | { readonly ok: true; readonly build: TokenizerBuild }
  | { readonly ok: false; readonly detail: string };

export function checkBuild(directory: string, digest: string): Checked {
  const build = readBuild(directory);
  if (build === null)
    return { ok: false, detail: `it has no ${DIGEST} or no ${SUMS}` };
  if (build.digest !== digest)
    return {
      ok: false,
      detail: `it was built from the source digest ${build.digest}`,
    };
  const files = Object.keys(build.sha256);
  const known = new Set(BINARIES.map(({ file }) => file));
  const unknown = files.filter((file) => !known.has(file));
  if (unknown.length > 0)
    return { ok: false, detail: `${SUMS} lists ${unknown.join(", ")}` };
  const missing = build.local
    ? files.length === 0
      ? ["a binary"]
      : []
    : [
        ...BINARIES.map(({ file }) => file).filter(
          (file) => build.sha256[file] === undefined,
        ),
        ...[RUN, REVISION].filter(
          (name) => record(directory, name) === undefined,
        ),
      ];
  if (missing.length > 0)
    return { ok: false, detail: `it has no ${missing.join(", ")}` };
  for (const file of files) {
    const path = join(directory, file);
    if (!existsSync(path)) return { ok: false, detail: `it has no ${file}` };
    const actual = sha256Of(path);
    if (actual !== build.sha256[file])
      return {
        ok: false,
        detail: `${file} hashes to ${actual}, and ${SUMS} states ${build.sha256[file]}`,
      };
  }
  return { ok: true, build };
}

export function replaceDirectory(from: string, to: string): void {
  const temporary = join(dirname(to), `.${basename(to)}.${randomUUID()}`);
  cpSync(from, temporary, { recursive: true });
  rmSync(to, { recursive: true, force: true });
  renameSync(temporary, to);
}

export function placeCopy(
  name: string,
  digest: string,
  places: BuildPlaces,
): TokenizerBuild | null {
  const copy = join(places.copies, name);
  if (!existsSync(copy)) return null;
  const kept = checkBuild(copy, digest);
  if (!kept.ok) return null;
  replaceDirectory(copy, places.folder);
  return kept.build;
}

const refusal = (detail: string): Error =>
  new Error(`${detail}. Get the Tokenizer Build of this tree with: ${COMMAND}`);

const LIBRARIES_TASK = "@zotlit/search-tokenizer#libraries";
const LIBRARIES_INPUT = {
  mode: "jit",
  globs: ["$TURBO_ROOT$/packages/search-tokenizer/libraries/**"],
};

interface TurboTask {
  readonly dependsOn?: readonly string[];
  readonly inputs?: readonly (
    | string
    | { readonly mode?: string; readonly globs?: readonly string[] }
  )[];
}

export function undeclaredRead(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const {
    TURBO_HASH: hash,
    npm_lifecycle_event: name,
    npm_package_json: manifest,
  } = env;
  if (!hash || !name || !manifest) return undefined;
  const workspace = dirname(manifest);
  // A root lint loads the Vitest configs of the apps for their file lists, and its result holds nothing of the binaries.
  if (workspace === REPOSITORY_ROOT) return undefined;
  const config = join(workspace, "turbo.json");
  const { tasks = {} } = (
    existsSync(config) ? parseJsonc(readFileSync(config, "utf8")) : {}
  ) as { tasks?: Record<string, TurboTask> };
  const { dependsOn = [], inputs = [] } = tasks[name] ?? {};
  const missing = [
    ...(dependsOn.includes(LIBRARIES_TASK)
      ? []
      : [`"${LIBRARIES_TASK}" to its dependsOn`]),
    ...(inputs.some(
      (input) =>
        typeof input === "object" &&
        input.mode === LIBRARIES_INPUT.mode &&
        input.globs?.includes(LIBRARIES_INPUT.globs[0]!),
    )
      ? []
      : [`${JSON.stringify(LIBRARIES_INPUT)} to its inputs`]),
  ];
  return missing.length === 0
    ? undefined
    : `The Turbo task "${name}" reads the Tokenizer Build and does not declare it, so Turbo can give a cached result of other binaries. In ${config}, add ${missing.join(" and ")}`;
}

const isTreeFolder = (directory: string): boolean =>
  existsSync(dirname(directory)) &&
  realpathSync(dirname(directory)) === dirname(LIBRARIES_DIR);

export interface TreeBuild {
  readonly directory: string;
  readonly build: TokenizerBuild | null;
  readonly find: (file: string) => string | null;
  readonly file: (file: string) => string;
}

export function treeBuild({
  directory = PLACES.folder,
  copies = PLACES.copies,
}: {
  readonly directory?: string;
  readonly copies?: string;
} = {}): TreeBuild {
  const undeclared = isTreeFolder(directory) ? undeclaredRead() : undefined;
  if (undeclared !== undefined) throw new Error(undeclared);
  const digest = treeDigest();
  const places = { folder: directory, copies };
  const held = readBuild(directory);
  const build =
    held === null || held.digest === digest
      ? held
      : (placeCopy(digest, digest, places) ??
        placeCopy(`${digest}.local`, digest, places));
  if (build === null && held !== null)
    throw refusal(
      `${directory} holds the Tokenizer Build of the source digest ${held.digest}, and the source digest of this tree is ${digest}`,
    );
  const find = (file: string) =>
    build?.sha256[file] !== undefined && existsSync(join(directory, file))
      ? join(directory, file)
      : null;
  return {
    directory,
    build,
    find,
    file: (file) => {
      const path = find(file);
      if (path !== null) return path;
      throw refusal(
        `${directory} has no ${file}: it holds ${
          build === null
            ? "no Tokenizer Build"
            : build.local
              ? "a local build, which has only the libraries of this computer"
              : `the Tokenizer Build of the source digest ${build.digest} without it`
        }`,
      );
    },
  };
}

const hostFile = (target: LibraryTarget | undefined): string | null =>
  target === undefined ? null : treeBuild().find(target.file);

export const hostLibrary = (): string | null => hostFile(hostTarget());
export const hostAddon = (): string | null => hostFile(hostAddonTarget());

export const sqliteEngine = (): string => treeBuild().file(SQLITE_ENGINE.file);
