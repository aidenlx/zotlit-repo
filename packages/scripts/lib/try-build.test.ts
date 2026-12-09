import { describe, expect, it } from "vitest";

import type { BuildChoice, WorkflowRun } from "./try-build.ts";
import {
  parseTryTarget,
  pickNextBuild,
  pickPullRequestBuild,
  pullRequestNotice,
  tryPaths,
} from "./try-build.ts";

function run(
  id: number,
  createdAt: string,
  fields: Partial<WorkflowRun> = {},
): WorkflowRun {
  return {
    databaseId: id,
    headSha: "a".repeat(40),
    status: "completed",
    conclusion: "success",
    url: `https://github.com/o/r/actions/runs/${id}`,
    createdAt,
    ...fields,
  };
}

function picked(choice: BuildChoice): { run?: number; newer?: number } {
  if ("reason" in choice) throw new Error(choice.reason);
  return { run: choice.run.databaseId, newer: choice.newer?.databaseId };
}

function refusal(choice: BuildChoice): string {
  if (!("reason" in choice)) throw new Error("expected no build");
  return choice.reason;
}

describe("parseTryTarget", () => {
  it("reads a pull request number with or without #, and next", () => {
    expect(parseTryTarget("123")).toEqual({ kind: "pr", number: 123 });
    expect(parseTryTarget("#45")).toEqual({ kind: "pr", number: 45 });
    expect(parseTryTarget("next")).toEqual({ kind: "next" });
  });

  it("refuses anything else", () => {
    expect(() => parseTryTarget(undefined)).toThrow(/pull request number/);
    expect(() => parseTryTarget("main")).toThrow(/"main"/);
  });
});

describe("tryPaths", () => {
  it("gives each pull request its own vault folder name and Fixture", () => {
    const a = tryPaths("/w", { kind: "pr", number: 1 });
    const b = tryPaths("/w", { kind: "pr", number: 2 });
    expect(a.vault).toBe("/w/tests/try/pr-1/zotlit-pr-1");
    expect(b.vault).toBe("/w/tests/try/pr-2/zotlit-pr-2");
    expect(a.fixture).not.toBe(b.fixture);
    expect(tryPaths("/w", { kind: "next" }).vault).toBe(
      "/w/tests/try/next/zotlit-next",
    );
  });
});

describe("pickPullRequestBuild", () => {
  const head = "b".repeat(40);

  it("takes the newest successful build of the head commit", () => {
    const choice = pickPullRequestBuild(
      [
        run(1, "2026-12-09T01:00:00Z", { headSha: head }),
        run(2, "2026-12-09T02:00:00Z", { headSha: head }),
        run(3, "2026-12-09T03:00:00Z"),
      ],
      head,
    );
    expect(picked(choice)).toEqual({ run: 2, newer: undefined });
  });

  it("names a build that is still running", () => {
    const choice = pickPullRequestBuild(
      [
        run(1, "2026-12-09T01:00:00Z", {
          headSha: head,
          status: "in_progress",
          conclusion: "",
        }),
      ],
      head,
    );
    expect(refusal(choice)).toMatch(/still building/);
  });

  it("names a failed build and a missing build", () => {
    expect(
      refusal(
        pickPullRequestBuild(
          [
            run(1, "2026-12-09T01:00:00Z", {
              headSha: head,
              conclusion: "failure",
            }),
          ],
          head,
        ),
      ),
    ).toMatch(/ended with failure/);
    expect(
      refusal(pickPullRequestBuild([run(1, "2026-12-09T01:00:00Z")], head)),
    ).toMatch(/no Try Build/);
  });

  it("sends a merged pull request without a build to next", () => {
    const reason = refusal(pickPullRequestBuild([], head, "MERGED"));
    expect(reason).toMatch(/is merged/);
    expect(reason).toMatch(/mise run try next/);
    expect(reason).not.toMatch(/owner/);
  });

  it("sends a closed pull request without a build to GitHub to reopen it", () => {
    const reason = refusal(pickPullRequestBuild([], head, "CLOSED"));
    expect(reason).toMatch(/is closed/);
    expect(reason).toMatch(/Reopen/);
    expect(reason).not.toMatch(/owner/);
  });

  it("does not ask the owner to fix the failed build of a merged or closed pull request", () => {
    const failed = [
      run(1, "2026-12-09T01:00:00Z", { headSha: head, conclusion: "failure" }),
    ];
    expect(refusal(pickPullRequestBuild(failed, head, "MERGED"))).toMatch(
      /mise run try next/,
    );
    expect(refusal(pickPullRequestBuild(failed, head, "CLOSED"))).toMatch(
      /Reopen/,
    );
  });
});

describe("pullRequestNotice", () => {
  it("says nothing for an open pull request", () => {
    expect(pullRequestNotice("OPEN")).toBeUndefined();
    expect(pullRequestNotice("MERGED")).toMatch(/mise run try next/);
    expect(pullRequestNotice("CLOSED")).toMatch(/not merged/);
  });
});

describe("pickNextBuild", () => {
  it("takes the newest successful build and reports a newer one in progress", () => {
    const choice = pickNextBuild([
      run(1, "2026-12-09T01:00:00Z"),
      run(2, "2026-12-09T02:00:00Z"),
      run(3, "2026-12-09T03:00:00Z", { status: "in_progress", conclusion: "" }),
    ]);
    expect(picked(choice)).toEqual({ run: 2, newer: 3 });
  });

  it("skips a failed newer build without reporting it", () => {
    const choice = pickNextBuild([
      run(1, "2026-12-09T01:00:00Z"),
      run(2, "2026-12-09T02:00:00Z", { conclusion: "failure" }),
    ]);
    expect(picked(choice)).toEqual({ run: 1, newer: undefined });
  });

  it("refuses when next has no successful build", () => {
    expect(refusal(pickNextBuild([]))).toMatch(/no successful/);
  });
});
