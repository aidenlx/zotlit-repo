#!/usr/bin/env node
import type { VendoredSource } from "#vendor-upstream";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { getWorkspaceRoot } from "#package-roots";
import {
  daySuffixes,
  extractCheckoutPaths,
  installVendoredTree,
  resolveCheckoutCommit,
} from "#vendor-upstream";

const SOURCES: Readonly<Record<string, VendoredSource>> = {
  "zotero-schema": {
    repository: "zotero/zotero-schema",
    dest: "packages/zotero-types/zotero-schema",
    paths: ["schema.json"],
    next: "Regenerate the item shapes: pnpm --filter @zotlit/zotero-types generate:fields (and the other generate:* scripts of that package).",
  },
  "zotero-client": {
    repository: "zotero/zotero",
    dest: "packages/zotero-compat/zotero-client",
    paths: [
      "app/assets/multilocale.txt",
      "chrome/content/zotero/xpcom/isbn.js",
      "resource/schema/dateFormats.json",
    ],
    extracts: {
      "day-suffixes.json": {
        source:
          "the date.daySuffixes entry of chrome/locale/*/zotero/zotero.properties",
        build: daySuffixes,
      },
    },
    next: "Finish the update with pnpm --filter @zotlit/zotero-compat update-client <commit>: it regenerates the client data, lists the ports to compare and runs the tests.",
  },
  "pdfjs-dist": {
    repository: "zotero-plugin-dev/zotero-pdfjs-types",
    dest: "packages/pdfjs-dist",
    paths: ["types"],
    next: "Check the Companion types: pnpm lint:files apps/zotero.",
  },
  "cloud-contract": {
    repository: "aidenlx/zotlit-cloud",
    checkout: "zotlit-cloud",
    dest: "packages/cloud-contract/zotlit-cloud",
    paths: ["packages/contract/LICENSE", "packages/contract/src"],
    next: "Check the contract: turbo run test --filter=@zotlit/cloud-contract, then pnpm lint.",
  },
};

const {
  values: { checkout: checkoutOption },
  positionals: [name, ref = "HEAD"],
} = parseArgs({
  allowPositionals: true,
  options: { checkout: { type: "string" } },
});
const source = name === undefined ? undefined : SOURCES[name];
if (source === undefined) {
  console.error(
    `Usage: node packages/scripts/scripts/vendor-upstream.ts <${Object.keys(SOURCES).join("|")}> [ref] [--checkout <path>]`,
  );
  process.exit(2);
}

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const dest = join(workspaceRoot, source.dest);
const checkout =
  source.checkout === undefined
    ? undefined
    : resolve(checkoutOption ?? join(workspaceRoot, "..", source.checkout));
if (checkout !== undefined && !existsSync(checkout)) {
  console.error(
    `${source.repository} is read from a local checkout, and ${checkout} does not exist. Pass --checkout <path>.`,
  );
  process.exit(2);
}
const commit =
  checkout === undefined
    ? await resolveCommit(source.repository, ref)
    : await resolveCheckoutCommit({ checkout, ref, paths: source.paths });
const work = await mkdtemp(join(tmpdir(), "zotlit-vendor-"));

try {
  const tree = join(work, "tree");
  await mkdir(tree);
  if (checkout === undefined) {
    const archive = join(work, "source.tar.gz");
    await download(
      `https://codeload.github.com/${source.repository}/tar.gz/${commit}`,
      archive,
    );
    execFileSync("tar", ["-xzf", archive, "-C", tree, "--strip-components=1"]);
  } else {
    await extractCheckoutPaths({ checkout, commit, paths: source.paths, tree });
  }

  await installVendoredTree({ source, tree, dest, commit });
} finally {
  await rm(work, { recursive: true, force: true });
}

console.log(`${source.dest}: ${source.repository} at ${commit}.`);
console.log(source.next);

async function resolveCommit(repository: string, ref: string): Promise<string> {
  const url = `https://api.github.com/repos/${repository}/commits/${encodeURIComponent(ref)}`;
  const response = await fetch(url, {
    headers: { Accept: "application/vnd.github.sha" },
  });
  if (!response.ok) {
    throw new Error(
      `Could not resolve ${ref} in ${repository}: ${response.status} ${response.statusText}`,
    );
  }
  return (await response.text()).trim();
}

async function download(url: string, file: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Download of ${url} failed: ${response.status} ${response.statusText}`,
    );
  }
  await writeFile(file, Buffer.from(await response.arrayBuffer()));
}
