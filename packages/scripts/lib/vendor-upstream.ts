import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, lstat, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface VendoredExtract {
  readonly source: string;
  readonly build: (tree: string) => Promise<string>;
}

export interface VendoredSource {
  readonly repository: string;
  readonly checkout?: string;
  readonly dest: string;
  readonly paths: readonly string[];
  readonly extracts?: Readonly<Record<string, VendoredExtract>>;
  readonly next: string;
}

export async function installVendoredTree({
  source,
  tree,
  dest,
  commit,
}: {
  readonly source: VendoredSource;
  readonly tree: string;
  readonly dest: string;
  readonly commit: string;
}): Promise<void> {
  const extracts = await Promise.all(
    Object.entries(source.extracts ?? {}).map(
      async ([file, { build }]) => [file, await build(tree)] as const,
    ),
  );
  for (const path of source.paths) {
    await rm(join(dest, path), { recursive: true, force: true });
    await cp(join(tree, path), join(dest, path), { recursive: true });
  }
  for (const [file, content] of extracts) {
    await writeFile(join(dest, file), content);
  }
  const sha256 = await hashVendoredFiles(dest, [
    ...source.paths,
    ...extracts.map(([file]) => file),
  ]);
  await writeFile(
    join(dest, "provenance.json"),
    `${JSON.stringify(
      {
        repository: `https://github.com/${source.repository}`,
        commit,
        paths: source.paths,
        ...(source.extracts && {
          extracts: Object.fromEntries(
            Object.entries(source.extracts).map(([file, extract]) => [
              file,
              extract.source,
            ]),
          ),
        }),
        sha256,
      },
      null,
      2,
    )}\n`,
  );
}

async function hashVendoredFiles(
  dest: string,
  paths: readonly string[],
): Promise<Record<string, string>> {
  const files: string[] = [];
  for (const path of paths) {
    const stats = await lstat(join(dest, path)).catch(() => undefined);
    if (stats === undefined) continue;
    if (!stats.isDirectory()) {
      files.push(path);
      continue;
    }
    for (const entry of await readdir(join(dest, path), {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isDirectory()) {
        files.push(
          relative(dest, join(entry.parentPath, entry.name))
            .split(sep)
            .join("/"),
        );
      }
    }
  }
  return Object.fromEntries(
    await Promise.all(
      files.toSorted().map(
        async (file) =>
          [
            file,
            createHash("sha256")
              .update(await readFile(join(dest, file)))
              .digest("hex"),
          ] as const,
      ),
    ),
  );
}

interface VendoredProvenance {
  readonly repository?: string;
  readonly commit: string;
  readonly paths: readonly string[];
  readonly extracts?: Readonly<Record<string, string>>;
  readonly sha256?: Readonly<Record<string, string>>;
}

function isVendoredProvenance(value: unknown): value is VendoredProvenance {
  return (
    typeof value === "object" &&
    value !== null &&
    "commit" in value &&
    typeof value.commit === "string" &&
    "paths" in value &&
    Array.isArray(value.paths)
  );
}

export async function checkVendoredTrees(root: string): Promise<void> {
  const problems: string[] = [];
  const listed = await git(root, "ls-files", "--", "*provenance.json");
  for (const file of listed.split("\n").filter(Boolean)) {
    const dest = dirname(file);
    const text = await readFile(join(root, file), "utf8").catch(
      () => undefined,
    );
    if (text === undefined) {
      problems.push(
        `${file} is missing, so the vendored tree ${dest} has no check.`,
      );
      continue;
    }
    const provenance: unknown = JSON.parse(text);
    if (!isVendoredProvenance(provenance)) continue;
    const source = `${provenance.repository ?? "the upstream repository"} at ${provenance.commit}`;
    if (provenance.sha256 === undefined) {
      problems.push(`${file} records no sha256 of the vendored files.`);
      continue;
    }
    const actual = await hashVendoredFiles(join(root, dest), [
      ...provenance.paths,
      ...Object.keys(provenance.extracts ?? {}),
    ]);
    const recorded = provenance.sha256;
    const differ = [
      ...new Set([...Object.keys(recorded), ...Object.keys(actual)]),
    ]
      .toSorted()
      .flatMap((path) =>
        !Object.hasOwn(actual, path)
          ? [`  missing ${path}`]
          : !Object.hasOwn(recorded, path)
            ? [`  added   ${path}`]
            : recorded[path] === actual[path]
              ? []
              : [`  changed ${path}`],
      );
    if (differ.length > 0) {
      problems.push(`${dest} differs from ${source}:\n${differ.join("\n")}`);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `${problems.join("\n")}\nA vendored file stays as its provenance commit has it. Restore it with node packages/scripts/scripts/vendor-upstream.ts <source> <commit>; for a change, change the file upstream and vendor the new commit with the same command.`,
    );
  }
}

export async function resolveCheckoutCommit({
  checkout,
  ref,
  paths,
}: {
  readonly checkout: string;
  readonly ref: string;
  readonly paths: readonly string[];
}): Promise<string> {
  const changed = await git(checkout, "status", "--porcelain", "--", ...paths);
  if (changed !== "") {
    throw new Error(
      `${checkout} has uncommitted changes under the vendored paths. Commit or remove them first:\n${changed}`,
    );
  }
  return await git(checkout, "rev-parse", "--verify", `${ref}^{commit}`);
}

export async function extractCheckoutPaths({
  checkout,
  commit,
  paths,
  tree,
}: {
  readonly checkout: string;
  readonly commit: string;
  readonly paths: readonly string[];
  readonly tree: string;
}): Promise<void> {
  const archive = join(tree, "..", "source.tar");
  await git(checkout, "archive", "-o", archive, commit, "--", ...paths);
  await run("tar", ["-xf", archive, "-C", tree]);
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await run("git", args, { cwd })).stdout.trimEnd();
}

export function readPropertiesValue(
  properties: string,
  key: string,
  file: string,
): string {
  const values = logicalLineStarts(properties)
    .filter((line) => line.startsWith(key))
    .map((line) => line.slice(key.length).trimStart())
    .filter((rest) => rest.startsWith("=") || rest.startsWith(":"))
    .map((rest) => rest.slice(1).trimStart());
  if (values.length === 0) throw new Error(`${file} has no ${key} entry`);
  if (values.length > 1) {
    throw new Error(`${file} has more than one ${key} entry`);
  }
  const value = values[0]!;
  if (value.includes("\\")) {
    throw new Error(
      `${file}: the ${key} entry has a backslash (an escape or a continued line), which the extract does not read`,
    );
  }
  return value;
}

function logicalLineStarts(properties: string): string[] {
  const starts: string[] = [];
  let continued = false;
  for (const raw of properties.split(/\r?\n/)) {
    const line = raw.trimStart();
    const comment: boolean =
      !continued && (line.startsWith("#") || line.startsWith("!"));
    if (!continued) starts.push(line);
    const backslashes = line.length - line.replace(/\\+$/, "").length;
    continued = !comment && backslashes % 2 === 1;
  }
  return starts;
}

export async function daySuffixes(tree: string): Promise<string> {
  const localeRoot = join(tree, "chrome/locale");
  const suffixes: Record<string, string> = {};
  for (const locale of (await readdir(localeRoot)).toSorted()) {
    const file = `chrome/locale/${locale}/zotero/zotero.properties`;
    suffixes[locale] = readPropertiesValue(
      await readFile(join(tree, file), "utf8"),
      "date.daySuffixes",
      file,
    );
  }
  return `${JSON.stringify(suffixes, null, 2)}\n`;
}
