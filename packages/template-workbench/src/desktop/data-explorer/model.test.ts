import type {
  ExplorerHost,
  ExplorerReads,
} from "#__fixtures__/data-explorer.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TemplateDataLoadResult } from "@zotlit/notes/desktop/template/data.ts";

import {
  EMPTY_EXPLORER_SESSION,
  explorerWorkspaceStateChanged,
  restoreEphemeralExplorer,
  savedExplorerState,
  selectedAnnotation,
  setCollapsedSections,
  setFilter,
  setNavigation,
  toggleNode,
} from "./model.ts";

import { makeExplorerHost } from "#__fixtures__/data-explorer.ts";
import { SAMPLE_ANNOTATIONS } from "#core/render/index.ts";
import {
  getSampleItem,
  SAMPLE_ITEM_CHOICES,
} from "#core/workbench-ui/selection-data.ts";
import { annotationSamples } from "#obsidian/workbench-ui/index.tsx";

const read = vi.fn<NonNullable<ExplorerReads["read"]>>();
const readCitation = vi.fn<NonNullable<ExplorerReads["readCitation"]>>();
const paper = { id: "sample:conference-paper", title: null };
const real = { id: "MAIN2345", title: "Real paper" };

let host: ExplorerHost;

beforeEach(async () => {
  vi.resetAllMocks();
  host = await makeExplorerHost({ read, readCitation });
});

afterEach(() => host.close());

describe("Explorer sample data", () => {
  it.each(
    SAMPLE_ITEM_CHOICES.filter((item) => item.id === "sample:conference-paper"),
  )(
    "restores $id note and filename roots without database access",
    async (item) => {
      using session = host.openSession();
      for (const root of ["note", "filename"] as const) {
        session.setTarget(item, root);
        await session.ready();
        expect(session.state()).toMatchObject({
          item,
          root,
          status: "ready",
          data: { title: item.title },
        });
      }
      expect(read).not.toHaveBeenCalled();
    },
  );

  it.each(
    SAMPLE_ANNOTATIONS.filter(
      (sample) =>
        sample.id === "example:highlight" || sample.id === "example:ink",
    ),
  )("restores $id with its own parent and no note Item", async (sample) => {
    using session = host.openSession();
    session.setTarget(null, "annotation", sample.id);
    await session.ready();
    expect(session.state()).toMatchObject({
      item: null,
      status: "ready",
      annotationId: sample.id,
      annotations: [],
      data: {
        type: sample.root.type,
        parentItem: { title: "Designing reproducible research interfaces" },
      },
    });
    const data = session.state().data!;
    const parent = data.parentItem as {
      noteLink: () => string | null;
      toString: () => string;
    };
    expect(String(parent)).toBe("Designing reproducible research interfaces");
    expect(parent.noteLink()).toBeNull();
    expect(data.dateAdded).toBeInstanceOf(Temporal.Instant);
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps the annotation's parent while separately loading real Item choices", async () => {
    const pending = Promise.withResolvers<TemplateDataLoadResult>();
    read.mockReturnValue(pending.promise);
    using session = host.openSession();
    session.setTarget(real, "annotation", "example:highlight");
    expect(session.state().status).toBe("ready");
    pending.resolve({
      kind: "data",
      data: {
        title: "Real paper",
        annotations: [{ key: "ANNA2345", text: "_Real_ evidence" }],
      },
      annotationTexts: {
        ANNA2345: { text: "Real evidence", comment: null },
      },
    });
    await session.ready();
    expect(session.state().data?.parentItem).toMatchObject({
      title: "Designing reproducible research interfaces",
    });
    expect(session.state().annotations).toEqual([
      {
        id: "ANNA2345",
        root: { key: "ANNA2345", text: "_Real_ evidence" },
        plain: { text: "Real evidence", comment: null },
      },
    ]);
    expect(read).toHaveBeenCalledExactlyOnceWith("MAIN2345", "note");
    expect(selectedAnnotation(session.state())?.id).toBe("example:highlight");
    session.setTarget(real, "annotation", "ANNA2345");
    expect(selectedAnnotation(session.state())?.plain.text).toBe(
      "Real evidence",
    );
  });

  it("keeps the built-in ready when the selected real Item is unavailable", async () => {
    read.mockRejectedValue(new Error("Database offline"));
    using session = host.openSession();
    session.setTarget(real, "annotation", "example:underline");
    await session.ready();
    expect(session.state()).toMatchObject({
      status: "ready",
      error: null,
      data: { text: "Report the assumptions behind each result." },
    });
  });

  it("restores a sample Item's annotation from canonical and saved bare-key selections", async () => {
    const snapshot = getSampleItem(paper.id)!;
    const id = '["sample:conference-paper","CNPAN26A"]';
    expect(annotationSamples(snapshot, null).current[0]?.id).toBe(id);
    using session = host.openSession();
    for (const annotationId of [id, "CNPAN26A"]) {
      session.setTarget(paper, "annotation", annotationId);
      await session.ready();
      expect(session.state()).toMatchObject({
        item: paper,
        annotationId,
        status: "ready",
        data: {
          text: "A reproducible interface makes its inputs and outputs inspectable.",
        },
      });
      expect(session.state().annotations?.[0]?.id).toBe(id);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps empty, missing sample, and missing annotation selections distinct", async () => {
    using session = host.openSession();
    session.setTarget(null, "note");
    await session.ready();
    expect(session.state()).toMatchObject({
      status: "no-item",
      data: null,
    });
    session.setTarget({ id: "sample:removed", title: null }, "note");
    await session.ready();
    expect(session.state()).toMatchObject({
      status: "error",
      data: null,
    });
    session.setTarget(paper, "annotation");
    await session.ready();
    expect(session.state()).toMatchObject({
      status: "empty",
      data: null,
    });
    session.setTarget(paper, "annotation", "MISS2345");
    await session.ready();
    expect(session.state()).toMatchObject({
      status: "error",
      data: null,
    });
    expect(read).not.toHaveBeenCalled();
  });

  it.each(["resolve", "reject"] as const)(
    "discards an older real load that later %ss",
    async (outcome) => {
      const pending = Promise.withResolvers<TemplateDataLoadResult>();
      read.mockReturnValue(pending.promise);
      using session = host.openSession();
      session.setTarget(real, "annotation", "ANNA2345");
      await host.whenRead(1);
      session.setTarget(paper, "annotation", "example:note");
      await session.ready();
      if (outcome === "resolve")
        pending.resolve({
          kind: "data",
          data: { title: "Old paper", annotations: [{ key: "OLD23456" }] },
        });
      else pending.reject(new Error("Old read failed"));
      await session.ready();
      expect(session.state()).toMatchObject({
        item: paper,
        annotationId: "example:note",
        status: "ready",
        error: null,
        data: { type: "note" },
      });
      expect(session.state().annotations?.map(({ id }) => id)).toEqual([
        '["sample:conference-paper","CNPAN26A"]',
        '["sample:conference-paper","CNPVL26A"]',
      ]);
    },
  );
});

describe("the citation root", () => {
  it("lists the built-in example set while no Item is chosen", async () => {
    using session = host.openSession();
    session.setTarget(null, "citation");
    await session.ready();

    const state = session.state();
    expect(state.status).toBe("ready");
    expect(Object.keys(state.data!)).toEqual(["variant", "items", "citations"]);
    expect(state.data!["variant"]).toBe("main");
    expect(read).not.toHaveBeenCalled();
  });

  it("reads a chosen Item's own one-item set from the database", async () => {
    readCitation.mockResolvedValue({
      kind: "data",
      data: { variant: "main", items: [], citations: [] },
    });
    using session = host.openSession();
    session.setTarget(real, "citation");
    await session.ready();

    expect(readCitation).toHaveBeenCalledWith({ key: real.id }, "main");
    expect(session.state().status).toBe("ready");
  });
});

describe("when the Explorer reads its data again", () => {
  it("keeps its data through navigation, filter, toggle, and section changes", async () => {
    read.mockResolvedValue({
      kind: "data",
      data: { title: "Real paper", tags: ["methods"] },
    });
    using session = host.openSession();
    session.setTarget(real, "note");
    await session.ready();
    expect(read).toHaveBeenCalledExactlyOnceWith(real.id, "note");
    session.apply(toggleNode("tags"));
    session.apply(setFilter("methods"));
    session.apply(setNavigation(session.state().navigation));
    session.apply(setCollapsedSections(new Set(["record"])));
    await session.ready();
    expect(read).toHaveBeenCalledOnce();
    expect(session.state()).toMatchObject({
      status: "ready",
      data: { title: "Real paper" },
    });
    expect(session.state().navigation.filterQuery).toBe("methods");
  });

  it("reads the current target again when Zotero changes", async () => {
    read.mockResolvedValueOnce({ kind: "data", data: { title: "Before" } });
    read.mockResolvedValueOnce({ kind: "data", data: { title: "After" } });
    using session = host.openSession();
    session.setTarget(real, "note");
    await session.ready();
    expect(session.state().data?.title).toBe("Before");
    host.changeZotero();
    await host.whenRead(2);
    await session.ready();
    expect(read).toHaveBeenLastCalledWith(real.id, "note");
    expect(session.state()).toMatchObject({
      item: real,
      status: "ready",
      data: { title: "After" },
    });
  });
});

it("signals each counted read only once it has happened", async () => {
  const pending = Promise.withResolvers<TemplateDataLoadResult>();
  read.mockReturnValue(pending.promise);
  using session = host.openSession();
  let second = false;
  void host.whenRead(2).then(() => {
    second = true;
  });
  session.setTarget(real, "note");
  await host.whenRead(1);
  expect(read).toHaveBeenCalledOnce();
  expect(second).toBe(false);
  session.refresh();
  await host.whenRead(2);
  expect(read).toHaveBeenCalledTimes(2);
  expect(second).toBe(true);
  await host.whenCancelled(1);
  expect(host.cancelled).toEqual([real.id]);
  pending.resolve({ kind: "data", data: { title: "Real paper" } });
  await session.until(({ status }) => status === "ready");
  await session.ready();
  expect(session.state().data?.title).toBe("Real paper");
});

it("updates permitted snippet actions in open Explorers and stops watching after the last leaf closes", async () => {
  const first = host.openSession();
  const second = host.openSession();
  first.apply(setFilter("title"));
  expect(first.state().engines).toEqual(["liquid"]);
  await host.whenPermissionSubscribers((count) => count === 1);
  host.setJavascriptEnabled(true);
  await first.until(({ engines }) => engines.length === 2);
  expect(first.state().engines).toEqual(["liquid", "eta"]);
  expect(second.state().engines).toEqual(["liquid", "eta"]);
  expect(first.state().navigation.filterQuery).toBe("title");
  expect(second.state().navigation.filterQuery).toBe("");
  first[Symbol.dispose]();
  host.setJavascriptEnabled(false);
  await second.until(({ engines }) => engines.length === 1);
  expect(second.state().engines).toEqual(["liquid"]);
  second[Symbol.dispose]();
  await host.whenPermissionSubscribers((count) => count === 0);
});

it("refreshes open Explorer data after a Zotero change and stops watching after disposal", async () => {
  read.mockResolvedValue({ kind: "data", data: { title: "Native paper" } });
  const session = host.openSession();
  session.setTarget({ id: "PAPER001", title: "Paper" }, "note");
  await host.whenRead(1);
  await host.whenZoteroSubscribers((count) => count === 1);
  host.changeZotero();
  await host.whenRead(2);
  expect(read).toHaveBeenLastCalledWith("PAPER001", "note");
  session[Symbol.dispose]();
  await host.whenZoteroSubscribers((count) => count === 0);
});

it("restores matching ephemeral navigation and presentation without making it workspace state", () => {
  const session = {
    ...EMPTY_EXPLORER_SESSION,
    item: { id: "PAPER001", title: "Paper" },
    collapsedSections: new Set(["record"]),
  };
  const restored = restoreEphemeralExplorer(session, {
    zotlitDataExplorer: {
      context: JSON.stringify(["PAPER001", "note", null]),
      navigation: {
        anchorKey: null,
        filterQuery: "answer",
        expanded: ["details"],
        noteRootExpanded: ["authors"],
        preFilterExpanded: ["details"],
        filterCollapsed: [],
      },
      presentation: { top: 34, left: 2, field: "details.answer" },
    },
  });

  expect(restored.navigation.filterQuery).toBe("answer");
  expect(restored.navigation.expanded).toEqual(new Set(["details"]));
  expect(restored.presentation).toEqual({
    top: 34,
    left: 2,
    field: "details.answer",
  });
  expect(restored.restore).toEqual({
    top: 34,
    left: 2,
    field: "details.answer",
    focus: false,
  });
  expect(savedExplorerState(restored)).toEqual({
    itemIndexedKey: "PAPER001",
    anchorAnnotationKey: null,
    root: "note",
    collapsedSections: ["record"],
  });
  expect(explorerWorkspaceStateChanged(session, restored)).toBe(false);
  expect(
    restoreEphemeralExplorer(session, {
      zotlitDataExplorer: {
        context: JSON.stringify(["OTHER", "note", null]),
        navigation: {},
      },
    }),
  ).toBe(session);
});

describe("independent Explorer sessions", () => {
  const item = { id: "PAPER234", title: "Paper" };
  it("keeps filter, collapse, and closed sections local to each Explorer", async () => {
    read.mockResolvedValue({
      kind: "data",
      data: { title: "Paper", tags: ["methods"] },
    });
    using first = host.openSession();
    using second = host.openSession();
    first.setTarget(item, "note");
    second.setTarget(item, "note");
    await Promise.all([first.ready(), second.ready()]);
    first.apply(toggleNode("tags"));
    first.apply(setFilter("methods"));
    first.apply(toggleNode("tags"));
    first.apply(setCollapsedSections(new Set(["record"])));
    expect(first.state().navigation.filterCollapsed.has("tags")).toBe(true);
    expect(first.state().navigation.filterQuery).toBe("methods");
    expect(second.state().navigation.filterQuery).toBe("");
    expect(first.state().collapsedSections.has("record")).toBe(true);
    expect(second.state().collapsedSections.size).toBe(0);
    first.apply(setFilter(""));
    expect(first.state().navigation.expanded.has("tags")).toBe(true);
  });
  it("restores note expansion after annotation exploration and resets for a new Item", async () => {
    read.mockResolvedValue({
      kind: "data",
      data: { text: "Evidence" },
    });
    using session = host.openSession();
    session.setTarget(item, "note");
    await session.ready();
    session.apply(toggleNode("annotations"));
    session.setTarget(item, "annotation", "ANNT2345");
    await session.ready();
    expect(session.state().navigation.expanded.size).toBe(0);
    expect(session.state().root).toBe("annotation");
    session.setTarget(item, "note");
    await session.ready();
    expect(session.state().navigation.expanded.has("annotations")).toBe(true);
    session.setTarget({ id: "PAPER235", title: "Other" }, "note");
    await session.ready();
    expect(session.state().navigation.expanded.size).toBe(0);
  });
  it("rejects late results after a new Item and after disposal", async () => {
    let resolveOld!: (result: TemplateDataLoadResult) => void;
    read.mockImplementation(async (key) =>
      key === "PAPER234"
        ? new Promise((resolve) => {
            resolveOld = resolve;
          })
        : { kind: "data", data: { title: "Current" } },
    );
    const session = host.openSession();
    session.setTarget(item, "note");
    await host.whenRead(1);
    session.setTarget({ id: "PAPER235", title: "Other" }, "note");
    await session.ready();
    resolveOld({ kind: "data", data: { title: "Obsolete" } });
    await session.ready();
    expect(session.state().data?.title).toBe("Current");
    session.setTarget(item, "note");
    await host.whenRead(3);
    expect(read).toHaveBeenCalledTimes(3);
    expect(host.cancelled).toEqual(["PAPER234"]);
    session[Symbol.dispose]();
    await host.whenCancelled(2);
    expect(host.cancelled).toEqual(["PAPER234", "PAPER234"]);
  });
  it("distinguishes no Item, load failure, valid empty data, and a retry", async () => {
    using session = host.openSession();
    expect(session.state().status).toBe("no-item");
    read.mockRejectedValueOnce(new Error("Disconnected"));
    session.setTarget(item, "note");
    expect(session.state().status).toBe("loading");
    await session.ready();
    expect(session.state().status).toBe("error");
    expect(session.state().error).toBe("Disconnected");
    read.mockResolvedValueOnce({
      kind: "data",
      data: {},
    });
    session.refresh();
    await session.ready();
    expect(session.state().status).toBe("empty");
    expect(session.state().data).toEqual({});
  });
  it("restores an annotation anchor within its Item's group Library", async () => {
    read.mockResolvedValue({
      kind: "data",
      data: { text: "Group annotation" },
    });
    using session = host.openSession();
    session.setTarget(
      { id: "PAPER234g42", title: "Group paper" },
      "annotation",
      "ANNT2345",
    );
    await session.ready();
    expect(read).toHaveBeenLastCalledWith("ANNT2345g42", "annotation");
    expect(session.state().status).toBe("ready");
  });
});

it("discards annotation choices loaded for a superseded Item", async () => {
  let finish!: (value: TemplateDataLoadResult) => void;
  read.mockImplementation(async (key) =>
    key === "PAPER234"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : {
          kind: "data",
          data: {
            annotations: [{ key: "NEXT2345", text: "Current evidence" }],
          },
        },
  );
  using session = host.openSession();
  session.setTarget(
    { id: "PAPER234", title: "Paper" },
    "annotation",
    SAMPLE_ANNOTATIONS[0]!.id,
  );
  await host.whenRead(1);
  session.setTarget(
    { id: "PAPER235", title: "Next paper" },
    "annotation",
    SAMPLE_ANNOTATIONS[0]!.id,
  );
  await session.ready();
  finish({ kind: "data", data: { annotations: [{ key: "OLD23456" }] } });
  await session.ready();
  expect(session.state().annotations?.map(({ id }) => id)).toEqual([
    "NEXT2345",
  ]);
});

it("keeps the group Library on both choices and switches from a real Annotation to a sample in one session", async () => {
  const item = { id: "PAPER234g42", title: "Group paper" };
  const first = {
    key: "ANNT2345",
    type: "highlight",
    text: "First evidence",
    tags: [],
  };
  const second = {
    key: "ANNT2346",
    type: "note",
    comment: "Check the method",
    tags: [],
  };
  read.mockImplementation(async (key, root) => ({
    kind: "data",
    data:
      root === "note"
        ? { annotations: [first, second] }
        : key === "ANNT2346g42"
          ? second
          : first,
  }));
  using current = host.openSession();
  using other = host.openSession();
  for (const session of [current, other])
    session.setTarget(item, "annotation", first.key);
  await Promise.all([current.ready(), other.ready()]);
  expect(current.state().annotations?.map((choice) => choice.id)).toEqual([
    "ANNT2345g42",
    "ANNT2346g42",
  ]);
  current.setTarget(item, "annotation", "ANNT2346g42");
  await current.ready();
  expect(current.state().data?.comment).toBe(second.comment);
  expect(other.state().annotationId).toBe(first.key);
  const sample = SAMPLE_ANNOTATIONS[1]!;
  current.setTarget(item, "annotation", sample.id);
  await current.ready();
  expect(current.state().data?.text).toBe(sample.root.text);
});
