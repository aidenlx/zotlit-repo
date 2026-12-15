import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  cp,
  lstat,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const DRIFT_GRACE_HOURS = 72;

const HOUR_MS = 3_600_000;

export interface DriftRun {
  readonly env: NodeJS.ProcessEnv;
  readonly nowMs: number;
  readonly ci: boolean;
}

export interface VendoredExtract {
  readonly source: string;
  readonly build: (tree: string) => Promise<string>;
}

export interface VendoredFollow {
  readonly file: string;
  readonly change: string;
}

export interface VendoredSource {
  readonly repository: string;
  readonly checkout?: string;
  readonly skipDrift?: string;
  readonly dest: string;
  readonly paths: readonly string[];
  readonly renames?: Readonly<Record<string, string>>;
  readonly follows?: Readonly<Record<string, VendoredFollow>>;
  readonly extracts?: Readonly<Record<string, VendoredExtract>>;
  readonly next: string;
}

export function vendoredSourcePaths({
  paths,
  renames = {},
  follows = {},
}: Pick<VendoredSource, "paths" | "renames" | "follows">): string[] {
  return [...paths, ...Object.keys(renames), ...Object.keys(follows)];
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
  const follows = await Promise.all(
    Object.entries(source.follows ?? {}).map(
      async ([path, follow]) =>
        [
          path,
          { sha256: sha256Of(await readFile(join(tree, path))), ...follow },
        ] as const,
    ),
  );
  for (const path of source.paths) {
    await rm(join(dest, path), { recursive: true, force: true });
    await cp(join(tree, path), join(dest, path), { recursive: true });
  }
  for (const [path, file] of Object.entries(source.renames ?? {})) {
    await cp(join(tree, path), join(dest, file));
  }
  for (const [file, content] of extracts) {
    await writeFile(join(dest, file), content);
  }
  const sha256 = await hashVendoredFiles(dest, [
    ...source.paths,
    ...Object.values(source.renames ?? {}),
    ...extracts.map(([file]) => file),
  ]);
  await writeFile(
    join(dest, "provenance.json"),
    `${JSON.stringify(
      {
        repository: `https://github.com/${source.repository}`,
        commit,
        paths: source.paths,
        ...(source.renames && { renames: source.renames }),
        ...(source.extracts && {
          extracts: Object.fromEntries(
            Object.entries(source.extracts).map(([file, extract]) => [
              file,
              extract.source,
            ]),
          ),
        }),
        ...(source.follows && { follows: Object.fromEntries(follows) }),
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
      files
        .toSorted()
        .map(
          async (file) =>
            [file, sha256Of(await readFile(join(dest, file)))] as const,
        ),
    ),
  );
}

function sha256Of(content: Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

interface VendoredProvenance {
  readonly repository?: string;
  readonly commit: string;
  readonly paths: readonly string[];
  readonly renames?: Readonly<Record<string, string>>;
  readonly extracts?: Readonly<Record<string, string>>;
  readonly follows?: Readonly<
    Record<string, VendoredFollow & { readonly sha256: string }>
  >;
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

export async function checkVendoredTrees(
  root: string,
  sources: Readonly<Record<string, VendoredSource>>,
): Promise<void> {
  const named = new Map(
    Object.entries(sources).map(([name, source]) => [source.dest, name]),
  );
  const problems: string[] = [];
  const listed = await git(root, "ls-files", "--", "*provenance.json");
  for (const file of listed.split("\n").filter(Boolean)) {
    const dest = dirname(file);
    const provenance = await readRecord(join(root, file));
    if (provenance === undefined) {
      problems.push(
        `${file} is missing, so the vendored tree ${dest} has no check.`,
      );
      continue;
    }
    if (!isVendoredProvenance(provenance)) {
      const name = named.get(dest);
      if (name !== undefined) problems.push(notCopyRecord(file, name));
      continue;
    }
    const source = `${provenance.repository ?? "the upstream repository"} at ${provenance.commit}`;
    if (provenance.sha256 === undefined) {
      problems.push(`${file} records no sha256 of the vendored files.`);
      continue;
    }
    const actual = await hashVendoredFiles(join(root, dest), [
      ...provenance.paths,
      ...Object.values(provenance.renames ?? {}),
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

export function checkoutVariable(name: string): string {
  return `${name.toUpperCase().replaceAll("-", "_")}_DIR`;
}

export async function checkoutDir(
  root: string,
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const named = env[checkoutVariable(name)];
  if (named) return resolve(named);
  const parent = dirname(resolve(root));
  const branch = await git(root, "branch", "--show-current");
  const pair = join(parent, `${name}.${branch.replaceAll("/", "-")}`);
  return branch !== "" && (await exists(pair)) ? pair : join(parent, name);
}

interface Drift {
  readonly line: string;
  readonly path: string;
  readonly recorded: string | undefined;
}

async function driftOf(
  provenance: VendoredProvenance,
  checkout: string,
): Promise<Drift[]> {
  const extracts = provenance.extracts ?? {};
  const follows = provenance.follows ?? {};
  const sourceOf = new Map(
    Object.entries(provenance.renames ?? {}).map(([path, file]) => [
      file,
      path,
    ]),
  );
  const recorded = Object.fromEntries(
    Object.entries(provenance.sha256 ?? {})
      .filter(([file]) => !Object.hasOwn(extracts, file))
      .map(([file, sha256]) => [sourceOf.get(file) ?? file, sha256]),
  );
  const current = await hashCommittedFiles(
    checkout,
    "HEAD",
    vendoredSourcePaths(provenance),
  );
  const copied = new Set([
    ...Object.keys(recorded),
    ...Object.keys(current).filter((path) => !Object.hasOwn(follows, path)),
  ]);
  const changed = [...copied].toSorted().flatMap((path): Drift[] => {
    const was = Object.hasOwn(recorded, path) ? recorded[path] : undefined;
    const kind = !Object.hasOwn(current, path)
      ? "gone   "
      : was === undefined
        ? "new    "
        : was === current[path]
          ? undefined
          : "changed";
    return kind === undefined
      ? []
      : [{ line: `  ${kind} ${path}`, path, recorded: was }];
  });
  const ports = Object.entries(follows)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .flatMap(([path, follow]): Drift[] =>
      current[path] === follow.sha256
        ? []
        : [
            {
              line: `  port    ${path} into ${follow.file} (${follow.change})`,
              path,
              recorded: follow.sha256,
            },
          ],
    );
  return [...changed, ...ports];
}

interface HistoryStart {
  readonly time: number;
  readonly shallow: boolean;
}

type DriftAge =
  | { readonly hours: number; readonly atLeast: boolean }
  | { readonly hours?: undefined; readonly history: HistoryStart };

async function driftAge(
  checkout: string,
  drifts: readonly Drift[],
  nowMs: number,
): Promise<DriftAge> {
  const history = await historyStart(checkout);
  const times = await Promise.all(
    drifts.map(
      async (drift) => await changeTime(checkout, drift, history.shallow),
    ),
  );
  const exact = times.every((time) => time !== undefined);
  const oldest = Math.min(
    ...times.map((time) => time ?? (history.shallow ? history.time : Infinity)),
  );
  const hours = Math.floor((nowMs - oldest) / HOUR_MS);
  return exact || hours > DRIFT_GRACE_HOURS
    ? { hours, atLeast: !exact }
    : { history };
}

async function historyStart(checkout: string): Promise<HistoryStart> {
  const [time, shallow] = await Promise.all([
    git(
      checkout,
      "log",
      "--first-parent",
      "--max-parents=0",
      "--format=%ct",
      "HEAD",
    ),
    git(checkout, "rev-parse", "--is-shallow-repository"),
  ]);
  return { time: Number(time) * 1000, shallow: shallow === "true" };
}

async function changeTime(
  checkout: string,
  drift: Drift,
  shallow: boolean,
): Promise<number | undefined> {
  const changes = await git(
    checkout,
    "log",
    "--first-parent",
    "--format=%ct %P",
    "HEAD",
    "--",
    drift.path,
  );
  for (const change of changes.split("\n").filter(Boolean)) {
    const [time = "0", parent = ""] = change.split(" ");
    if (parent === "" && shallow) return undefined;
    const before =
      parent === ""
        ? undefined
        : (await hashCommittedFiles(checkout, parent, [drift.path]))[
            drift.path
          ];
    if (before === drift.recorded) return Number(time) * 1000;
  }
  return undefined;
}

function ageLines(
  age: DriftAge,
  checkout: string,
  repository: string,
): string[] {
  if (age.hours === undefined) {
    return age.history.shallow
      ? [
          `The age of the oldest change that the copy lacks is not known: ${checkout} holds the history back to ${Temporal.Instant.fromEpochMilliseconds(age.history.time).toString()} only.`,
          `In CI the step fails without the age. Clone ${repository} with more history, for example git clone --shallow-since=${DRIFT_GRACE_HOURS + 24}.hours.ago --single-branch --branch next https://github.com/${repository}.git <folder>, then git -C <folder> fetch --deepen=1`,
        ]
      : [
          `The age of the oldest change that the copy lacks is not known: no commit on the first-parent history of HEAD in ${checkout} has the recorded content, so the copy comes from a commit that is not on this branch.`,
          "In CI the step fails without the age.",
        ];
  }
  const old = `The oldest change that the copy lacks is ${age.atLeast ? "at least " : ""}${hoursText(age.hours)} old`;
  return [
    age.hours > DRIFT_GRACE_HOURS
      ? `${old}, more than the grace time of ${hoursText(DRIFT_GRACE_HOURS)}.`
      : `${old}. The step fails when it is more than ${hoursText(DRIFT_GRACE_HOURS)} old.`,
  ];
}

function hoursText(hours: number): string {
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

async function hashCommittedFiles(
  checkout: string,
  commit: string,
  paths: readonly string[],
): Promise<Record<string, string>> {
  const listing = await git(
    checkout,
    "ls-tree",
    "-r",
    "-z",
    commit,
    "--",
    ...paths,
  );
  return Object.fromEntries(
    await Promise.all(
      listing
        .split("\0")
        .filter(Boolean)
        .map(async (entry) => {
          const [meta = "", path = ""] = entry.split("\t");
          const { stdout } = await run(
            "git",
            ["cat-file", "blob", meta.split(" ")[2]!],
            { cwd: checkout, encoding: "buffer", maxBuffer: Infinity },
          );
          return [path, sha256Of(stdout)] as const;
        }),
    ),
  );
}

export async function checkVendoredDrift(
  root: string,
  sources: Readonly<Record<string, VendoredSource>>,
  { env, nowMs, ci }: DriftRun,
): Promise<string[]> {
  const notices: string[] = [];
  const problems: string[] = [];
  for (const [name, source] of Object.entries(sources)) {
    if (source.checkout === undefined) continue;
    if (source.skipDrift !== undefined) {
      notices.push(`${name}: ${source.skipDrift}; drift not checked.`);
      continue;
    }
    const variable = checkoutVariable(source.checkout);
    const checkout = await checkoutDir(root, source.checkout, env);
    if (!(await exists(checkout))) {
      if (env[variable]) {
        problems.push(
          `${name}: ${variable} names ${checkout}, which does not exist.`,
        );
      } else {
        notices.push(`${name}: no checkout at ${checkout}; drift not checked.`);
      }
      continue;
    }
    const file = join(source.dest, "provenance.json");
    const provenance = await readRecord(join(root, file));
    if (provenance === undefined) continue;
    if (!isVendoredProvenance(provenance)) {
      problems.push(notCopyRecord(file, name));
      continue;
    }
    if (provenance.sha256 === undefined) {
      problems.push(`${file} records no sha256 of the vendored files.`);
      continue;
    }
    const head = await git(checkout, "rev-parse", "HEAD");
    if (await behindCopy(checkout, { head, recorded: provenance.commit, ci })) {
      notices.push(
        `${name}: ${checkout} at ${head.slice(0, 12)} is behind the copy, which records ${provenance.commit.slice(0, 12)}; drift not checked. Update the checkout, for example git -C ${checkout} pull.`,
      );
      continue;
    }
    const drifts = await driftOf(provenance, checkout);
    if (drifts.length === 0) continue;
    const age = await driftAge(checkout, drifts, nowMs);
    const fails = age.hours === undefined ? ci : age.hours > DRIFT_GRACE_HOURS;
    (fails ? problems : notices).push(
      [
        `${file} records ${source.repository} at ${provenance.commit.slice(0, 12)}. At ${head.slice(0, 12)}, ${checkout} differs:`,
        ...drifts.map((drift) => drift.line),
        ...(drifts.some((drift) =>
          Object.hasOwn(provenance.follows ?? {}, drift.path),
        )
          ? ["Change the file of each port line by hand first."]
          : []),
        ...ageLines(age, checkout, source.repository),
        `Copy the source again: node packages/scripts/scripts/vendor-upstream.ts ${name}`,
      ].join("\n"),
    );
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return notices;
}

async function readRecord(file: string): Promise<unknown> {
  const text = await readFile(file, "utf8").catch(() => undefined);
  return text === undefined ? undefined : JSON.parse(text);
}

function notCopyRecord(file: string, name: string): string {
  return `${file} has no commit or no list of paths, so it is not a copy record of ${name}. Write it again with node packages/scripts/scripts/vendor-upstream.ts ${name}.`;
}

async function behindCopy(
  checkout: string,
  {
    head,
    recorded,
    ci,
  }: { readonly head: string; readonly recorded: string; readonly ci: boolean },
): Promise<boolean> {
  return (await hasCommit(checkout, recorded))
    ? await olderThan(checkout, head, recorded)
    : !ci &&
        (await git(checkout, "rev-parse", "--is-shallow-repository")) ===
          "false";
}

async function olderThan(
  checkout: string,
  commit: string,
  recorded: string,
): Promise<boolean> {
  return (
    commit !== recorded &&
    (await gitSucceeds(
      checkout,
      "merge-base",
      "--is-ancestor",
      commit,
      recorded,
    ))
  );
}

async function hasCommit(checkout: string, commit: string): Promise<boolean> {
  return await gitSucceeds(
    checkout,
    "rev-parse",
    "--verify",
    "--quiet",
    `${commit}^{commit}`,
  );
}

export async function resolveCheckoutCommit({
  checkout,
  ref,
  paths,
  dest,
}: {
  readonly checkout: string;
  readonly ref: string;
  readonly paths: readonly string[];
  readonly dest: string;
}): Promise<string> {
  const changed = await git(checkout, "status", "--porcelain", "--", ...paths);
  if (changed !== "") {
    throw new Error(
      `${checkout} has uncommitted changes under the vendored paths. Commit or remove them first:\n${changed}`,
    );
  }
  const commit = await git(
    checkout,
    "rev-parse",
    "--verify",
    `${ref}^{commit}`,
  );
  const record = await readRecord(join(dest, "provenance.json"));
  const recorded = isVendoredProvenance(record) ? record.commit : undefined;
  if (
    recorded !== undefined &&
    (await hasCommit(checkout, recorded)) &&
    (await olderThan(checkout, commit, recorded))
  ) {
    throw new Error(
      `${ref} of ${checkout} is ${commit.slice(0, 12)}, which is older than the copy in ${dest} at ${recorded.slice(0, 12)}. A refresh does not move a copy back. Update the checkout, for example git -C ${checkout} pull, then copy again.`,
    );
  }
  return commit;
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

async function gitSucceeds(cwd: string, ...args: string[]): Promise<boolean> {
  return await run("git", args, { cwd }).then(
    () => true,
    (error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === 1) {
        return false;
      }
      throw error;
    },
  );
}

async function exists(path: string): Promise<boolean> {
  return await access(path).then(
    () => true,
    () => false,
  );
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
