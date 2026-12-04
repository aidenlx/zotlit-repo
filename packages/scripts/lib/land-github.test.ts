import { describe, expect, it } from "vitest";

import { arrayContaining } from "@zotlit/shared/__fixtures__/matchers";

import type { GhRun } from "./land-github.ts";
import { ghLandGitHub, githubRepository } from "./land-github.ts";

const REPO = "aidenlx/zotlit-repo";

function fakeGh(replies: Record<string, unknown>): GhRun {
  return async (args) => {
    const key =
      args[0] === "api" ? `api ${args[1]}` : args.slice(0, 2).join(" ");
    const reply = Object.entries(replies).find(([prefix]) =>
      key.startsWith(prefix),
    );
    if (!reply) throw new Error(`no fake reply for gh ${args.join(" ")}`);
    return JSON.stringify(reply[1]);
  };
}

const pull = (number: number, owner: string) => ({
  number,
  url: `https://github.com/${REPO}/pull/${number}`,
  headRepository: {
    id: "R_1",
    name: "zotlit-repo",
    nameWithOwner: `${owner}/zotlit-repo`,
  },
  headRepositoryOwner: { id: "U_1", login: owner },
  title: `feat: pull ${number}`,
  body: `## Summary\n\nPull ${number}.`,
  isDraft: true,
  isCrossRepository: owner !== "aidenlx",
});

describe("advanceMain", () => {
  it.each(["success", "failure"])(
    "reports the dispatched landing run's %s",
    async (conclusion) => {
      const calls: { args: string[]; input?: unknown }[] = [];
      const github = ghLandGitHub(REPO, async (args, input) => {
        calls.push({ args, input: input && JSON.parse(input) });
        return JSON.stringify(
          input ? { workflow_run_id: 12 } : { status: "completed", conclusion },
        );
      });
      const diagnostic = await github
        .advanceMain({ number: 2, head: "head", base: "base" }, () => {})
        .then(
          () => "",
          (error: Error) => error.message,
        );
      expect(calls).toMatchObject([
        {
          args: arrayContaining([
            `repos/${REPO}/actions/workflows/land.yml/dispatches`,
          ]),
          input: {
            ref: "main",
            inputs: { pull: "2", head: "head", base: "base" },
          },
        },
        { args: ["api", `repos/${REPO}/actions/runs/12`] },
      ]);
      expect(diagnostic).toBe(
        conclusion === "success"
          ? ""
          : `Land workflow failure: https://github.com/${REPO}/actions/runs/12`,
      );
    },
  );

  it("asks the landing workflow to skip the CI check only when the land skips it", async () => {
    const inputs: unknown[] = [];
    const github = ghLandGitHub(REPO, async (_args, input) => {
      if (input) {
        const body: unknown = JSON.parse(input);
        inputs.push(
          typeof body === "object" && body !== null && "inputs" in body
            ? body.inputs
            : undefined,
        );
      }
      return JSON.stringify(
        input
          ? { workflow_run_id: 12 }
          : { status: "completed", conclusion: "success" },
      );
    });

    await github.advanceMain(
      { number: 2, head: "head", base: "base", skipCi: true },
      () => {},
    );
    await github.advanceMain(
      { number: 2, head: "head", base: "base" },
      () => {},
    );

    expect(inputs).toEqual([
      { pull: "2", head: "head", base: "base", skip_ci: "true" },
      { pull: "2", head: "head", base: "base" },
    ]);
  });
});

describe("advanceMain before GitHub shows the landing run", () => {
  const notFound = new Error(
    "gh api repos/aidenlx/zotlit-repo/actions/runs/12 exited 1: gh: Not Found (HTTP 404)",
  );

  it("waits for the dispatched run to appear, then follows it", async () => {
    let reads = 0;
    const progress: string[] = [];
    const github = ghLandGitHub(
      REPO,
      async (_args, input) => {
        if (input) return JSON.stringify({ workflow_run_id: 12 });
        reads += 1;
        if (reads <= 2) throw notFound;
        return JSON.stringify({ status: "completed", conclusion: "success" });
      },
      async () => {},
    );

    await github.advanceMain(
      { number: 2, head: "head", base: "base" },
      (line) => progress.push(line),
    );

    expect(progress).toEqual([
      `Land workflow not visible yet: https://github.com/${REPO}/actions/runs/12`,
      `Land workflow not visible yet: https://github.com/${REPO}/actions/runs/12`,
      `Land workflow completed: https://github.com/${REPO}/actions/runs/12`,
    ]);
  });

  it("fails when the run never appears", async () => {
    const github = ghLandGitHub(
      REPO,
      async (_args, input) => {
        if (input) return JSON.stringify({ workflow_run_id: 12 });
        throw notFound;
      },
      async () => {},
    );

    await expect(
      github.advanceMain({ number: 2, head: "head", base: "base" }, () => {}),
    ).rejects.toBe(notFound);
  });
});

describe("findOpenPullRequest", () => {
  it("skips a fork's PR whose branch has the same name", async () => {
    const github = ghLandGitHub(
      REPO,
      fakeGh({ "pr list": [pull(7, "mallory"), pull(5, "aidenlx")] }),
    );

    expect(
      await github.findOpenPullRequest({ head: "feat/a", base: "main" }),
    ).toEqual({
      number: 5,
      url: `https://github.com/${REPO}/pull/5`,
      title: "feat: pull 5",
      body: "## Summary\n\nPull 5.",
      draft: true,
    });
  });

  it("finds no PR when only a fork has one from that branch", async () => {
    const github = ghLandGitHub(
      REPO,
      fakeGh({ "pr list": [pull(7, "mallory")] }),
    );

    expect(
      await github.findOpenPullRequest({ head: "feat/a", base: "main" }),
    ).toBeUndefined();
  });
});

describe("the draft state of a record PR", () => {
  it("opens a draft PR, marks it ready, and changes it back to a draft", async () => {
    const calls: string[][] = [];
    const github = ghLandGitHub(REPO, async (args) => {
      calls.push(args);
      return `https://github.com/${REPO}/pull/4`;
    });
    const pull = { head: "feat/a", base: "main", title: "feat: a", body: "" };

    await github.createPullRequest({ ...pull, draft: true });
    await github.createPullRequest({ ...pull, draft: false });
    await github.setDraft(4, false);
    await github.setDraft(4, true);

    expect(calls[0]).toContain("--draft");
    expect(calls[1]).not.toContain("--draft");
    expect(calls.slice(2)).toEqual([
      ["pr", "ready", "4", "--repo", REPO],
      ["pr", "ready", "4", "--repo", REPO, "--undo"],
    ]);
  });
});

const SHA = "a".repeat(40);

const RUNS = `api repos/${REPO}/actions/workflows/record-pr.yml/runs?head_sha=${SHA}`;

const workflow = (
  id: number,
  {
    repo = REPO,
    status = "completed",
    branch = "feat/a",
    conclusion = status === "completed" ? "success" : null,
  }: {
    repo?: string;
    status?: string;
    branch?: string;
    conclusion?: string | null;
  } = {},
) => ({
  id,
  status,
  conclusion,
  html_url: `https://github.com/${REPO}/actions/runs/${id}`,
  head_branch: branch,
  head_repository: { full_name: repo },
});

const job = (
  id: number,
  name: string,
  {
    conclusion,
    created,
    started,
    completed,
  }: {
    conclusion: string;
    created: string;
    started: string;
    completed: string;
  },
) => ({
  id,
  name,
  status: "completed",
  conclusion,
  html_url: `https://github.com/${REPO}/actions/runs/1/job/${id}`,
  created_at: `2026-11-22T10:${created}Z`,
  started_at: `2026-11-22T10:${started}Z`,
  completed_at: `2026-11-22T10:${completed}Z`,
});

const shard = (index: number, conclusion: string) =>
  job(index, `Record PR shard ${index}`, {
    conclusion,
    ...[
      { created: "00:00", started: "00:30", completed: "04:00" },
      { created: "00:01", started: "00:41", completed: "05:00" },
      { created: "00:20", started: "00:50", completed: "06:00" },
    ][index - 1]!,
  });

const gate = (conclusion: string) =>
  job(4, "Record PR tests", {
    conclusion,
    created: "06:01",
    started: "09:00",
    completed: "09:10",
  });

async function readCheck(replies: Record<string, unknown>) {
  return ghLandGitHub(REPO, fakeGh(replies)).readCheck({
    commit: SHA,
    name: "Record PR tests",
    branch: "feat/a",
  });
}

const readJobs = (...jobs: ReturnType<typeof job>[]) =>
  readCheck({
    [RUNS]: { workflow_runs: [workflow(10)] },
    [`api repos/${REPO}/actions/runs/10/jobs`]: { jobs },
  });

describe("readCheck", () => {
  it("reads only the newest run of the record PR's branch in this repository", async () => {
    expect(
      await readCheck({
        [RUNS]: {
          workflow_runs: [
            workflow(30, { repo: "mallory/zotlit-repo" }),
            workflow(20, { branch: "feat/b" }),
            workflow(9, { status: "queued" }),
            workflow(10, { status: "in_progress" }),
          ],
        },
      }),
    ).toMatchObject({ id: 10, status: "in_progress" });
  });

  it("shows no check when only a fork's PR ran one", async () => {
    expect(
      await readCheck({
        [RUNS]: {
          workflow_runs: [workflow(30, { repo: "mallory/zotlit-repo" })],
        },
      }),
    ).toBeUndefined();
  });

  it("waits for a rerun, whose earlier attempt failed", async () => {
    expect(
      await readCheck({
        [RUNS]: { workflow_runs: [workflow(10, { status: "queued" })] },
        [`api repos/${REPO}/actions/runs/10/jobs`]: { jobs: [gate("failure")] },
      }),
    ).toEqual({
      id: 10,
      status: "queued",
      conclusion: null,
      url: `https://github.com/${REPO}/actions/runs/10`,
    });
  });

  it("names the failed shard before a cancelled one, and the longest wait of a shard for a runner", async () => {
    expect(
      await readJobs(
        gate("failure"),
        shard(1, "cancelled"),
        shard(2, "success"),
        shard(3, "failure"),
      ),
    ).toEqual({
      id: 4,
      status: "completed",
      conclusion: "failure",
      url: `https://github.com/${REPO}/actions/runs/1/job/3`,
      failedJobId: 3,
      queuedAt: "2026-11-22T10:00:01Z",
      startedAt: "2026-11-22T10:00:41Z",
      completedAt: "2026-11-22T10:09:10Z",
    });
  });

  it("names the shard that ran past its time limit, which GitHub cancels", async () => {
    expect(
      await readJobs(
        shard(1, "success"),
        shard(2, "cancelled"),
        shard(3, "success"),
        gate("failure"),
      ),
    ).toMatchObject({
      conclusion: "failure",
      url: `https://github.com/${REPO}/actions/runs/1/job/2`,
    });
  });

  it("fails a completed run whose own conclusion is not success, though the gate job of an earlier attempt passed", async () => {
    expect(
      await readCheck({
        [RUNS]: { workflow_runs: [workflow(10, { conclusion: "cancelled" })] },
        [`api repos/${REPO}/actions/runs/10/jobs`]: {
          jobs: [shard(1, "success"), gate("success")],
        },
      }),
    ).toMatchObject({ status: "completed", conclusion: "cancelled" });
  });

  it("names the check's own log when every shard passed", async () => {
    expect(
      await readJobs(
        shard(1, "success"),
        shard(2, "success"),
        shard(3, "success"),
        gate("success"),
      ),
    ).toMatchObject({
      conclusion: "success",
      url: `https://github.com/${REPO}/actions/runs/1/job/4`,
    });
  });
});

describe("githubRepository", () => {
  it.each([
    ["git@github.com:aidenlx/zotlit-repo.git", "aidenlx/zotlit-repo"],
    ["https://github.com/aidenlx/zotlit-repo", "aidenlx/zotlit-repo"],
    ["/srv/git/zotlit.git", undefined],
  ])("reads %s", (url, expected) => {
    expect(githubRepository(url)).toBe(expected);
  });
});

describe("readJobLog", () => {
  it("reads the raw log of one job, with its colour codes", async () => {
    const calls: string[][] = [];
    const github = ghLandGitHub(REPO, async (args) => {
      calls.push(args);
      return "log text";
    });

    expect(await github.readJobLog(3)).toBe("log text");
    expect(calls).toEqual([
      ["api", "--allow-escape-sequences", `repos/${REPO}/actions/jobs/3/logs`],
    ]);
  });
});
