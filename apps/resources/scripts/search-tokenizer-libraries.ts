#!/usr/bin/env node
import { regex } from "arkregex";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackEntryPin } from "@zotlit/resource-pack/pins.ts";
import type {
  CiBuild,
  Provenance,
} from "@zotlit/search-tokenizer/libraries.ts";
import {
  LIBRARIES_DIR,
  LIBRARY_TARGETS,
  LOCAL_BUILD,
  readProvenance,
  SQLITE_ENGINE,
} from "@zotlit/search-tokenizer/libraries.ts";
import { sourceDigest } from "@zotlit/search-tokenizer/source-digest.ts";

import { releaseCheckGaps, releaseGaps } from "./search-tokenizer.ts";

export interface TakePaths {
  readonly tokenizer: string;
  readonly packageJson: string;
}

const PATHS: TakePaths = {
  tokenizer: resolve(LIBRARIES_DIR, ".."),
  packageJson: resolve(import.meta.dirname, "../package.json"),
};
const VERSION_LINE = regex("^pub const VERSION: u32 = (\\d+);$", "mu");
const BINARIES = [...LIBRARY_TARGETS, SQLITE_ENGINE];

function tokenizerVersion(tokenizer: string): string {
  const source = readFileSync(join(tokenizer, "src/lib.rs"), "utf8");
  const version = VERSION_LINE.exec(source)?.[1];
  if (version === undefined)
    throw new Error("src/lib.rs of the Search Tokenizer states no VERSION");
  return version;
}

function nextVersion(previous: PackEntryPin | undefined, version: string) {
  const [major, build] = previous?.version.split(".") ?? [];
  return major === version ? `${version}.${Number(build) + 1}` : `${version}.1`;
}

function engineLine(tokenizer: string): string {
  const { version } = JSON.parse(
    readFileSync(join(tokenizer, "sqlite/provenance.json"), "utf8"),
  ) as { version: string };
  return `${version}-search${tokenizerVersion(tokenizer)}`;
}

function nextEngineVersion(
  tokenizer: string,
  previous: PackEntryPin | undefined,
): string {
  const line = engineLine(tokenizer);
  const build = previous?.version.startsWith(`${line}.`)
    ? Number(previous.version.slice(line.length + 1)) + 1
    : 1;
  return `${line}.${build}`;
}

const sha256Of = (libraries: string, file: string) =>
  createHash("sha256")
    .update(readFileSync(join(libraries, file)))
    .digest("hex");

const artifactFile = (directory: string, name: string) =>
  existsSync(join(directory, name))
    ? readFileSync(join(directory, name), "utf8").trim()
    : undefined;

function builtBy(directory: string): CiBuild | typeof LOCAL_BUILD {
  const [run, revision, digest] = ["RUN", "REVISION", "SOURCE_DIGEST"].map(
    (name) => artifactFile(directory, name),
  );
  if (!run || !revision) return LOCAL_BUILD;
  return digest ? { run, revision, sourceDigest: digest } : { run, revision };
}

const describeBuild = (built: Provenance[string] | undefined) =>
  built === null || built === undefined || built === LOCAL_BUILD
    ? String(built)
    : `${built.run} at ${built.revision}`;

export function take(directory: string, paths: TakePaths = PATHS): void {
  const libraries = join(paths.tokenizer, "libraries");
  const version = tokenizerVersion(paths.tokenizer);
  const missing = BINARIES.filter(
    ({ file }) => !existsSync(join(directory, file)),
  );
  if (missing.length > 0)
    throw new Error(
      `${directory} has no ${missing.map(({ file }) => file).join(", ")}`,
    );
  const built = builtBy(directory);
  const provenance: Record<string, Provenance[string]> = {
    ...readProvenance(libraries),
  };
  for (const target of BINARIES) {
    const to = join(libraries, target.file);
    rmSync(to, { force: true });
    copyFileSync(join(directory, target.file), to);
    provenance[target.name] = built;
  }
  writeFileSync(
    join(libraries, "provenance.json"),
    `${JSON.stringify(Object.fromEntries(BINARIES.map(({ name }) => [name, provenance[name] ?? null])), null, 2)}\n`,
  );
  const packageJson = JSON.parse(readFileSync(paths.packageJson, "utf8")) as {
    packEntries: Record<string, PackEntryPin>;
  };
  const pins = parsePackPins(packageJson);
  const hashes = LIBRARY_TARGETS.flatMap(({ name, file }) =>
    provenance[name] == null
      ? []
      : [[name, sha256Of(libraries, file)] as const],
  );
  const previous = LIBRARY_TARGETS.map(({ name }) => pins[name]).find(
    (pin) => pin !== undefined,
  );
  const changed =
    hashes.length !==
      LIBRARY_TARGETS.filter(({ name }) => pins[name] !== undefined).length ||
    hashes.some(([name, sha256]) => pins[name]?.sha256 !== sha256);
  const pinVersion = changed
    ? nextVersion(previous, version)
    : (previous?.version ?? nextVersion(undefined, version));
  const enginePin = pins[SQLITE_ENGINE.name];
  const engineHash = sha256Of(libraries, SQLITE_ENGINE.file);
  const engine = {
    version:
      enginePin?.sha256 === engineHash
        ? enginePin.version
        : nextEngineVersion(paths.tokenizer, enginePin),
    sha256: engineHash,
  };
  const others = Object.entries(pins).filter(
    ([name]) =>
      name !== SQLITE_ENGINE.name &&
      !LIBRARY_TARGETS.some((target) => target.name === name),
  );
  packageJson.packEntries = Object.fromEntries(
    [
      ...others,
      ...hashes.map(
        ([name, sha256]) => [name, { version: pinVersion, sha256 }] as const,
      ),
      [SQLITE_ENGINE.name, engine] as const,
    ].toSorted(([a], [b]) => a.localeCompare(b)),
  );
  writeFileSync(paths.packageJson, `${JSON.stringify(packageJson, null, 2)}\n`);
  for (const [name, sha256] of hashes)
    console.log(
      `${name} ${pinVersion} ${sha256} (${describeBuild(provenance[name])})`,
    );
  console.log(
    `${SQLITE_ENGINE.name} ${engine.version} ${engine.sha256} (${describeBuild(provenance[SQLITE_ENGINE.name])})`,
  );
  for (const gap of releaseGaps(provenance))
    console.log(`Not for a release: ${gap}`);
}

function check(artifact: string | undefined): void {
  const gaps = releaseCheckGaps({
    provenance: readProvenance(),
    pins: parsePackPins(JSON.parse(readFileSync(PATHS.packageJson, "utf8"))),
    sourceDigest: sourceDigest(),
    ...(artifact === undefined
      ? {}
      : {
          artifact: {
            directory: artifact,
            run: artifactFile(artifact, "RUN"),
            sums: artifactFile(artifact, "SHA256SUMS"),
          },
        }),
  });
  for (const gap of gaps) console.error(`Search Tokenizer: ${gap}`);
  if (gaps.length > 0) {
    console.error(
      "A release needs the six libraries and the SQLite engine of one run of the Search Tokenizer workflow, built from the source of this tree: download its artifact search-tokenizer-libraries and run this script's take command on its folder.",
    );
    process.exitCode = 1;
  } else
    console.log(
      `Search Tokenizer: one run of CI built the library of each desktop target and the SQLite engine from the source of this tree${artifact === undefined ? "" : `, and the pins equal SHA256SUMS of ${artifact}`}`,
    );
}

const FILES = BINARIES.map(({ file }) => file);

if (import.meta.main)
  await yargs(hideBin(process.argv))
    .usage(
      "search-tokenizer-libraries: take the Search Tokenizer libraries and the SQLite engine into packages/search-tokenizer/libraries/, and check them for a release",
    )
    .command(
      "take <directory>",
      "copy the libraries and the SQLite engine of the directory, record where they were built, and write their pins in package.json",
      (command) =>
        command.positional("directory", {
          describe:
            "the artifact search-tokenizer-libraries of the Search Tokenizer workflow, or a directory of local builds",
          type: "string",
          demandOption: true,
        }),
      ({ directory }) => take(resolve(directory)),
    )
    .command(
      "check",
      "exit 1 unless one run of CI built the library of each desktop target and the SQLite engine from the source of this tree: the source digest that the run recorded must equal that of this tree",
      (command) =>
        command.option("artifact", {
          describe:
            "the downloaded artifact of that run: the pins must also equal its SHA256SUMS",
          type: "string",
        }),
      ({ artifact }) =>
        check(artifact === undefined ? undefined : resolve(artifact)),
    )
    .demandCommand(1)
    .epilogue(
      [
        `The files: ${FILES.join(", ")}.`,
        "take refuses a directory that lacks one of these files. It reads the run, the source revision and the source digest from the files RUN, REVISION and SOURCE_DIGEST of the artifact; a directory without RUN and REVISION holds local builds.",
        "The source digest is the output of packages/search-tokenizer/scripts/source-digest.ts; its --help lists the files it covers.",
        "pnpm verify --release runs check.",
      ].join("\n"),
    )
    .strict()
    .parse();
