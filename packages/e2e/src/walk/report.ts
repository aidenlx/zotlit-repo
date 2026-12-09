import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, relative } from "node:path";

import { checkBuild } from "@zotlit/search-tokenizer/libraries.ts";
import { sourceDigest } from "@zotlit/search-tokenizer/source-digest.ts";
import {
  githubStore,
  unpack,
} from "@zotlit/search-tokenizer/tokenizer-build.ts";

import type { StepRecord, WalkSource } from "./session.ts";
import { commitDigest } from "./source.ts";

export interface SessionEvidence {
  stamp: string;
  source: WalkSource | null;
  steps: StepRecord[];
  shots: string[];
  files: string[];
  video: string | null;
  preview: string | null;
}

export const EVIDENCE_BUCKET = "zotlit-pr-evidence";
export const EVIDENCE_HOST =
  "https://pub-b5a7338e2af2433eae10d89320e189ff.r2.dev";
export const RETENTION_DAYS = 180;
/** GitHub's image proxy serves 5,093,483 bytes and refuses 5,366,833 (measured 2026-12-09): the limit is 5 MiB. */
export const IMAGE_PROXY_LIMIT = 5 * 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  ".gif": "image/gif",
  ".json": "application/json",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".srt": "text/plain; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
};

export function evidenceKey({
  repo,
  pr,
  token,
  file,
  bytes,
}: {
  repo: string;
  pr: number;
  token: string;
  file: string;
  bytes: Uint8Array;
}): string {
  return `${repo}/pr-${pr}/${token}/${createHash("sha256").update(bytes).digest("hex")}${extname(file)}`;
}

export interface SourceVerdict {
  ran: string;
  problem: string | null;
}

export function judgeSource(
  source: WalkSource | null,
  {
    head,
    headCopy,
    commitCopy,
  }: { head: string; headCopy: string; commitCopy: string | null },
): SourceVerdict {
  if (source?.copy === undefined)
    return {
      ran: "an unrecorded copy",
      problem:
        "the session recorded no hash of the copied files, so the report cannot say what the walk ran on.",
    };
  if (source.copy === headCopy) return { ran: head.slice(0, 9), problem: null };
  const commit = source.commit.slice(0, 9);
  const clean = source.copy === commitCopy;
  const ran = clean
    ? commit
    : `files that differ from ${commit} (uncommitted edits, or a change to the worktree while the walk started)`;
  return {
    ran,
    problem: clean
      ? `the walk ran on ${commit}, not on the head ${head.slice(0, 9)} of the pull request.`
      : `the copied files are not those of the head ${head.slice(0, 9)} of the pull request: uncommitted edits, or a change to the worktree while the walk started (the worktree was at ${commit} when the walk was ready).`,
  };
}

export interface StoredBuild {
  digest: string;
  sha256: Readonly<Record<string, string>> | null;
}

export function judgeBuild(
  build: Readonly<Record<string, string>> | undefined,
  stored: StoredBuild,
): string | null {
  if (build === undefined)
    return "the session recorded no hash of the Tokenizer Build, so the report cannot say which native library the walk ran.";
  if (stored.sha256 === null)
    return `the store has no Tokenizer Build of the source digest ${stored.digest.slice(0, 12)} of the head, so the report cannot check the Tokenizer Build that the walk ran.`;
  const differ = Object.entries(stored.sha256)
    .filter(([file, sha256]) => build[file] !== sha256)
    .map(([file]) => file);
  return differ.length === 0
    ? null
    : `the Tokenizer Build that the walk ran is not the stored build of the head: ${differ.join(", ")} ${differ.length === 1 ? "differs" : "differ"}.`;
}

async function storedBuild(root: string, head: string): Promise<StoredBuild> {
  const digest = sourceDigest(root, head);
  const answer = await githubStore().get(digest);
  if (answer.kind === "absent") return { digest, sha256: null };
  if (answer.kind === "unreachable")
    throw new Error(
      `The store of Tokenizer Builds is unreachable (${answer.detail}). The report checks the Tokenizer Build of the walk against it; connect to the network and report again.`,
    );
  const folder = mkdtempSync(join(tmpdir(), "walk-build-"));
  try {
    unpack(answer.archive, folder);
    const checked = checkBuild(folder, digest);
    if (!checked.ok)
      throw new Error(
        `The stored Tokenizer Build of the source digest ${digest} failed its check: ${checked.detail}.`,
      );
    return { digest, sha256: checked.build.sha256 };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export function readSession(walkDir: string): SessionEvidence {
  const { steps, source } = JSON.parse(
    readFileSync(join(walkDir, "steps.json"), "utf8"),
  ) as {
    steps: StepRecord[];
    source?: WalkSource | null;
  };
  const shots = existsSync(join(walkDir, "shots"))
    ? readdirSync(join(walkDir, "shots"))
        .filter((name) => name.endsWith(".png"))
        .toSorted()
        .map((name) => `shots/${name}`)
    : [];
  const files = [
    "steps.ts",
    "steps.json",
    ...steps.map(({ shot }) => shot),
    ...shots,
  ];
  for (const extra of ["walk.mp4", "walk.gif", "steps.srt"])
    if (existsSync(join(walkDir, extra))) files.push(extra);
  return {
    stamp: basename(join(walkDir, "..")),
    source: source ?? null,
    steps,
    shots,
    files,
    video: files.includes("walk.mp4") ? "walk.mp4" : null,
    preview: files.includes("walk.gif") ? "walk.gif" : null,
  };
}

function mebibytes(size: number): string {
  return size < 1_048_576
    ? `${Math.max(1, Math.round(size / 1024))} KiB`
    : `${(size / 1_048_576).toFixed(1)} MiB`;
}

function clock(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function reportBody(
  evidence: SessionEvidence,
  url: (file: string) => string,
  {
    verdict,
    bytes,
  }: { verdict: SourceVerdict; bytes: (file: string) => number },
): string {
  const last = evidence.steps.at(-1);
  const { ran, problem } = verdict;
  const sessionFiles = ["steps.ts", "steps.json", "steps.srt"].filter((file) =>
    evidence.files.includes(file),
  );
  const rows = evidence.steps.map(
    ({ n, line, startMs, shot }) =>
      `| ${n} | ${clock(startMs)} | \`${line.replaceAll("|", "\\|")}\` | <a href="${url(shot)}"><img src="${url(shot)}" width="240"></a> |`,
  );
  return [
    "## Walk evidence",
    "",
    `Walk session ${evidence.stamp} on ${ran}: ${evidence.steps.length} ${evidence.steps.length === 1 ? "step" : "steps"} in ${last ? clock(last.endMs) : "0:00"}.`,
    "",
    ...(Object.keys(evidence.source?.flags ?? {}).length === 0
      ? []
      : [
          `Run with ${Object.entries(evidence.source?.flags ?? {})
            .map(([name, value]) => `\`${name}=${value}\``)
            .join(", ")}.`,
          "",
        ]),
    ...(problem === null
      ? [`This is the head of the pull request.`, ""]
      : [
          `> [!WARNING]\n> This evidence is not of the head of the pull request: ${problem}`,
          "",
        ]),
    ...(evidence.preview === null
      ? []
      : bytes(evidence.preview) <= IMAGE_PROXY_LIMIT
        ? [`![The walk with each step named](${url(evidence.preview)})`, ""]
        : [
            `[Preview of the walk (GIF, ${mebibytes(bytes(evidence.preview))}; GitHub shows a GIF inline only up to 5 MiB)](${url(evidence.preview)})`,
            "",
          ]),
    ...(evidence.video
      ? [
          `[Recording of the whole display (MP4, ${mebibytes(bytes(evidence.video))})](${url(evidence.video)})`,
          "",
        ]
      : []),
    "| # | at | step | screen after the step |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    ...(evidence.shots.length === 0
      ? []
      : [
          "| shot | screen |",
          "| --- | --- |",
          ...evidence.shots.map(
            (shot) =>
              `| ${basename(shot, ".png")} | <a href="${url(shot)}"><img src="${url(shot)}" width="240"></a> |`,
          ),
          "",
        ]),
    ...(sessionFiles.length === 0
      ? []
      : [
          `Files of the session: ${sessionFiles.map((file) => `[${file}](${url(file)})`).join(", ")}.`,
          "",
        ]),
    "<details><summary>Step lines for the journey</summary>",
    "",
    "```ts",
    ...evidence.steps.map(({ line }) => line),
    "```",
    "",
    "</details>",
    "",
    `The files of this report are deleted ${RETENTION_DAYS} days after the upload.`,
    "",
  ].join("\n");
}

export function latestSession(root: string): string {
  const base = join(root, ".scratch", "walk");
  const sessions = readdirSync(base)
    .map((name) => join(base, name, "walk"))
    .filter((dir) => existsSync(join(dir, "steps.json")))
    .toSorted();
  const latest = sessions.at(-1);
  if (!latest)
    throw new Error(`No walk session with steps under ${relative(root, base)}`);
  return latest;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function putObject(
  root: string,
  { key, file }: { key: string; file: string },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "pnpm",
      [
        "--filter",
        "@zotlit/docs",
        "exec",
        "cf",
        "r2",
        "objects",
        "put",
        key,
        "--bucket-name",
        EVIDENCE_BUCKET,
        "--content-type",
        CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
        "--file",
        file,
        "--quiet",
      ],
      { cwd: root, stdio: ["ignore", "ignore", "pipe"] },
    );
    const errors: Buffer[] = [];
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(
            `The upload of ${basename(file)} to the bucket ${EVIDENCE_BUCKET} failed (exit ${code}). Log in to Cloudflare with the cf CLI of @zotlit/docs, then report again.\n${Buffer.concat(errors).toString().trim().split("\n").slice(-3).join("\n")}`,
          ),
        );
    });
  });
}

async function uploadEvidence({
  root,
  walkDir,
  files,
  repo,
  pr,
}: {
  root: string;
  walkDir: string;
  files: string[];
  repo: string;
  pr: number;
}): Promise<Map<string, string>> {
  const token = randomBytes(16).toString("hex");
  const objects = files.map((file) => ({
    name: file,
    file: join(walkDir, file),
    key: evidenceKey({
      repo,
      pr,
      token,
      file,
      bytes: readFileSync(join(walkDir, file)),
    }),
  }));
  const queue = [...objects];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift())
        await putObject(root, next);
    }),
  );
  return new Map(
    objects.map(({ name, key }) => [name, `${EVIDENCE_HOST}/${key}`]),
  );
}

export async function postReport({
  root,
  pr,
  walkDir,
  dryRun = false,
  otherSource = false,
}: {
  root: string;
  pr: number;
  walkDir: string;
  dryRun?: boolean;
  otherSource?: boolean;
}): Promise<string> {
  const evidence = readSession(walkDir);
  const head = execFileSync(
    "gh",
    ["pr", "view", String(pr), "--json", "headRefOid", "--jq", ".headRefOid"],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
  const known = (sha: string) =>
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
      cwd: root,
      stdio: "ignore",
    });
  const fetchCommit = (sha: string) => {
    try {
      known(sha);
    } catch {
      git(root, ["fetch", "--quiet", "origin", sha]);
    }
  };
  fetchCommit(head);
  let commitCopy: string | null = null;
  if (evidence.source)
    try {
      fetchCommit(evidence.source.commit);
      commitCopy = commitDigest(root, evidence.source.commit);
    } catch {
      commitCopy = null;
    }
  const copied = judgeSource(evidence.source, {
    head,
    headCopy: commitDigest(root, head),
    commitCopy,
  });
  const built =
    copied.problem === null
      ? judgeBuild(evidence.source?.build, await storedBuild(root, head))
      : null;
  const verdict = built === null ? copied : { ...copied, problem: built };
  if (verdict.problem !== null && !otherSource)
    throw new Error(
      `Not posted: ${verdict.problem} Walk the head of the pull request with a clean worktree, or add --other-source to post this walk with a warning.`,
    );
  const repo = git(root, ["remote", "get-url", "origin"])
    .replace(/^.*github\.com[:/]/, "")
    .replace(/\.git$/, "");
  const urls = dryRun
    ? null
    : await uploadEvidence({ root, walkDir, files: evidence.files, repo, pr });
  const body = reportBody(evidence, (file) => urls?.get(file) ?? file, {
    verdict,
    bytes: (file) => statSync(join(walkDir, file)).size,
  });
  const bodyFile = join(walkDir, "report.md");
  writeFileSync(bodyFile, body);
  if (dryRun)
    return `Dry run: nothing uploaded or posted. The comment would be ${bodyFile}`;
  const posted = execFileSync(
    "gh",
    ["pr", "comment", String(pr), "--body-file", bodyFile],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return posted.trim().split("\n")[0]!;
}
