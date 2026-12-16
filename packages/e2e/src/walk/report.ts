import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";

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
  video: string | null;
}

/** `gh pr-artifact` takes at most 50 attachments for each publish; the recording is one of them. */
export const IMAGES_PER_ARTIFACT = 49;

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
  return {
    stamp: basename(join(walkDir, "..")),
    source: source ?? null,
    steps,
    shots,
    video: existsSync(join(walkDir, "walk.mp4")) ? "walk.mp4" : null,
  };
}

function clock(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export interface ReportPart {
  name: string;
  body: string;
  attachments: string[];
}

function warning({ problem }: SourceVerdict): string[] {
  return problem === null
    ? []
    : [
        `> [!WARNING]\n> This evidence is not of the head of the pull request: ${problem}`,
        "",
      ];
}

function summary(evidence: SessionEvidence, { ran }: SourceVerdict): string {
  const last = evidence.steps.at(-1);
  return `Walk session ${evidence.stamp} on ${ran}: ${evidence.steps.length} ${evidence.steps.length === 1 ? "step" : "steps"} in ${last ? clock(last.endMs) : "0:00"}.`;
}

export function reportParts(
  evidence: SessionEvidence,
  verdict: SourceVerdict,
): ReportPart[] {
  const images = [
    ...evidence.steps.map(({ n, line, startMs, shot }) => ({
      file: shot,
      kind: "step" as const,
      row: `| ${n} | ${clock(startMs)} | \`${line.replaceAll("|", "\\|")}\` | ![Step ${n}](./${shot}) |`,
    })),
    ...evidence.shots.map((shot) => ({
      file: shot,
      kind: "shot" as const,
      row: `| ${basename(shot, ".png")} | ![${basename(shot, ".png")}](./${shot}) |`,
    })),
  ];
  const count = Math.max(1, Math.ceil(images.length / IMAGES_PER_ARTIFACT));
  const flags = Object.entries(evidence.source?.flags ?? {});
  return Array.from({ length: count }, (_, index) => {
    const own = images.slice(
      index * IMAGES_PER_ARTIFACT,
      (index + 1) * IMAGES_PER_ARTIFACT,
    );
    const rows = (kind: "step" | "shot") =>
      own.filter((image) => image.kind === kind).map(({ row }) => row);
    const steps = rows("step");
    const shots = rows("shot");
    const video = index === 0 ? evidence.video : null;
    return {
      name:
        index === 0
          ? `Walk ${evidence.stamp}`
          : `Walk ${evidence.stamp} part ${index + 1}`,
      attachments: [
        ...(video === null ? [] : [video]),
        ...own.map(({ file }) => file),
      ],
      body: [
        "## Walk evidence",
        "",
        summary(evidence, verdict),
        "",
        ...(count === 1 ? [] : [`Part ${index + 1} of ${count}.`, ""]),
        ...(flags.length === 0
          ? []
          : [
              `Run with ${flags.map(([name, value]) => `\`${name}=${value}\``).join(", ")}.`,
              "",
            ]),
        ...(verdict.problem === null
          ? ["This is the head of the pull request.", ""]
          : warning(verdict)),
        ...(video === null
          ? []
          : [`![Recording of the whole display](./${video})`, ""]),
        ...(steps.length === 0
          ? []
          : [
              "| # | at | step | screen after the step |",
              "| --- | --- | --- | --- |",
              ...steps,
              "",
            ]),
        ...(shots.length === 0
          ? []
          : ["| shot | screen |", "| --- | --- |", ...shots, ""]),
        ...(index === 0
          ? [
              "<details><summary>Step lines for the journey</summary>",
              "",
              "```ts",
              ...evidence.steps.map(({ line }) => line),
              "```",
              "",
              "</details>",
              "",
            ]
          : []),
      ].join("\n"),
    };
  });
}

export function commentBody(
  evidence: SessionEvidence,
  verdict: SourceVerdict,
  links: readonly { name: string; url: string }[],
): string {
  return [
    `${summary(evidence, verdict)} Recording and screenshots: ${links.map(({ name, url }) => `[${name}](${url})`).join(", ")}.`,
    "",
    ...warning(verdict),
  ].join("\n");
}

/** Reads the tab-separated line that `gh pr-artifact publish` prints: status, number, name, source, reason. */
export function readPublished(
  output: string,
): { number: number } | { problem: string } {
  const [status = "", number = "", , , reason = ""] = output
    .trimEnd()
    .split("\t");
  if (!["created", "updated"].includes(status) || !/^\d+$/.test(number))
    return { problem: reason || output.trim() || "it printed no result" };
  return reason === "" ? { number: Number(number) } : { problem: reason };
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

function publish(
  part: ReportPart,
  {
    walkDir,
    bodyFile,
    repo,
    pr,
    commit,
  }: {
    walkDir: string;
    bodyFile: string;
    repo: string;
    pr: number;
    commit: string;
  },
): { name: string; url: string } {
  const run = spawnSync(
    "gh",
    [
      "pr-artifact",
      "publish",
      String(pr),
      "--repo",
      repo,
      "--name",
      part.name,
      "--body-file",
      bodyFile,
      "--commit",
      commit,
      ...part.attachments.flatMap((file) => ["--attach", `./${file}`]),
    ],
    { cwd: walkDir, encoding: "utf8" },
  );
  const result = readPublished(run.stdout ?? "");
  if (run.status !== 0 || "problem" in result)
    throw new Error(
      `gh pr-artifact could not publish "${part.name}" (exit ${run.status}): ${"problem" in result ? result.problem : ""}\n${(run.stderr ?? "").trim()}\nNo comment is posted. Report again: an artifact that was published gets a new version.`,
    );
  return {
    name: part.name,
    url: `https://github.com/${repo}/pull/${pr}/artifacts/${result.number}`,
  };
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
  if (
    !dryRun &&
    spawnSync("gh", ["pr-artifact", "--help"], { stdio: "ignore" }).status !== 0
  )
    throw new Error(
      "gh has no pr-artifact command. Run gh extension install github/gh-pr-artifact, then report again.",
    );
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
  const parts = reportParts(evidence, verdict).map((part, index) => {
    const bodyFile = `report-${index + 1}.md`;
    writeFileSync(join(walkDir, bodyFile), part.body);
    return { part, bodyFile };
  });
  if (dryRun)
    return `Dry run: nothing uploaded or posted. The report would be ${parts.map(({ bodyFile }) => join(walkDir, bodyFile)).join(", ")}`;
  // An artifact of another commit has no association, or GitHub hides it from the list of the head.
  const commit = verdict.problem === null ? head : "";
  const links = parts.map(({ part, bodyFile }) =>
    publish(part, { walkDir, bodyFile, repo, pr, commit }),
  );
  const commentFile = join(walkDir, "comment.md");
  writeFileSync(commentFile, commentBody(evidence, verdict, links));
  const posted = execFileSync(
    "gh",
    ["pr", "comment", String(pr), "--body-file", commentFile],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return posted.trim().split("\n")[0]!;
}
