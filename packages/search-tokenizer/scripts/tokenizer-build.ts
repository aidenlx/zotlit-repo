#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { extname, join, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import type {
  BuildPlaces,
  LibraryTarget,
  TokenizerBuild,
} from "./libraries.ts";
import {
  BINARIES,
  checkBuild,
  COMMAND,
  DIGEST,
  hostAddonTarget,
  hostTarget,
  LOCAL,
  PLACES,
  placeCopy,
  replaceDirectory,
  REVISION,
  RUN,
  sha256Of,
  SUMS,
} from "./libraries.ts";
import { sourceDigest } from "./source-digest.ts";

const STORE =
  "https://github.com/aidenlx/zotlit-repo/releases/download/tokenizer-builds";

export const ARTIFACT = "ZOTLIT_TOKENIZER_ARTIFACT";

export const STORED_FILES: readonly string[] = [
  ...BINARIES.map(({ file }) => file),
  SUMS,
  DIGEST,
  RUN,
  REVISION,
];

export type StoreAnswer =
  | { readonly kind: "found"; readonly archive: Uint8Array }
  | { readonly kind: "absent" }
  | { readonly kind: "unreachable"; readonly detail: string };

export interface TokenizerStore {
  readonly url: (digest: string) => string;
  readonly get: (digest: string) => Promise<StoreAnswer>;
}

const assetUrl = (digest: string): string =>
  `${STORE}/search-tokenizer-${digest}.tar.gz`;

const detailOf = (error: unknown): string =>
  Error.isError(error)
    ? [error.message, error.cause === undefined ? [] : detailOf(error.cause)]
        .flat()
        .join(": ")
    : String(error);

export const githubStore = (
  fetchAsset: typeof fetch = fetch,
): TokenizerStore => ({
  url: assetUrl,
  get: async (digest) => {
    try {
      const response = await fetchAsset(assetUrl(digest));
      if (response.status === 404) return { kind: "absent" };
      if (!response.ok)
        return { kind: "unreachable", detail: `HTTP ${response.status}` };
      return {
        kind: "found",
        archive: new Uint8Array(await response.arrayBuffer()),
      };
    } catch (error) {
      return { kind: "unreachable", detail: detailOf(error) };
    }
  },
});

export type BuildReason =
  | { readonly kind: "absent"; readonly digest: string }
  | {
      readonly kind: "damaged";
      readonly digest: string;
      readonly detail: string;
    }
  | {
      readonly kind: "offline";
      readonly digest: string;
      readonly detail: string;
    }
  | {
      readonly kind: "artifact";
      readonly digest: string;
      readonly folder: string;
      readonly detail: string;
    };

export type BuildResult =
  | {
      readonly ok: true;
      readonly build: TokenizerBuild;
      readonly from: "folder" | "copy" | "store" | "artifact";
    }
  | {
      readonly ok: false;
      readonly reason: BuildReason;
      readonly message: string;
    };

export function unpack(archive: Uint8Array, folder: string): void {
  execFileSync("tar", ["-xzf", "-"], {
    cwd: folder,
    input: archive,
    stdio: ["pipe", "ignore", "pipe"],
  });
  checkStoredFiles(folder);
}

function checkStoredFiles(folder: string): void {
  const stored = new Set(STORED_FILES);
  const other = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => !(entry.isFile() && stored.has(entry.name)))
    .map(({ name }) => name);
  if (other.length > 0)
    throw new Error(
      `it holds ${other.join(", ")}, and a stored build holds only ${STORED_FILES.join(", ")}`,
    );
}

function keepCopy(temporary: string, copy: string): void {
  rmSync(copy, { recursive: true, force: true });
  try {
    renameSync(temporary, copy);
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true });
    if (!existsSync(copy)) throw error;
  }
}

const freshDirectory = (parent: string, name: string) => {
  mkdirSync(parent, { recursive: true });
  const directory = join(parent, `.${name}.${randomUUID()}`);
  mkdirSync(directory);
  return directory;
};

const nativeTriple = ({ platform, arch }: LibraryTarget) =>
  `${arch === "arm64" ? "aarch64" : "x86_64"}-${
    platform === "darwin"
      ? "apple-darwin"
      : platform === "win32"
        ? "pc-windows-msvc"
        : "unknown-linux-gnu"
  }`;

function reasonMessage(
  reason: BuildReason,
  { url = assetUrl, copies = PLACES.copies, target = hostTarget() } = {},
): string {
  const { digest } = reason;
  switch (reason.kind) {
    case "absent": {
      const local =
        target === undefined
          ? ""
          : ` To work before that, build the libraries of this computer with node packages/search-tokenizer/scripts/build-native.ts --target ${nativeTriple(target)} --out <folder>, then run: ${COMMAND} local <folder>/*`;
      return `The store has no Tokenizer Build for the source digest ${digest} (${url(digest)}). Push the branch and open a pull request: the CI workflow builds the Tokenizer Build of its tree and tests with it, and the store gets it when the tree reaches next.${local}`;
    }
    case "damaged":
      return `The Tokenizer Build of the source digest ${digest} from ${url(digest)} failed its check, so it was not used: ${reason.detail}. Run ${COMMAND} again; if it fails again, the stored asset is damaged.`;
    case "offline":
      return `The store of Tokenizer Builds is unreachable (${reason.detail}), and ${copies} has no copy of the Tokenizer Build of the source digest ${digest}. Connect to the network, then run: ${COMMAND}`;
    case "artifact":
      return `The Tokenizer Build in ${reason.folder} (${ARTIFACT}) failed its check for the source digest ${digest}, so it was not used: ${reason.detail}. Put the artifact search-tokenizer-libraries of the Tokenizer Build of this run in that folder.`;
  }
}

function refused(
  reason: BuildReason,
  store: TokenizerStore,
  places: BuildPlaces,
): BuildResult {
  rmSync(places.folder, { recursive: true, force: true });
  return {
    ok: false,
    reason,
    message: reasonMessage(reason, { url: store.url, copies: places.copies }),
  };
}

function localFallback(
  digest: string,
  places: BuildPlaces,
): BuildResult | null {
  const inFolder = checkBuild(places.folder, digest);
  if (inFolder.ok && inFolder.build.local)
    return { ok: true, build: inFolder.build, from: "folder" };
  const kept = placeCopy(`${digest}.local`, digest, places);
  return kept === null ? null : { ok: true, build: kept, from: "copy" };
}

function placeChecked(
  digest: string,
  places: BuildPlaces,
  fill: (temporary: string) => void,
): TokenizerBuild {
  const temporary = freshDirectory(places.copies, digest);
  try {
    fill(temporary);
    const checked = checkBuild(temporary, digest);
    if (!checked.ok) throw new Error(checked.detail);
    const copy = join(places.copies, digest);
    keepCopy(temporary, copy);
    replaceDirectory(copy, places.folder);
    return checked.build;
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
}

function fromArtifact(
  digest: string,
  store: TokenizerStore,
  { artifact: folder, ...places }: BuildPlaces & { readonly artifact: string },
): BuildResult {
  try {
    const build = placeChecked(digest, places, (temporary) => {
      cpSync(folder, temporary, { recursive: true });
      checkStoredFiles(temporary);
    });
    return { ok: true, build, from: "artifact" };
  } catch (error) {
    return refused(
      { kind: "artifact", digest, folder, detail: detailOf(error) },
      store,
      places,
    );
  }
}

export async function getTokenizerBuild(
  digest: string,
  store: TokenizerStore,
  places: BuildPlaces & { readonly artifact?: string | undefined } = PLACES,
): Promise<BuildResult> {
  const inFolder = checkBuild(places.folder, digest);
  if (inFolder.ok && !inFolder.build.local)
    return { ok: true, build: inFolder.build, from: "folder" };
  const kept = placeCopy(digest, digest, places);
  if (kept !== null) return { ok: true, build: kept, from: "copy" };
  const copy = join(places.copies, digest);
  rmSync(copy, { recursive: true, force: true });
  const answer = await store.get(digest);
  const { artifact } = places;
  if (answer.kind !== "found" && artifact !== undefined)
    return fromArtifact(digest, store, { ...places, artifact });
  if (answer.kind !== "found")
    return (
      localFallback(digest, places) ??
      refused(
        answer.kind === "absent"
          ? { kind: "absent", digest }
          : { kind: "offline", digest, detail: answer.detail },
        store,
        places,
      )
    );
  try {
    const build = placeChecked(digest, places, (temporary) =>
      unpack(answer.archive, temporary),
    );
    return { ok: true, build, from: "store" };
  } catch (error) {
    return refused(
      { kind: "damaged", digest, detail: detailOf(error) },
      store,
      places,
    );
  }
}

export type LocalResult =
  | { readonly ok: true; readonly build: TokenizerBuild }
  | { readonly ok: false; readonly message: string };

export async function placeLocalBuild(
  digest: string,
  libraries: readonly string[],
  {
    store,
    places = PLACES,
    target = hostTarget(),
  }: {
    readonly store: TokenizerStore;
    readonly places?: BuildPlaces;
    readonly target?: LibraryTarget | undefined;
  },
): Promise<LocalResult> {
  if (target === undefined)
    return {
      ok: false,
      message: `The Search Tokenizer has no library for ${process.platform} ${process.arch}.`,
    };
  const missing = libraries.filter((library) => !existsSync(library));
  if (missing.length > 0)
    return { ok: false, message: `${missing.join(", ")} does not exist.` };
  const addon = hostAddonTarget(target.platform, target.arch);
  const answer = await store.get(digest);
  if (answer.kind === "found")
    return {
      ok: false,
      message: `The store holds the Tokenizer Build of the source digest ${digest}, and a local build is only for a digest that the store lacks. Run: ${COMMAND}`,
    };
  const temporary = freshDirectory(places.copies, `${digest}.local`);
  const sums = libraries.map((library) => {
    const { file } =
      addon !== undefined && extname(library) === extname(addon.file)
        ? addon
        : target;
    copyFileSync(library, join(temporary, file));
    return `${sha256Of(library)}  ${file}\n`;
  });
  writeFileSync(join(temporary, SUMS), sums.join(""));
  writeFileSync(join(temporary, DIGEST), `${digest}\n`);
  writeFileSync(join(temporary, LOCAL), "built on this computer, not by CI\n");
  const copy = join(places.copies, `${digest}.local`);
  keepCopy(temporary, copy);
  replaceDirectory(copy, places.folder);
  const checked = checkBuild(places.folder, digest);
  if (!checked.ok) return { ok: false, message: checked.detail };
  return { ok: true, build: checked.build };
}

const missingBinaries = (build: TokenizerBuild) =>
  BINARIES.filter(({ file }) => build.sha256[file] === undefined).map(
    ({ file }) => file,
  );

function describe(build: TokenizerBuild, folder: string): string[] {
  return build.local
    ? [
        `A local build for the source digest ${build.digest} is in ${folder}. It holds ${Object.keys(build.sha256).join(", ")}, so the tests that read ${missingBinaries(build).join(", ")} fail on this computer until the store holds the Tokenizer Build of this digest, and the release check refuses it.`,
      ]
    : [
        `The Tokenizer Build of the source digest ${build.digest} is in ${folder}: ${build.run ?? "no run"} at ${build.revision ?? "no revision"}.`,
      ];
}

if (import.meta.main)
  await yargs(hideBin(process.argv))
    .usage(
      "tokenizer-build: put the Tokenizer Build of this tree (the Search Tokenizer libraries, the SQLite Engine and the ZotLit Native Addon) in packages/search-tokenizer/libraries/",
    )
    .command(
      "$0",
      "get the Tokenizer Build of the source digest of this tree: from the folder, from the local copy, or from the store",
      () => {},
      async () => {
        const result = await getTokenizerBuild(sourceDigest(), githubStore(), {
          ...PLACES,
          artifact: process.env[ARTIFACT] || undefined,
        });
        if (result.ok)
          for (const line of describe(result.build, PLACES.folder))
            console.log(line);
        else {
          console.error(result.message);
          process.exitCode = 1;
        }
      },
    )
    .command(
      "local <libraries..>",
      "use the libraries built on this computer as the Tokenizer Build of this tree, for a source digest that the store lacks",
      (command) =>
        command.positional("libraries", {
          describe:
            "the files that build-native.ts wrote for this computer: the Search Tokenizer, and the Native Addon (.node)",
          type: "string",
          array: true,
          demandOption: true,
        }),
      async ({ libraries }) => {
        const result = await placeLocalBuild(
          sourceDigest(),
          libraries.map((library) => resolve(library)),
          { store: githubStore() },
        );
        if (result.ok)
          for (const line of describe(result.build, PLACES.folder))
            console.log(line);
        else {
          console.error(result.message);
          process.exitCode = 1;
        }
      },
    )
    .epilogue(
      [
        `The store: the assets search-tokenizer-<source digest>.tar.gz of ${STORE}, which only workflow runs on next write. Each holds the ${BINARIES.length} binaries, ${SUMS}, ${DIGEST}, ${RUN} and ${REVISION}.`,
        `${ARTIFACT}=<folder>: when the store lacks the digest, take the Tokenizer Build from <folder>, the artifact search-tokenizer-libraries of this CI run, with the checks of a stored asset.`,
        `The folder gets the files of the asset after each binary passes its SHA-256 in ${SUMS}. A copy of each Tokenizer Build that was got is kept in ${PLACES.copies}, so other worktrees and a branch switch need no network for that digest.`,
        `A local build holds the libraries of this computer only and the file ${LOCAL}. The store's build replaces it when the store holds the Tokenizer Build of its digest.`,
        "The source digest is the output of packages/search-tokenizer/scripts/source-digest.ts.",
      ].join("\n"),
    )
    .strict()
    .parse();
