import { regex } from "arkregex";
import { Option, Schema } from "effect";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yargs from "yargs";

export const SITE_TAG_PREFIX = "site-";
export const PRODUCTION_WORKER = "zotlit-docs";
export const PRODUCTION_ORIGIN = "https://zotlit.com";
export const VERSION_PATH = "/version.json";

const SITE_TAG = regex("^site-(?<n>[1-9]\\d*)$");
const PICK_TRAILER = regex(
  "\\(cherry picked from commit (?<sha>[0-9a-f]{40})\\)",
  "g",
);

const SITE_CODE = regex("^Site-Code: (?<sha>[0-9a-f]{40})$", "m");

export function pickedFrom(body: string): string | undefined {
  return [...body.matchAll(PICK_TRAILER)].at(-1)?.groups?.sha;
}

export type SiteMode = "pick" | "sync" | "revert" | "code" | "bootstrap";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface GitOptions {
  env?: Record<string, string>;
  input?: string;
  raw?: boolean;
}

export type Git = (
  args: readonly string[],
  options?: GitOptions,
) => Promise<GitResult>;

export function gitIn(cwd: string): Git {
  return (args, options = {}) =>
    new Promise((resolve) => {
      const child = execFile(
        "git",
        [...args],
        {
          cwd,
          maxBuffer: 64 * 1024 * 1024,
          env: { ...process.env, ...options.env },
        },
        (error, stdout, stderr) => {
          const code =
            error === null
              ? 0
              : typeof error.code === "number"
                ? error.code
                : 1;
          resolve({
            code,
            stdout: options.raw === true ? stdout : stdout.trim(),
            stderr: stderr.trim(),
          });
        },
      );
      if (options.input === undefined) child.stdin?.end();
      else child.stdin?.end(options.input);
    });
}

async function out(
  git: Git,
  args: readonly string[],
  options?: GitOptions,
): Promise<string> {
  const result = await git(args, options);
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

export function siteTagNumber(tag: string): number | undefined {
  const match = SITE_TAG.exec(tag);
  return match ? Number(match.groups.n) : undefined;
}

export function nextSiteTag(tags: Iterable<string>): string {
  let max = 0;
  for (const tag of tags) max = Math.max(max, siteTagNumber(tag) ?? 0);
  return `${SITE_TAG_PREFIX}${max + 1}`;
}

export async function isAncestor(
  git: Git,
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  const result = await git([
    "merge-base",
    "--is-ancestor",
    ancestor,
    descendant,
  ]);
  if (result.code > 1) {
    throw new Error(`git merge-base --is-ancestor failed: ${result.stderr}`);
  }
  return result.code === 0;
}

export async function commitOf(git: Git, ref: string): Promise<string> {
  return await out(git, ["rev-parse", "--verify", `${ref}^{commit}`]);
}

async function treeOf(git: Git, commit: string): Promise<string> {
  return await out(git, ["rev-parse", `${commit}^{tree}`]);
}

async function commitTree(
  git: Git,
  {
    tree,
    parents,
    message,
  }: { tree: string; parents: readonly string[]; message: string },
): Promise<string> {
  return await out(git, [
    "commit-tree",
    tree,
    ...parents.flatMap((parent) => ["-p", parent]),
    "-m",
    message,
  ]);
}

export interface Pick {
  sha: string;
  subject: string;
  pr?: number;
}

export interface PickRequest {
  pr: number;
  commit?: string;
}

const PICK_ARG = regex("^(?<pr>[1-9]\\d*)(?::(?<commit>[0-9a-f]{7,40}))?$");

export function parsePick(value: string): PickRequest {
  const match = PICK_ARG.exec(value);
  if (!match) {
    throw new Error(
      `--pick takes a record PR number, or a PR number and a commit prefix of 7 or more characters such as 478:04f807253, not "${value}".`,
    );
  }
  const { pr, commit } = match.groups;
  return commit === undefined ? { pr: Number(pr) } : { pr: Number(pr), commit };
}

export function prPicks(
  request: PickRequest,
  commits: readonly string[],
): string[] {
  const { pr, commit } = request;
  if (commit === undefined) return [...commits];
  const matches = commits.filter((sha) => sha.startsWith(commit));
  if (matches.length === 0) {
    throw new Error(`${commit} is not a commit of record PR #${pr}.`);
  }
  if (matches.length > 1) {
    throw new Error(
      `${commit} names several commits of record PR #${pr}: give a longer prefix.`,
    );
  }
  return matches;
}

export interface PickPlan {
  pending: string[];
  live: string[];
}

export async function planPicks(
  git: Git,
  { live, main, shas }: { live: string; main: string; shas: readonly string[] },
): Promise<PickPlan> {
  for (const sha of shas) {
    if (!(await isAncestor(git, sha, main))) {
      throw new Error(
        `${sha.slice(0, 12)} is not on main. Land the change first: the site serves only changes that main holds.`,
      );
    }
  }
  const wanted = new Set(shas);
  const pending = (
    await out(git, ["rev-list", "--reverse", main, "--not", live])
  )
    .split("\n")
    .filter((sha) => wanted.has(sha));
  return { pending, live: shas.filter((sha) => !pending.includes(sha)) };
}

export interface PickResult {
  commit: string;
  picked: Pick[];
  contained: Pick[];
}

export async function pickOnto(
  git: Git,
  base: string,
  shas: readonly string[],
): Promise<PickResult> {
  let head = base;
  const picked: Pick[] = [];
  const contained: Pick[] = [];
  for (const sha of shas) {
    const subject = await out(git, ["log", "-1", "--format=%s", sha]);
    const merge = await git([
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      "--merge-base",
      `${sha}^`,
      head,
      sha,
    ]);
    const [tree = "", ...conflicts] = merge.stdout.split("\n").filter(Boolean);
    if (merge.code !== 0) {
      throw new Error(
        `${sha.slice(0, 12)} (${subject}) conflicts with the live site in: ${conflicts.join(", ") || merge.stderr}. It depends on a change the live site lacks: pick that change too, or release with --to once main is ready.`,
      );
    }
    if (tree === (await treeOf(git, head))) {
      contained.push({ sha, subject });
      continue;
    }
    const body = await out(git, ["log", "-1", "--format=%B", sha]);
    head = await commitTree(git, {
      tree,
      parents: [head],
      message: `${body}\n\n(cherry picked from commit ${sha})`,
    });
    picked.push({ sha, subject });
  }
  return { commit: head, picked, contained };
}

export interface SyncResult {
  commit: string;
  lost: Pick[];
  reverts: Pick[];
}

export async function syncTo(
  git: Git,
  { live, target, main }: { live: string; target: string; main: string },
): Promise<SyncResult> {
  if (await isAncestor(git, live, target)) {
    return { commit: target, lost: [], reverts: [] };
  }
  const onlyLive = (await out(git, ["rev-list", live, "--not", target]))
    .split("\n")
    .filter(Boolean);
  const lost: Pick[] = [];
  const reverts: Pick[] = [];
  for (const sha of onlyLive) {
    const body = await out(git, ["log", "-1", "--format=%B", sha]);
    const subject = body.split("\n")[0] ?? "";
    if (await isAncestor(git, sha, main)) {
      lost.push({ sha, subject });
      continue;
    }
    const original = pickedFrom(body);
    if (original !== undefined) {
      if (!(await isAncestor(git, original, target))) {
        lost.push({ sha: original, subject });
      }
      continue;
    }
    const code = SITE_CODE.exec(body)?.groups.sha;
    if (code !== undefined && !(await isAncestor(git, code, target))) {
      lost.push({ sha: code, subject });
      continue;
    }
    if (body.includes("\nSite-Revert: ") || code !== undefined) {
      reverts.push({ sha, subject });
    }
  }
  const commit = await commitTree(git, {
    tree: await treeOf(git, target),
    parents: [live, target],
    message: `Sync the site to main at ${target.slice(0, 12)}`,
  });
  return { commit, lost, reverts };
}

export async function revertTo(
  git: Git,
  live: string,
  tag: string,
): Promise<string> {
  const target = await commitOf(git, tag);
  return await commitTree(git, {
    tree: await treeOf(git, target),
    parents: [live],
    message: `Serve the content of ${tag} again\n\nSite-Revert: ${tag}`,
  });
}

const CONTENT_PATHS = ["apps/docs/content", "apps/docs/public/img", "messages"];

export async function revertContent(
  git: Git,
  live: string,
  prepared: string,
): Promise<string> {
  const target = await commitOf(git, prepared);
  const diff = (paths: string[]) =>
    out(git, [
      "diff",
      "--name-only",
      "--no-renames",
      live,
      target,
      "--",
      ...paths,
    ]);
  const outside = [
    await diff([".", ...CONTENT_PATHS.map((path) => `:(exclude)${path}`)]),
    await diff(CODE_OWNED_PATHS),
  ]
    .filter((files) => files !== "")
    .join("\n");
  if (outside !== "") {
    throw new Error(
      `--revert-content serves only the docs content, its images and the messages of a commit, but ${prepared} also changes ${outside.split("\n").join(", ")}.`,
    );
  }
  const body = await out(git, ["log", "-1", "--format=%B", target]);
  return await commitTree(git, {
    tree: await treeOf(git, target),
    parents: [live],
    message: `${body}\n\nSite-Revert: ${target}`,
  });
}

export const LIVE_CONTENT_PATHS = [
  "apps/docs/content",
  "apps/docs/public/img",
  "skills",
];
const CODE_OWNED_PATHS = ["apps/docs/public/img/landing"];
const DOCS_CONTENT = "apps/docs/content/";
const DOCS_COMPONENTS = "apps/docs/src/components";
const OLD_IMPORT = regex("(?<quote>[\"'])@/(?<target>[^\"']+)\\k<quote>", "g");
const NEW_COMPONENT_IMPORT = regex(
  "(?<quote>[\"'])#components/(?<name>[^\"']+)\\.tsx\\k<quote>",
  "g",
);
const MESSAGE_CALL = regex("\\bm\\.(?<key>[A-Za-z_]\\w*)\\s*\\(", "g");

export interface ImportConversion {
  text: string;
  missing: string[];
  unknown: string[];
}

export function convertImports(
  text: string,
  hasComponent: (name: string) => boolean,
): ImportConversion {
  const missing: string[] = [];
  const unknown: string[] = [];
  const converted = text.replaceAll(OLD_IMPORT, (whole, ...rest) => {
    const groups = rest.at(-1) as { quote: string; target: string };
    const { quote, target } = groups;
    if (target === "paraglide/messages.js") {
      return `${quote}#paraglide/messages.js${quote}`;
    }
    if (target.startsWith("components/")) {
      const name = target.slice("components/".length).replace(/\.tsx?$/, "");
      if (!hasComponent(name)) {
        missing.push(name);
        return whole;
      }
      return `${quote}#components/${name}.tsx${quote}`;
    }
    unknown.push(`@/${target}`);
    return whole;
  });
  for (const match of text.matchAll(NEW_COMPONENT_IMPORT)) {
    const name = match.groups?.name;
    if (name !== undefined && !hasComponent(name)) missing.push(name);
  }
  return { text: converted, missing, unknown };
}

function underContent(path: string): boolean {
  return (
    LIVE_CONTENT_PATHS.some(
      (root) => path === root || path.startsWith(`${root}/`),
    ) &&
    !CODE_OWNED_PATHS.some(
      (root) => path === root || path.startsWith(`${root}/`),
    )
  );
}

interface TreeEntry {
  mode: string;
  sha: string;
  path: string;
}

async function contentEntries(git: Git, commit: string): Promise<TreeEntry[]> {
  const listing = await out(
    git,
    ["ls-tree", "-r", "-z", "--full-tree", commit, "--", ...LIVE_CONTENT_PATHS],
    { raw: true },
  );
  return listing
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [meta = "", path = ""] = line.split("\t");
      const [mode = "", , sha = ""] = meta.split(" ");
      return { mode, sha, path };
    })
    .filter((entry) => underContent(entry.path));
}

async function baseLocaleOf(git: Git, commit: string): Promise<string> {
  const settings = JSON.parse(
    await out(git, ["show", `${commit}:project.inlang/settings.json`]),
  ) as { baseLocale: string };
  return settings.baseLocale;
}

async function messageFiles(
  git: Git,
  commit: string,
): Promise<Map<string, string>> {
  const paths = (
    await out(git, ["ls-tree", "--name-only", commit, "--", "messages/"])
  )
    .split("\n")
    .filter((path) => path.endsWith(".json"));
  const files = new Map<string, string>();
  for (const path of paths) {
    files.set(
      path,
      await out(git, ["show", `${commit}:${path}`], { raw: true }),
    );
  }
  return files;
}

export function appendMessages(
  text: string,
  additions: Readonly<Record<string, unknown>>,
): string {
  const lines = Object.entries(additions).map(
    ([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`,
  );
  if (lines.length === 0) return text;
  const head = text.trimEnd().slice(0, -1).trimEnd();
  return `${head}${head.endsWith("{") ? "" : ","}\n${lines.join(",\n")}\n}\n`;
}

export interface CodeRelease {
  commit: string;
  converted: string[];
  carried: string[];
}

export async function codeRelease(
  git: Git,
  { live, liveTag, code }: { live: string; liveTag: string; code: string },
): Promise<CodeRelease> {
  const target = await commitOf(git, code);
  const [kept, replaced, components, baseLocale, codeMessages, liveMessages] =
    await Promise.all([
      contentEntries(git, live),
      contentEntries(git, target),
      out(git, ["ls-tree", "-r", "--name-only", target, "--", DOCS_COMPONENTS]),
      baseLocaleOf(git, target),
      messageFiles(git, target),
      messageFiles(git, live),
    ]);
  const catalog = (files: Map<string, string>, path: string) =>
    JSON.parse(files.get(path) ?? "{}") as Record<string, unknown>;
  const basePath = `messages/${baseLocale}.json`;
  const codeKeys = catalog(codeMessages, basePath);
  const liveKeys = catalog(liveMessages, basePath);
  const componentFiles = new Set(components.split("\n"));
  const hasComponent = (name: string) =>
    componentFiles.has(`${DOCS_COMPONENTS}/${name}.tsx`);

  const problems: string[] = [];
  const used = new Map<string, string>();
  const converted: string[] = [];
  const entries: TreeEntry[] = [];
  for (const entry of kept) {
    if (!entry.path.startsWith(DOCS_CONTENT)) {
      entries.push(entry);
      continue;
    }
    const text = await out(git, ["cat-file", "blob", entry.sha], { raw: true });
    for (const match of text.matchAll(MESSAGE_CALL)) {
      const key = match.groups?.key;
      if (key !== undefined && !used.has(key)) used.set(key, entry.path);
    }
    const result = convertImports(text, hasComponent);
    for (const name of result.missing) {
      problems.push(
        `${entry.path} imports the component ${name}, which ${DOCS_COMPONENTS} of ${target.slice(0, 12)} lacks.`,
      );
    }
    for (const specifier of result.unknown) {
      problems.push(
        `${entry.path} imports ${specifier}, which has no #-subpath counterpart that this release knows.`,
      );
    }
    if (result.text === text) {
      entries.push(entry);
      continue;
    }
    const sha = await out(git, ["hash-object", "-w", "--stdin"], {
      input: result.text,
    });
    entries.push({ ...entry, sha });
    converted.push(entry.path);
  }
  const absent = [...used].filter(([key]) => !(key in codeKeys));
  const carried = absent.map(([key]) => key).filter((key) => key in liveKeys);
  const lost = absent.filter(([key]) => !(key in liveKeys));
  if (lost.length > 0) {
    problems.push(
      `Neither the messages of ${target.slice(0, 12)} nor those of ${liveTag} hold keys that the content of ${liveTag} uses: ${lost.map(([key, path]) => `${key} (${path})`).join(", ")}.`,
    );
  }
  if (problems.length > 0) {
    throw new Error(
      [
        `The code of ${target.slice(0, 12)} cannot render the content of ${liveTag}:`,
        ...problems.map((problem) => `  ${problem}`),
      ].join("\n"),
    );
  }

  for (const [path, text] of codeMessages) {
    const from = catalog(liveMessages, path);
    const into = catalog(codeMessages, path);
    const additions = Object.fromEntries(
      carried
        .filter((key) => key in from && !(key in into))
        .map((key) => [key, from[key]]),
    );
    if (Object.keys(additions).length === 0) continue;
    const sha = await out(git, ["hash-object", "-w", "--stdin"], {
      input: appendMessages(text, additions),
    });
    entries.push({ mode: "100644", sha, path });
  }

  const keptPaths = new Set(entries.map((entry) => entry.path));
  const indexInfo = [
    ...replaced
      .filter((entry) => !keptPaths.has(entry.path))
      .map((entry) => `0 ${"0".repeat(40)}\t${entry.path}`),
    ...entries.map((entry) => `${entry.mode} ${entry.sha}\t${entry.path}`),
  ];
  const dir = await mkdtemp(join(tmpdir(), "site-release-"));
  try {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    await out(git, ["read-tree", target], { env });
    await out(git, ["update-index", "-z", "--index-info"], {
      env,
      input: indexInfo.map((line) => `${line}\0`).join(""),
    });
    const tree = await out(git, ["write-tree"], { env });
    if (tree === (await treeOf(git, live))) {
      return { commit: live, converted, carried };
    }
    const commit = await commitTree(git, {
      tree,
      parents: [live],
      message: [
        `Serve the site code of main at ${target.slice(0, 12)} with the content of ${liveTag}`,
        "",
        ...(carried.length === 0
          ? []
          : [
              `The messages keep the ${liveTag} values of keys that main dropped: ${carried.join(", ")}.`,
              "",
            ]),
        `Site-Code: ${target}`,
        `Site-Content: ${liveTag}`,
      ].join("\n"),
    });
    return { commit, converted, carried };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function tagMessage(fields: {
  tag: string;
  mode: SiteMode;
  live: string | undefined;
  main: string;
  picks: readonly Pick[];
  code?: string;
  carried?: readonly string[];
}): string {
  return [
    fields.tag,
    "",
    `Mode: ${fields.mode}`,
    `Live: ${fields.live ?? "none"}`,
    `Main: ${fields.main}`,
    ...(fields.code === undefined
      ? []
      : [`Code: ${fields.code}`, `Content: ${fields.live ?? "none"}`]),
    ...(fields.carried === undefined || fields.carried.length === 0
      ? []
      : [`Carried messages: ${fields.carried.join(", ")}`]),
    ...fields.picks.map(
      (pick) =>
        `Pick: ${pick.sha} ${pick.subject}${pick.pr === undefined ? "" : ` (#${pick.pr})`}`,
    ),
    "",
  ].join("\n");
}

export function tagMode(message: string): SiteMode | undefined {
  const mode = regex(
    "^Mode: (?<mode>pick|sync|revert|code|bootstrap)$",
    "m",
  ).exec(message)?.groups.mode;
  return mode;
}

export async function publishRelease(
  git: Git,
  fields: { tag: string; commit: string; message: string; dryRun: boolean },
): Promise<boolean> {
  if (fields.dryRun) return false;
  await out(git, [
    "tag",
    "-a",
    fields.tag,
    fields.commit,
    "-m",
    fields.message,
  ]);
  await out(git, ["push", "--quiet", "origin", `refs/tags/${fields.tag}`]);
  return true;
}

export type DeployVerdict =
  | { ok: true; reason: string }
  | { ok: false; reason: string };

export async function deployVerdict(
  git: Git,
  fields: { tag: string; live: string | undefined },
): Promise<DeployVerdict> {
  const { tag, live } = fields;
  if (live === tag) return { ok: false, reason: `${tag} is already live.` };
  const mode = tagMode(
    await out(git, ["tag", "-l", "--format=%(contents)", tag]),
  );
  if (live === undefined || siteTagNumber(live) === undefined) {
    return mode === "bootstrap"
      ? { ok: true, reason: `${tag} bootstraps the site releases.` }
      : {
          ok: false,
          reason: `The live version carries no site tag (${live ?? "none"}). Release once with --bootstrap.`,
        };
  }
  if (
    (await git(["rev-parse", "--verify", "--quiet", `refs/tags/${live}`]))
      .code !== 0
  ) {
    return {
      ok: false,
      reason: `The live tag ${live} is missing from this clone.`,
    };
  }
  return (await isAncestor(git, live, tag))
    ? { ok: true, reason: `${tag} descends from the live ${live}.` }
    : {
        ok: false,
        reason: `${tag} does not descend from the live ${live}: it would drop changes that are live. Release again from the live site.`,
      };
}

const versionDocument = Schema.Struct({ tag: Schema.NullOr(Schema.String) });

export function parseVersionDocument(input: unknown): string | undefined {
  const parsed = Schema.decodeUnknownOption(versionDocument)(input);
  return Option.isSome(parsed) ? (parsed.value.tag ?? undefined) : undefined;
}

const deploymentsResponse = Schema.Struct({
  result: Schema.Struct({
    deployments: Schema.Array(
      Schema.Struct({
        versions: Schema.Array(
          Schema.Struct({
            version_id: Schema.String,
            percentage: Schema.Finite,
          }),
        ),
      }),
    ),
  }),
});

const versionResponse = Schema.Struct({
  result: Schema.Struct({
    annotations: Schema.optional(
      Schema.Struct({ "workers/tag": Schema.optional(Schema.String) }),
    ),
  }),
});

export interface Cloudflare {
  accountId: string;
  token: string;
  worker: string;
  fetch?: typeof fetch;
}

async function cloudflare(
  api: Cloudflare,
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  const response = await (api.fetch ?? fetch)(
    `https://api.cloudflare.com/client/v4/accounts/${api.accountId}/workers/scripts/${api.worker}${path}`,
    {
      ...init,
      headers: {
        authorization: `Bearer ${api.token}`,
        "content-type": "application/json",
      },
    },
  );
  if (!response.ok) {
    throw new Error(
      `Cloudflare ${init?.method ?? "GET"} ${path} answered ${response.status}: ${await response.text()}`,
    );
  }
  return await response.json();
}

export async function liveVersion(
  api: Cloudflare,
): Promise<{ versionId: string; tag: string | undefined }> {
  const { result } = Schema.decodeUnknownSync(deploymentsResponse)(
    await cloudflare(api, "/deployments"),
  );
  const versions = result.deployments[0]?.versions ?? [];
  const only = versions[0];
  if (versions.length !== 1 || only === undefined || only.percentage !== 100) {
    throw new Error(
      `The live deployment of ${api.worker} splits traffic (${JSON.stringify(versions)}). Finish or roll back that gradual deployment first.`,
    );
  }
  const version = Schema.decodeUnknownSync(versionResponse)(
    await cloudflare(api, `/versions/${only.version_id}`),
  );
  return {
    versionId: only.version_id,
    tag: version.result.annotations?.["workers/tag"],
  };
}

export async function versionTag(
  api: Cloudflare,
  versionId: string,
): Promise<string | undefined> {
  const version = Schema.decodeUnknownSync(versionResponse)(
    await cloudflare(api, `/versions/${versionId}`),
  );
  return version.result.annotations?.["workers/tag"];
}

export async function deployVersion(
  api: Cloudflare,
  versionId: string,
  message: string,
): Promise<void> {
  await cloudflare(api, "/deployments", {
    method: "POST",
    body: JSON.stringify({
      strategy: "percentage",
      versions: [{ version_id: versionId, percentage: 100 }],
      annotations: { "workers/message": message.slice(0, 1000) },
    }),
  });
}

export interface ReleaseRequest {
  pick?: PickRequest[];
  to?: string;
  revertTo?: string;
  revertContent?: string;
  code?: { commit: string | undefined };
  bootstrap: boolean;
  dryRun: boolean;
}

export function releaseCli(args: readonly string[], main: string) {
  return yargs([...args])
    .scriptName("site:release")
    .option("pick", {
      type: "string",
      array: true,
      describe: "record PR numbers, or <pr>:<commit> for one commit of a PR",
      coerce: (values: string[]) => values.map(parsePick),
    })
    .option("to", { type: "string", describe: `a commit of ${main}` })
    .option("revert-to", { type: "string", describe: "an earlier site tag" })
    .option("revert-content", {
      type: "string",
      describe: "a commit that holds the docs content and messages to serve",
    })
    .option("code", {
      type: "string",
      describe: `a commit of ${main} whose site code serves the live content`,
    })
    .option("bootstrap", { type: "boolean" })
    .option("dry-run", { type: "boolean", default: false })
    .conflicts("pick", ["to", "revert-to", "bootstrap"])
    .conflicts("revert-to", ["to", "bootstrap"])
    .conflicts("revert-content", ["pick", "to", "revert-to", "bootstrap"])
    .conflicts("code", [
      "pick",
      "to",
      "revert-to",
      "revert-content",
      "bootstrap",
    ])
    .check((argv) => {
      if (
        argv.pick === undefined &&
        argv.revertTo === undefined &&
        argv.revertContent === undefined &&
        argv.code === undefined &&
        argv.to === undefined &&
        !argv.bootstrap
      ) {
        throw new Error(
          "Name a mode: --pick, --to, --code, --revert-to, or --revert-content.",
        );
      }
      if (argv.pick !== undefined && argv.pick.length === 0) {
        throw new Error("--pick takes at least one record PR number.");
      }
      return true;
    })
    .strict()
    .version(false);
}

export function releaseRequest(argv: {
  pick?: PickRequest[];
  to?: string;
  revertTo?: string;
  revertContent?: string;
  code?: string;
  bootstrap?: boolean;
  dryRun: boolean;
}): ReleaseRequest {
  return {
    pick: argv.pick,
    to: argv.to === "" ? undefined : argv.to,
    revertTo: argv.revertTo,
    revertContent: argv.revertContent,
    code:
      argv.code === undefined
        ? undefined
        : { commit: argv.code === "" ? undefined : argv.code },
    bootstrap: argv.bootstrap ?? false,
    dryRun: argv.dryRun,
  };
}
