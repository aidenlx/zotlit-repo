import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";

import type { StepRecord, WalkSource } from "./session.ts";

export interface SessionEvidence {
  stamp: string;
  source: WalkSource | null;
  steps: StepRecord[];
  files: string[];
  video: string | null;
  preview: string | null;
}

export const EVIDENCE_BRANCH = (pr: number) => `walk-evidence/pr-${pr}`;

export const EVIDENCE_IDENTITY = {
  GIT_AUTHOR_NAME: "ZotLit walk evidence",
  GIT_AUTHOR_EMAIL: "walk-evidence@zotlit.invalid",
  GIT_COMMITTER_NAME: "ZotLit walk evidence",
  GIT_COMMITTER_EMAIL: "walk-evidence@zotlit.invalid",
};

export function sourceProblem(
  source: WalkSource | null,
  head: string,
): string | null {
  if (source === null)
    return "The session recorded no commit, so the report cannot say what the walk ran on.";
  const problems = [
    ...(source.commit === head
      ? []
      : [
          `the walk ran on ${source.commit.slice(0, 9)}, not on the head ${head.slice(0, 9)} of the pull request`,
        ]),
    ...(source.dirty ? ["the worktree had uncommitted edits"] : []),
  ];
  return problems.length === 0 ? null : `${problems.join(", and ")}.`;
}

export function readSession(walkDir: string): SessionEvidence {
  const { steps, source } = JSON.parse(
    readFileSync(join(walkDir, "steps.json"), "utf8"),
  ) as {
    steps: StepRecord[];
    source?: WalkSource | null;
  };
  const files = ["steps.ts", "steps.json", ...steps.map(({ shot }) => shot)];
  for (const extra of ["walk.mp4", "walk.gif", "steps.srt"])
    if (existsSync(join(walkDir, extra))) files.push(extra);
  return {
    stamp: basename(join(walkDir, "..")),
    source: source ?? null,
    steps,
    files,
    video: files.includes("walk.mp4") ? "walk.mp4" : null,
    preview: files.includes("walk.gif") ? "walk.gif" : null,
  };
}

function clock(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function reportBody(
  evidence: SessionEvidence,
  url: (file: string) => string,
  { head, videoBytes }: { head: string; videoBytes: number | null },
): string {
  const last = evidence.steps.at(-1);
  const problem = sourceProblem(evidence.source, head);
  const ran = evidence.source
    ? `${evidence.source.commit.slice(0, 9)}${evidence.source.dirty ? " with uncommitted edits" : ""}`
    : "an unrecorded commit";
  const rows = evidence.steps.map(
    ({ n, line, startMs, shot }) =>
      `| ${n} | ${clock(startMs)} | \`${line.replaceAll("|", "\\|")}\` | <a href="${url(shot)}"><img src="${url(shot)}" width="240"></a> |`,
  );
  return [
    "## Walk evidence",
    "",
    `Walk session ${evidence.stamp} on ${ran}: ${evidence.steps.length} ${evidence.steps.length === 1 ? "step" : "steps"} in ${last ? clock(last.endMs) : "0:00"}.`,
    "",
    ...(problem === null
      ? [`This is the head of the pull request.`, ""]
      : [
          `> [!WARNING]\n> This evidence is not of the head of the pull request: ${problem}`,
          "",
        ]),
    ...(evidence.preview
      ? [`![The walk with each step named](${url(evidence.preview)})`, ""]
      : []),
    ...(evidence.video
      ? [
          `[Recording of the whole display (MP4${videoBytes === null ? "" : `, ${(videoBytes / 1_048_576).toFixed(1)} MB`})](${url(evidence.video)})`,
          "",
        ]
      : []),
    "| # | at | step | screen after the step |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    "<details><summary>Step lines for the journey</summary>",
    "",
    "```ts",
    ...evidence.steps.map(({ line }) => line),
    "```",
    "",
    "</details>",
    "",
  ].join("\n");
}

function git(
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
  }).trim();
}

export function pushEvidence({
  root,
  walkDir,
  evidence,
  pr,
}: {
  root: string;
  walkDir: string;
  evidence: SessionEvidence;
  pr: number;
}): string {
  const branch = EVIDENCE_BRANCH(pr);
  const remoteTip = git(root, [
    "ls-remote",
    "origin",
    `refs/heads/${branch}`,
  ]).split("\t")[0];
  const index = join(tmpdir(), `zotlit-walk-evidence-${process.pid}.index`);
  rmSync(index, { force: true });
  const env = { GIT_INDEX_FILE: index };
  try {
    if (remoteTip) {
      git(root, ["fetch", "--quiet", "origin", `refs/heads/${branch}`]);
      git(root, ["read-tree", remoteTip], env);
    }
    for (const file of evidence.files) {
      const blob = git(root, ["hash-object", "-w", join(walkDir, file)]);
      git(
        root,
        [
          "update-index",
          "--add",
          "--cacheinfo",
          `100644,${blob},${evidence.stamp}/${file}`,
        ],
        env,
      );
    }
    const tree = git(root, ["write-tree"], env);
    const commit = git(
      root,
      [
        "commit-tree",
        tree,
        ...(remoteTip ? ["-p", remoteTip] : []),
        "-m",
        `Walk evidence ${evidence.stamp} for pull request #${pr}`,
      ],
      EVIDENCE_IDENTITY,
    );
    git(root, ["push", "--quiet", "origin", `${commit}:refs/heads/${branch}`]);
    return commit;
  } finally {
    rmSync(index, { force: true });
  }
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

export function postReport({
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
}): string {
  const evidence = readSession(walkDir);
  const head = execFileSync(
    "gh",
    ["pr", "view", String(pr), "--json", "headRefOid", "--jq", ".headRefOid"],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
  const problem = sourceProblem(evidence.source, head);
  if (problem !== null && !otherSource)
    throw new Error(
      `Not posted: ${problem} Walk the head of the pull request with a clean worktree, or add --other-source to post this walk with a warning.`,
    );
  const commit = dryRun ? null : pushEvidence({ root, walkDir, evidence, pr });
  const repo = git(root, ["remote", "get-url", "origin"])
    .replace(/^.*github\.com[:/]/, "")
    .replace(/\.git$/, "");
  const url = (file: string) =>
    commit === null
      ? file
      : `https://raw.githubusercontent.com/${repo}/${commit}/${evidence.stamp}/${file}`;
  const body = reportBody(evidence, url, {
    head,
    videoBytes: evidence.video
      ? statSync(join(walkDir, evidence.video)).size
      : null,
  });
  const bodyFile = join(walkDir, "report.md");
  writeFileSync(bodyFile, body);
  if (dryRun)
    return `Dry run: nothing pushed or posted. The comment would be ${bodyFile}`;
  const posted = execFileSync(
    "gh",
    ["pr", "comment", String(pr), "--body-file", bodyFile],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return posted.trim().split("\n")[0]!;
}
