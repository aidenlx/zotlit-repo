// @vitest-environment happy-dom
import { Deferred } from "effect";
import type { App } from "obsidian";
import { ButtonComponent } from "obsidian";
import { expect, it, onTestFinished, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { section } from "./dom.ts";
import type { BatchProfileChoice } from "./index.ts";
import type { BatchRunControls, BatchRunResult } from "./index.ts";
import { BatchModal, FlatManifest, HierarchyManifest } from "./index.ts";

import { batchGroups } from "#desktop/batch/batch-scope.ts";

function fakeMainThread() {
  const queue: (() => void)[] = [];
  class TurnChannel {
    readonly port1 = {
      onmessage: null as (() => void) | null,
      close: () => {},
    };
    readonly port2 = {
      postMessage: () => queue.push(() => this.port1.onmessage?.()),
      close: () => {},
    };
  }
  vi.stubGlobal("MessageChannel", TurnChannel);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return {
    async runTurns(): Promise<void> {
      while (queue.length > 0) {
        const mine = yieldToMain();
        for (const deliver of queue.splice(0)) deliver();
        await mine;
      }
    },
  };
}

const classifying: Promise<unknown>[] = [];
function classify<R>(run: () => Promise<R>): () => Promise<R> {
  return () => {
    const result = run();
    classifying.push(result);
    return result;
  };
}

function observeButtons() {
  using stack = new DisposableStack();
  const labels = stack.use(
    vi.spyOn(ButtonComponent.prototype, "setButtonText"),
  );
  const clicks = stack.use(vi.spyOn(ButtonComponent.prototype, "onClick"));
  const cleanup = stack.move();
  const instance = (label: string) =>
    labels.mock.instances[
      labels.mock.calls.findLastIndex(([text]) => text === label)
    ];
  return {
    has: (label: string) => instance(label) !== undefined,
    click(label: string) {
      clicks.mock.calls[clicks.mock.instances.lastIndexOf(instance(label))]![0](
        {} as MouseEvent,
      );
    },
    [Symbol.dispose]: () => cleanup.dispose(),
  };
}

it.each(["headless", "asked"] as const)(
  "shows a %s Profile chip with row path and a read-only stamp",
  (source) => {
    const choice: BatchProfileChoice = {
      label: "Articles",
      source,
      choose: vi.fn(),
    };
    const chooseProfile = vi.fn();
    const manifest = new FlatManifest({
      tasks: [
        {
          id: 1,
          label: "New paper",
          kind: "create",
          path: "Articles/New.md",
          profile: "Articles",
        },
        { id: 2, label: "Existing paper", kind: "update", profile: "Books" },
      ],
      groups: [
        {
          kind: "create",
          header: m.batch_update_group_create,
          profileChoice: choice,
        },
        { kind: "update", header: m.batch_update_group_update },
      ],
      notFound: [],
      notFoundHeader: m.batch_update_group_not_found,
      abortedHeader: m.batch_update_group_aborted,
    });
    const container = document.createElement("div");
    manifest.renderList(container, { chooseProfile });
    const chip = container.querySelector<HTMLButtonElement>(
      "[data-profile-choice]",
    )!;
    expect(manifest.options.tasks[0]).toMatchObject({
      path: "Articles/New.md",
      profile: "Articles",
    });
    expect(manifest.options.groups[0]?.profileChoice).toBe(choice);
    chip.click();
    expect(chooseProfile).toHaveBeenCalledExactlyOnceWith(choice);
  },
);

it("tells the unmatched fallback, the affected recovery, and the all-new override apart", () => {
  const unmatched: BatchProfileChoice = {
    scope: "unresolved",
    count: 2,
    label: "Default",
    source: "bound",
    choose: vi.fn(),
  };
  const affected: BatchProfileChoice = {
    scope: "affected",
    count: 1,
    source: "bound",
    choose: vi.fn(),
  };
  const override: BatchProfileChoice = {
    scope: "all-new",
    count: 4,
    source: "bound",
    choose: vi.fn(),
  };
  const chooseProfile = vi.fn();
  const manifest = new FlatManifest({
    tasks: [
      {
        id: 1,
        label: "Matched book",
        kind: "create",
        path: "Books/Matched book.md",
        profile: "Books",
        reason: m.profile_match_selected({ profile: "Books" }),
      },
      {
        id: 2,
        label: "Unavailable profile paper",
        kind: "create",
        reason: m.modal_profile_problem_unavailable_profile({
          selector: "Theses",
        }),
      },
    ],
    groups: [
      {
        kind: "create",
        header: m.batch_update_group_create,
      },
    ],
    profileChoices: [unmatched, affected, override],
    notFound: [],
    notFoundHeader: m.batch_update_group_not_found,
    abortedHeader: m.batch_update_group_aborted,
  });
  const container = document.createElement("div");
  manifest.renderList(container, { chooseProfile });
  const controls = [
    ...container.querySelectorAll<HTMLButtonElement>("[data-profile-choice]"),
  ];
  expect(
    controls.map((button) =>
      button
        .closest("[data-profile-choice-scope]")
        ?.getAttribute("data-profile-choice-scope"),
    ),
  ).toEqual(["unresolved", "affected", "all-new"]);
  for (const button of controls) {
    const descriptionId = button.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    expect(container.querySelector(`[id="${descriptionId}"]`)).not.toBeNull();
  }
  controls[0]!.click();
  expect(chooseProfile).toHaveBeenLastCalledWith(unmatched);
  expect(container.querySelectorAll("[data-profile-stamp]")).toHaveLength(1);
  controls[1]!.click();
  expect(chooseProfile).toHaveBeenLastCalledWith(affected);
  controls[2]!.click();
  expect(chooseProfile).toHaveBeenLastCalledWith(override);

  Object.assign(override, { label: "Articles", source: "asked" });
  container.replaceChildren();
  manifest.renderList(container, { chooseProfile });
  const updated = container.querySelector<HTMLButtonElement>(
    '[data-profile-choice-scope="all-new"] [data-profile-choice]',
  )!;
  updated.click();
  expect(chooseProfile).toHaveBeenLastCalledWith({
    ...override,
    label: "Articles",
    source: "asked",
  });
});

it("renders one shared fallback and all-new override above Library groups", () => {
  const choice: BatchProfileChoice = {
    scope: "unresolved",
    count: 2,
    source: "bound",
    choose: vi.fn(),
  };
  const override: BatchProfileChoice = {
    scope: "all-new",
    count: 2,
    source: "bound",
    choose: vi.fn(),
  };
  const chooseProfile = vi.fn();
  const manifest = new FlatManifest({
    tasks: [
      { id: 1, label: "Unmatched paper", kind: "1:create" },
      { id: 2, label: "Overlapping paper", kind: "12:create" },
    ],
    groups: batchGroups(
      [
        { libraryID: 1, label: "My Library" },
        { libraryID: 12, label: "Reading group" },
      ],
      [
        {
          kind: "create",
          header: m.batch_update_group_create,
        },
      ],
    ),
    profileChoices: [choice, override],
    notFound: [],
    notFoundHeader: m.batch_update_group_not_found,
    abortedHeader: m.batch_update_group_aborted,
  });
  const container = document.createElement("div");
  manifest.renderList(container, { chooseProfile });
  const fallbacks = container.querySelectorAll<HTMLButtonElement>(
    '[data-profile-choice-scope="unresolved"] [data-profile-choice]',
  );
  expect(fallbacks).toHaveLength(1);
  expect(fallbacks[0]!.closest("details")).toBeNull();
  const overrides = container.querySelectorAll<HTMLButtonElement>(
    '[data-profile-choice-scope="all-new"] [data-profile-choice]',
  );
  expect(overrides).toHaveLength(1);
  expect(overrides[0]!.closest("details")).toBeNull();
  fallbacks[0]!.click();
  expect(chooseProfile).toHaveBeenCalledExactlyOnceWith(choice);
  overrides[0]!.click();
  expect(chooseProfile).toHaveBeenLastCalledWith(override);
});

it("names completed Profile groups with their own counts and retains kept rows", () => {
  const groupHeader = vi.fn((_args: { count: number }) => "updated");
  const keptHeader = vi.fn((_args: { count: number }) => "kept");
  const manifest = new FlatManifest({
    tasks: [
      { id: 1, kind: "update", label: "Book one", profile: "Books" },
      { id: 2, kind: "update", label: "Book failed", profile: "Books" },
      { id: 3, kind: "update", label: "Article", profile: "Articles" },
    ],
    groups: [{ kind: "update", header: groupHeader }],
    kept: [{ label: "Kept paper", profile: "Books", reason: "Existing stamp" }],
    keptHeader,
    notFound: [],
    notFoundHeader: m.batch_update_group_not_found,
    abortedHeader: m.batch_update_group_aborted,
  });
  const container = document.createElement("div");
  manifest.renderSummary(
    container,
    new Map([
      [1, "done"],
      [2, "failed"],
      [3, "done"],
    ]),
  );
  expect(groupHeader.mock.calls).toEqual([
    [{ count: 2 }],
    [{ count: 1 }],
    [{ count: 1 }],
  ]);
  expect(keptHeader).toHaveBeenCalledWith({ count: 1 });
  expect(container.querySelector("[data-profile-choice]")).toBeNull();
});

it("refreshes the chip and every path after choosing, and blocks Run while previews are pending", async () => {
  using buttons = observeButtons();
  const pending = Promise.withResolvers<void>();
  const task = {
    id: 1,
    label: "Paper",
    kind: "create",
    path: "Articles/Paper.md",
    profile: "Articles",
  };
  const choice: BatchProfileChoice = {
    label: "Articles",
    source: "bound",
    choose: async () => {
      await pending.promise;
      Object.assign(task, { path: "Books/Paper.md", profile: "Books" });
      Object.assign(choice, { label: "Books", source: "asked" });
    },
  };
  const used = Promise.withResolvers<typeof task>();
  const onRun = vi.fn(async (): Promise<BatchRunResult> => {
    used.resolve({ ...task });
    return {
      created: 1,
      updated: 0,
      skipped: 0,
      failed: 0,
      cancelled: false,
    };
  });
  const modal = new BatchModal(stubService<App>("App", {}), {
    total: 1,
    text: {
      title: "title",
      loadingLabel: "loadingLabel",
      loadFailed: "loadFailed",
      runFailed: "runFailed",
      progressLabel: "progressLabel",
      confirmIntro: () => "",
      confirmButton: "run",
      runSummary: m.batch_update_summary,
    },
    onClassify: classify(
      async () =>
        new FlatManifest({
          tasks: [task],
          groups: [
            {
              kind: "create",
              header: m.batch_update_group_create,
              profileChoice: choice,
            },
          ],
          notFound: [],
          notFoundHeader: m.batch_update_group_not_found,
          abortedHeader: m.batch_update_group_aborted,
        }),
    ),
    onRun,
  });
  modal.contentEl = document.createElement("div");
  modal.onOpen();
  await classifying.at(-1);
  await vi.waitFor(() =>
    expect(
      modal.contentEl.querySelector("[data-profile-choice]"),
    ).not.toBeNull(),
  );
  const initial = modal.contentEl.querySelector<HTMLButtonElement>(
    "[data-profile-choice]",
  )!;
  initial.click();
  buttons.click("run");
  expect(onRun).not.toHaveBeenCalled();
  pending.resolve();
  await pending.promise;
  await vi.waitFor(() => {
    expect(modal.contentEl.querySelector("[data-profile-choice]")).not.toBe(
      initial,
    );
  });
  buttons.click("run");
  await expect(used.promise).resolves.toMatchObject({
    path: "Books/Paper.md",
    profile: "Books",
  });
  modal.onClose();
});

it("offers note recovery in both the live failure panel and the completed summary", async () => {
  using buttons = observeButtons();
  const trigger = vi.fn();
  const finished = Promise.withResolvers<BatchRunResult>();
  const modal = new BatchModal(
    stubService<App>("App", {
      workspace: stubService<App["workspace"]>("Workspace", { trigger }),
    }),
    {
      total: 1,
      text: {
        title: "title",
        loadingLabel: "loadingLabel",
        loadFailed: "loadFailed",
        runFailed: "runFailed",
        progressLabel: "progressLabel",
        confirmIntro: ({ actionable }) => `count ${actionable}`,
        confirmButton: "run",
        runSummary: m.batch_update_summary,
      },
      onClassify: classify(async () => ({
        counts: { actionable: 1, notFound: 0 },
        renderList: () => {},
        setRowStatus: () => {},
        renderSummary: () => {},
      })),
      onRun: async (controls) => {
        controls.onItemSettled({
          id: 1,
          status: "failed",
          failure: {
            label: "Paper",
            message: m.notice_literature_note_profile_unknown({
              stamp: "Missing",
            }),
            recovery: { action: "switch-profile", path: "Reading/Paper.md" },
          },
        });
        return finished.promise;
      },
    },
  );
  modal.contentEl = document.createElement("div");
  modal.onOpen();
  await classifying.at(-1);
  await vi.waitFor(() => expect(buttons.has("run")).toBe(true));
  buttons.click("run");
  const liveButton = modal.contentEl.querySelector<HTMLButtonElement>(
    "[data-profile-recovery]",
  )!;
  liveButton.click();
  expect(trigger).toHaveBeenLastCalledWith("zotlit:switch-profile", {
    path: "Reading/Paper.md",
  });
  finished.resolve({
    created: 0,
    updated: 0,
    skipped: 0,
    failed: 1,
    cancelled: false,
  });
  await finished.promise;
  await vi.waitFor(() =>
    expect(modal.contentEl.querySelector("[data-profile-recovery]")).not.toBe(
      liveButton,
    ),
  );
  const summaryButton = modal.contentEl.querySelector<HTMLButtonElement>(
    "[data-profile-recovery]",
  )!;
  expect(summaryButton).not.toBe(liveButton);
  summaryButton.click();
  expect(trigger).toHaveBeenCalledTimes(2);
});

it.each(["cancel", "dismiss"] as const)(
  "requests the run's stop on %s and still shows its summary",
  async (how) => {
    using buttons = observeButtons();
    const finished = Promise.withResolvers<BatchRunResult>();
    let controls: BatchRunControls | undefined;
    const runSummary = vi.fn(() => "summary");
    const modal = new BatchModal(stubService<App>("App", {}), {
      total: 1,
      text: {
        title: "title",
        loadingLabel: "loadingLabel",
        loadFailed: "loadFailed",
        runFailed: "runFailed",
        progressLabel: "progressLabel",
        confirmIntro: ({ actionable }) => `count ${actionable}`,
        confirmButton: "run",
        runSummary,
      },
      onClassify: classify(async () => ({
        counts: { actionable: 2, notFound: 0 },
        renderList: () => {},
        setRowStatus: () => {},
        renderSummary: () => {},
      })),
      onRun: async (given) => {
        controls = given;
        return finished.promise;
      },
    });
    modal.contentEl = document.createElement("div");
    modal.onOpen();
    await classifying.at(-1);
    await vi.waitFor(() => expect(buttons.has("run")).toBe(true));
    buttons.click("run");
    expect(Deferred.isDoneUnsafe(controls!.stop)).toBe(false);

    if (how === "cancel") buttons.click(m.modal_cancel());
    else modal.onClose();
    expect(Deferred.isDoneUnsafe(controls!.stop)).toBe(true);

    const result = {
      created: 1,
      updated: 0,
      skipped: 0,
      failed: 0,
      cancelled: true,
    };
    finished.resolve(result);
    await finished.promise;
    await vi.waitFor(() =>
      expect(runSummary).toHaveBeenCalledWith(result, {
        cancelled: true,
        aborted: how === "dismiss",
      }),
    );
  },
);

const papers = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    label: `Paper ${index + 1}`,
    kind: "update",
  }));

const rowStatuses = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("li"), (li) => [
    li.querySelector<HTMLElement>("[data-row-status]")?.dataset["rowStatus"],
  ]);

it.each([
  [
    "flat",
    (tasks: ReturnType<typeof papers>) =>
      new FlatManifest({
        tasks,
        groups: [{ kind: "update", header: m.batch_update_group_update }],
        notFound: [],
        notFoundHeader: m.batch_update_group_not_found,
        abortedHeader: m.batch_update_group_aborted,
      }),
  ],
  [
    "hierarchy",
    (tasks: ReturnType<typeof papers>) =>
      new HierarchyManifest({
        parents: [{ label: "Parent paper", children: tasks }],
        doneHeader: m.batch_update_group_update,
        abortedHeader: m.batch_update_group_aborted,
      }),
  ],
])(
  "mounts a collapsed %s group's rows when it opens, with the statuses recorded before",
  async (_, manifestOf) => {
    const main = fakeMainThread();
    const count = 1000;
    const manifest = manifestOf(papers(count));
    const container = document.body.createDiv();
    manifest.renderList(container);
    const group = container.querySelector("details")!;
    expect(group.open).toBe(false);
    expect(rowStatuses(container)).toEqual([]);

    manifest.setRowStatus(count, "done");
    group.open = true;
    await main.runTurns();
    expect(container.querySelectorAll("li")).toHaveLength(count);
    manifest.setRowStatus(1, "failed");
    const statuses = rowStatuses(container);
    expect(statuses[0]).toEqual(["failed"]);
    expect(statuses[1]).toEqual(["pending"]);
    expect(statuses.at(-1)).toEqual(["done"]);
    container.remove();
  },
);

it("mounts every row of a large group that starts open, across tasks", async () => {
  const main = fakeMainThread();
  const container = document.body.createDiv();
  section(container, "Failed", {
    items: papers(1000),
    renderRow: (ul, paper) => ul.createEl("li", { text: paper.label }),
    open: true,
  });
  const mounted = container.querySelectorAll("li").length;
  expect(mounted).toBeGreaterThan(0);
  expect(mounted).toBeLessThan(1000);
  await main.runTurns();
  expect(container.querySelectorAll("li")).toHaveLength(1000);
  container.remove();
});

it("stops mounting a group's rows once a phase change discards it", async () => {
  const main = fakeMainThread();
  const container = document.body.createDiv();
  const renderRow = vi.fn((ul: HTMLElement, paper: { label: string }) =>
    ul.createEl("li", { text: paper.label }),
  );
  section(container, "Failed", { items: papers(1000), renderRow, open: true });
  const mounted = renderRow.mock.calls.length;
  container.remove();
  await main.runTurns();
  expect(renderRow).toHaveBeenCalledTimes(mounted);
});
