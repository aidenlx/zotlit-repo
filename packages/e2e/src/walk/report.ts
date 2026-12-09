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

import type { StepRecord } from "./session.ts";

export interface SessionEvidence {
  stamp: string;
  steps: StepRecord[];
  files: string[];
  video: string | null;
  preview: string | null;
}

export const EVIDENCE_BRANCH = (pr: number) => `walk-evidence/pr-${pr}`;

export function readSession(walkDir: string): SessionEvidence {
  const { steps } = JSON.parse(
    readFileSync(join(walkDir, "steps.json"), "utf8"),
  ) as {
    steps: StepRecord[];
  };
  const files = ["steps.ts", "steps.json", ...steps.map(({ shot }) => shot)];
  for (const extra of ["walk.mp4", "walk.gif", "steps.srt"])
    if (existsSync(join(walkDir, extra))) files.push(extra);
  return {
    stamp: basename(join(walkDir, "..")),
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
  const rows = evidence.steps.map(
    ({ n, line, startMs, shot }) =>
      `| ${n} | ${clock(startMs)} | \`${line.replaceAll("|", "\\|")}\` | <a href="${url(shot)}"><img src="${url(shot)}" width="240"></a> |`,
  );
  return [
    "## Walk evidence",
    "",
    `Walk session ${evidence.stamp} on ${head.slice(0, 9)}: ${evidence.steps.length} steps in ${last ? clock(last.endMs) : "0:00"}.`,
    "",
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
    const commit = git(root, [
      "commit-tree",
      tree,
      ...(remoteTip ? ["-p", remoteTip] : []),
      "-m",
      `Walk evidence ${evidence.stamp} for pull request #${pr}`,
    ]);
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

export function postReport(root: string, pr: number, walkDir: string): string {
  const evidence = readSession(walkDir);
  const commit = pushEvidence({ root, walkDir, evidence, pr });
  const repo = git(root, ["remote", "get-url", "origin"])
    .replace(/^.*github\.com[:/]/, "")
    .replace(/\.git$/, "");
  const head = execFileSync(
    "gh",
    ["pr", "view", String(pr), "--json", "headRefOid", "--jq", ".headRefOid"],
    {
      cwd: root,
      encoding: "utf8",
    },
  ).trim();
  const url = (file: string) =>
    `https://raw.githubusercontent.com/${repo}/${commit}/${evidence.stamp}/${file}`;
  const body = reportBody(evidence, url, {
    head,
    videoBytes: evidence.video
      ? statSync(join(walkDir, evidence.video)).size
      : null,
  });
  const bodyFile = join(walkDir, "report.md");
  writeFileSync(bodyFile, body);
  const posted = execFileSync(
    "gh",
    ["pr", "comment", String(pr), "--body-file", bodyFile],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return posted.trim().split("\n")[0]!;
}
