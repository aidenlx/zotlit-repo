import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import type { Provenance } from "@zotlit/search-tokenizer/libraries.ts";
import {
  LIBRARY_TARGETS,
  LOCAL_BUILD,
  readProvenance,
  SQLITE_ENGINE,
} from "@zotlit/search-tokenizer/libraries.ts";

const SOURCE =
  "https://github.com/aidenlx/zotlit-repo/tree/main/packages/search-tokenizer";

const BINARIES = [...LIBRARY_TARGETS, SQLITE_ENGINE];

export interface SearchTokenizerEntries {
  readonly sources: readonly PackSource[];
  readonly notice: string;
}

export async function searchTokenizerEntries(
  pins: PackPins,
  packageDir: string,
): Promise<SearchTokenizerEntries> {
  const libraries = join(packageDir, "libraries");
  const provenance = readProvenance(libraries);
  const sources: PackSource[] = [];
  for (const target of BINARIES) {
    const pin = pins[target.name];
    if (provenance[target.name] == null) {
      if (pin)
        throw new Error(
          `"${target.name}" has a pin, and libraries/provenance.json of the Search Tokenizer records no library for it`,
        );
      continue;
    }
    if (!pin) throw new Error(`package.json has no pin for "${target.name}"`);
    sources.push({
      name: target.name,
      bytes: new Uint8Array(await readFile(join(libraries, target.file))),
      sha256: pin.sha256,
      upstreamVersion: pin.version,
    });
  }
  const licence = await readFile(join(packageDir, "NOTICE"), "utf8");
  const engine = sources.find(({ name }) => name === SQLITE_ENGINE.name);
  return {
    sources,
    notice: [
      `${sources.map(({ name }) => name).join(", ")}: the Search Tokenizer of ZotLit, a SQLite extension for each desktop platform${engine ? " and a part of the SQLite engine" : ""}, AGPL-3.0-or-later. Source code: ${SOURCE}`,
      ...(engine
        ? [
            `${engine.name} ${engine.upstreamVersion}: SQLite, built for WebAssembly from its source with the Search Tokenizer. SQLite is dedicated to the public domain: https://www.sqlite.org/copyright.html`,
          ]
        : []),
      licence.trim(),
    ].join("\n\n"),
  };
}

export function releaseGaps(provenance: Provenance): string[] {
  const builds = new Set<string>();
  const gaps = BINARIES.flatMap(({ name }) => {
    const built = provenance[name];
    if (built == null) return [`${name}: no library`];
    if (built === LOCAL_BUILD)
      return [`${name}: built on a local machine, not by CI`];
    builds.add(`${built.run} at ${built.revision}`);
    return [];
  });
  return builds.size > 1
    ? [
        ...gaps,
        `the libraries come from ${builds.size} runs, not one: ${[...builds].join(", ")}`,
      ]
    : gaps;
}

const ciBuilds = (provenance: Provenance) =>
  BINARIES.flatMap(({ name }) => {
    const built = provenance[name];
    return built == null || built === LOCAL_BUILD ? [] : [built];
  });

export function sourceDigestGaps(
  provenance: Provenance,
  sourceDigest: string,
): string[] {
  const builds = ciBuilds(provenance);
  const recorded = new Set(
    builds.flatMap((build) =>
      build.sourceDigest === undefined ? [] : [build.sourceDigest],
    ),
  );
  return [
    ...(builds.some((build) => build.sourceDigest === undefined)
      ? [
          "libraries/provenance.json records no source digest: take the artifact of a new run of the Search Tokenizer workflow again",
        ]
      : []),
    ...[...recorded]
      .filter((digest) => digest !== sourceDigest)
      .map(
        (digest) =>
          `the libraries were built from the source digest ${digest}, and this tree has the source digest ${sourceDigest}`,
      ),
  ];
}

export interface RunArtifact {
  readonly directory: string;
  readonly run: string | undefined;
  readonly sums: string | undefined;
}

export function artifactGaps(
  provenance: Provenance,
  pins: PackPins,
  artifact: RunArtifact,
): string[] {
  if (artifact.sums === undefined)
    return [`${artifact.directory} has no SHA256SUMS`];
  const runs = new Set(ciBuilds(provenance).map(({ run }) => run));
  const otherRun = [...runs]
    .filter((run) => run !== artifact.run)
    .map(
      (run) =>
        `${artifact.directory} is the artifact of ${artifact.run ?? "no run"}, and the libraries come from ${run}`,
    );
  if (otherRun.length > 0) return otherRun;
  const sums = new Map(
    artifact.sums
      .split("\n")
      .map((line) => line.trim().split(/\s+\*?/u))
      .filter((fields): fields is [string, string] => fields.length === 2)
      .map(([sha256, file]) => [file, sha256]),
  );
  return BINARIES.flatMap(({ name, file }) => {
    const pin = pins[name]?.sha256;
    const sum = sums.get(file);
    return pin === sum
      ? []
      : [
          `${name}: the pin is ${pin ?? "none"}, and SHA256SUMS of ${artifact.directory} gives ${sum ?? "none"}`,
        ];
  });
}

export function releaseCheckGaps(check: {
  readonly provenance: Provenance;
  readonly pins: PackPins;
  readonly sourceDigest: string;
  readonly artifact?: RunArtifact;
}): string[] {
  return [
    ...releaseGaps(check.provenance),
    ...sourceDigestGaps(check.provenance, check.sourceDigest),
    ...(check.artifact === undefined
      ? []
      : artifactGaps(check.provenance, check.pins, check.artifact)),
  ];
}
