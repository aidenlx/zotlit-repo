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

it("blocks Run while the previews of a Profile choice are pending", async () => {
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
  const onRun = vi.fn(async (): Promise<BatchRunResult> => ({
    created: 1,
    updated: 0,
    skipped: 0,
    failed: 0,
    cancelled: false,
  }));
  const modal = new BatchModal(stubService<App>("App", {}), {
    total: 1,
    text: {
      title: "Update notes",
      loadingLabel: "Loading",
      loadFailed: "Load failed",
      runFailed: "Run failed",
      progressLabel: "Progress",
      confirmIntro: () => "",
      confirmButton: "Run",
      runSummary: () => "summary",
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
  modal.contentEl
    .querySelector<HTMLButtonElement>("[data-profile-choice]")!
    .click();
  buttons.click("Run");
  expect(onRun).not.toHaveBeenCalled();
  pending.resolve();
  await pending.promise;
  modal.onClose();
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
        title: "Update notes",
        loadingLabel: "Loading",
        loadFailed: "Load failed",
        runFailed: "Run failed",
        progressLabel: "Progress",
        confirmIntro: () => "",
        confirmButton: "Run",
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
    await vi.waitFor(() => expect(buttons.has("Run")).toBe(true));
    buttons.click("Run");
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
  Array.from(
    container.querySelectorAll("li"),
    (li) =>
      li.querySelector<HTMLElement>("[data-row-status]")?.dataset["rowStatus"],
  );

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
    expect(statuses[0]).toBe("failed");
    expect(statuses[1]).toBe("pending");
    expect(statuses.at(-1)).toBe("done");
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
