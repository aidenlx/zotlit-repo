#!/usr/bin/env node
import type { ManifestRead, ManifestSource } from "#site-check";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  BETA_MANIFEST_URL,
  PRODUCTION_MANIFEST_URL,
  SITE_HEADING,
  checkSite,
  decodeSiteManifest,
  previewManifestUrl,
  queryFunctionNames,
  sourceLines,
  templateFieldNames,
} from "#site-check";
import { interactionFiles, readChangedFiles } from "#try-section";

const ATTEMPTS = 4;
const RETRY_DELAY_MS = 5000;
const PLUGIN_PACKAGE = "apps/obsidian/package.json";

const argv = await yargs(hideBin(process.argv))
  .usage(
    `$0 --files <list> --base-dir <dir> --branch <name> --base <line>\n\nFail when a pull request breaks the site: the site manifest lists a name that the head no longer provides, the pull request changes interface files with no paired site change and no "## ${SITE_HEADING}" section in the description (the PR_BODY environment variable), or it raises the version of the Obsidian plugin and the site has no changelog page for it.`,
  )
  .option("files", {
    describe: "file with the changed paths of the pull request, one per line",
    type: "string",
    demandOption: true,
  })
  .option("base-dir", {
    describe: `folder with the Messages files and ${PLUGIN_PACKAGE} of the merge base at their repository paths`,
    type: "string",
    demandOption: true,
  })
  .option("branch", {
    describe:
      "head branch of the pull request; a zotlit-site branch with this name is its pair",
    type: "string",
    demandOption: true,
  })
  .option("base", {
    describe: `base branch of the pull request: next reads ${BETA_MANIFEST_URL} and the Preview of the pair, stable reads ${PRODUCTION_MANIFEST_URL}`,
    choices: ["next", "stable"] as const,
    demandOption: true,
  })
  .epilogue(
    `The check reads the names that the head provides from the working directory, which must be the root of the head checkout. It tries each manifest ${ATTEMPTS} times; a manifest that does not answer fails the check.`,
  )
  .strict()
  .version(false)
  .parse();

const readJson = async <T>(path: string): Promise<T> =>
  JSON.parse(await readFile(path, "utf8")) as T;

async function fetchManifest(url: string): Promise<ManifestRead | undefined> {
  let last = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    if (attempt > 1)
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    const response = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
    }).catch((error: unknown) => String(error));
    if (typeof response === "string") {
      last = response;
      continue;
    }
    if (response.status === 404) return undefined;
    if (response.ok) {
      const json: unknown = await response.json().catch(() => undefined);
      return { url, manifest: decodeSiteManifest(json, url) };
    }
    last = `HTTP ${response.status}`;
  }
  throw new Error(
    `${url} did not answer after ${ATTEMPTS} attempts (last: ${last}). Run this check again when the site answers.`,
  );
}

async function manifestSource(): Promise<ManifestSource | undefined> {
  if (argv.base === "stable") {
    const line = await fetchManifest(PRODUCTION_MANIFEST_URL).catch(
      () => undefined,
    );
    return line && { kind: "line", ...line };
  }
  const line = await fetchManifest(BETA_MANIFEST_URL);
  if (line === undefined)
    throw new Error(
      `${BETA_MANIFEST_URL} answered 404. beta.zotlit.com must serve the site manifest of zotlit-site next.`,
    );
  const pair = await fetchManifest(previewManifestUrl(argv.branch));
  if (pair !== undefined && pair.manifest.site.branch === argv.branch)
    return { kind: "pair", ...pair, line };
  return { kind: "line", ...line };
}

async function headNames() {
  const { locales } = await readJson<{ locales: string[] }>(
    "project.inlang/settings.json",
  );
  const messages = new Set<string>();
  for (const locale of locales)
    for (const key of Object.keys(
      await readJson<object>(`messages/${locale}.json`),
    ))
      if (!key.startsWith("$")) messages.add(key);
  const skills = (await readdir("skills", { withFileTypes: true }))
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(join("skills", entry.name, "SKILL.md")),
    )
    .map((entry) => entry.name);
  return {
    messages,
    templateFields: new Set(
      templateFieldNames(
        await readJson("packages/db/src/contract/generated/ir.json"),
      ),
    ),
    queryFunctions: new Set(
      queryFunctionNames(
        await readJson("packages/item-query/generated/query.schema.json"),
      ),
    ),
    skills: new Set(skills),
  };
}

const pluginVersion = async (root: string) =>
  (await readJson<{ version: string }>(join(root, PLUGIN_PACKAGE))).version;

const source = await manifestSource();
if (source === undefined) {
  console.log(
    `${PRODUCTION_MANIFEST_URL} serves no site manifest until zotlit.com moves to zotlit-site (step C6), so the site check passes a pull request into stable.`,
  );
} else {
  for (const line of sourceLines(source)) console.log(line);
  const failures = checkSite({
    branch: argv.branch,
    source,
    head: await headNames(),
    interfaceFiles: interactionFiles(
      await readChangedFiles(argv.files, argv["base-dir"]),
    ),
    body: process.env.PR_BODY ?? "",
    pluginVersion: {
      base: await pluginVersion(argv["base-dir"]),
      head: await pluginVersion("."),
    },
  });
  for (const failure of failures) console.log(`FAIL ${failure}`);
  console.log(
    failures.length === 0
      ? "The site check passed."
      : `The site check failed: ${failures.length} problem(s) above.`,
  );
  if (failures.length > 0) process.exitCode = 1;
}
