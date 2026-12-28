import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type {
  AnnotationRecord,
  TextFieldDraft,
} from "#obsidian/annotation-repository/service.ts";
import { expect, it, vi } from "vitest";

import { watch } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { SelectedText } from "@zotlit/pdf-structure";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { passAborted } from "@zotlit/plugin-kernel/abort-error.ts";
import type { SendCondition } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";

import { freeTextLines } from "./free-text-layout.ts";
import type { EditablePosition } from "./geometry-edit.ts";
import {
  current,
  ingestAnnotations,
  listenAnnotationEvents,
  modify,
  update,
} from "./reader-surface-model.ts";
import type { Transition } from "./reader-surface-state.ts";
import {
  appendPendingStroke,
  arm,
  beginAdjust,
  beginCapture,
  cancelAdjust,
  captureSelection,
  hasWords,
  draftRefused,
  dropPendingStroke,
  dropRecord,
  endAdjust,
  endCapture,
  finishTextDraft,
  hideCommentDraft,
  ingestCapability,
  ingestCommentDraft,
  ingestMutation,
  ingestRecords,
  leaveAll,
  moveAdjust,
  moveCapture,
  openTextDraft,
  pressTool,
  refitTextDraft,
  sameFlat,
  sameFlatList,
  selectAdjust,
  selectCapture,
  selectCreateRow,
  selectMark,
  selectSelectedRow,
  selectCanShowQuestion,
  selectTextDraft,
  selectToolsOffered,
  setCommenting,
  setTagging,
  settlePendingStroke,
  settleTextDraft,
  takeSaves,
  typeComment,
} from "./reader-surface-state.ts";

import { deadlineAfter } from "#__fixtures__/annotation-repository/capability.ts";
import {
  annotation,
  readerSurface,
  repositoryOver,
  selection,
  toolColors,
} from "#__fixtures__/pdf-annotation-editor.ts";
import { IDLE, writePosition } from "#obsidian/annotation-repository/write.ts";

const NOW = Temporal.Instant.from("2026-09-17T10:00:00Z");

function observed(capability: EditingCapability = { kind: "writable" }) {
  const colors = toolColors();
  const surface = readerSurface({
    colors: colors.current(),
    capability,
    now: NOW,
  });
  const toolbar = vi.fn();
  const affordance = vi.fn();
  const capabilitySlice = vi.fn();
  const { registry, model } = surface;
  watch(registry, model.toolbar, toolbar);
  watch(registry, model.capabilityAffordance, affordance);
  watch(registry, model.capability, capabilitySlice);
  return { surface, colors, toolbar, affordance, capability: capabilitySlice };
}

function sameMeaning(capability: EditingCapability): EditingCapability {
  return capability.kind === "cooldown"
    ? {
        kind: "cooldown",
        retryAfter: deadlineAfter(NOW, 45),
      }
    : { ...capability };
}

it.each([{ kind: "writable" }] satisfies EditingCapability[])(
  "fires no subscriber when an announcement ingests the same $kind again",
  (capability) => {
    const {
      surface,
      toolbar,
      affordance,
      capability: slice,
    } = observed(capability);

    update(surface, ingestCapability(sameMeaning(capability), NOW));

    expect(toolbar).not.toHaveBeenCalled();
    expect(affordance).not.toHaveBeenCalled();
    expect(slice).not.toHaveBeenCalled();
  },
);

it("tells the reader when the user gives the missing permission", () => {
  const { surface } = observed({
    kind: "writable",
    missing: "no-write-access",
  });
  const { registry, model } = surface;

  update(surface, ingestCapability({ kind: "writable" }, NOW));

  expect(registry.get(model.capability)).toEqual({ kind: "writable" });
});

const PARAGRAPH = annotation("PARA7777", "highlight", {
  pageIndex: 0,
  rects: [[100, 600, 500, 640]],
});
const WORD = annotation("WRDS2222", "highlight", {
  pageIndex: 0,
  rects: [[200, 610, 240, 630]],
});

const CAPTURED: SelectedText = {
  pageIndex: 0,
  rects: [[58.054, 601.98, 211.489, 610.112]],
  text: "this process",
};
const ANCHOR_AT = { pageIndex: 0, fx: 0.5, fy: 0.25 };

function reader() {
  const surface = readerSurface({
    colors: toolColors().current(),
    capability: { kind: "writable" },
    now: NOW,
  });
  update(surface, ingestRecords([PARAGRAPH, WORD]));
  return surface;
}

function draft(
  annotationKey: string,
  state: TextFieldDraft["state"] = { kind: "editing" },
): TextFieldDraft {
  return {
    annotationKey,
    attachmentKey: "RGRPDF24",
    serverID: "test",
    baseline: "",
    text: "worth quoting",
    state,
  };
}

it("selects a mark from the stack under a point, at its place in it", () => {
  const surface = reader();

  update(surface, selectMark("PARA7777", { stack: ["WRDS2222", "PARA7777"] }));

  expect(current(surface).floating).toEqual({
    kind: "selected",
    key: "PARA7777",
    stack: ["WRDS2222", "PARA7777"],
    index: 1,
    quiet: false,
    commenting: false,
    tagging: false,
  });
});

it("lets a captured selection take the place of a selected mark", () => {
  const surface = reader();
  update(surface, selectMark("WRDS2222"));
  update(surface, setCommenting(true));

  update(
    surface,
    captureSelection({ captured: CAPTURED, anchorAt: ANCHOR_AT }),
  );

  expect(current(surface).floating).toEqual({
    kind: "create",
    id: 1,
    serverID: null,
    captured: CAPTURED,
    anchorAt: ANCHOR_AT,
    commenting: false,
    comment: "",
    tool: "highlight",
    color: current(surface).colors.highlight,
    step: "writing",
  });
});

it("stands the selection down when the next read no longer holds its Annotation", () => {
  const surface = reader();
  update(surface, selectMark("PARA7777"));

  update(surface, ingestRecords([PARAGRAPH]));
  expect(current(surface).floating).toMatchObject({ key: "PARA7777" });

  update(surface, ingestRecords([WORD]));
  expect(current(surface).floating).toEqual({ kind: "none" });
  expect(current(surface).records).toEqual([WORD]);
});

it("drops a deleted Annotation, its selection, and what was held on it at once", () => {
  const surface = reader();
  update(surface, selectMark("WRDS2222"));
  update(
    surface,
    ingestMutation("WRDS2222", { kind: "pending", write: "color" }),
  );
  update(surface, ingestCommentDraft("WRDS2222", draft("WRDS2222")));
  update(
    surface,
    ingestMutation("PARA7777", { kind: "pending", write: "color" }),
  );

  update(surface, dropRecord("WRDS2222"));

  const { records, floating, mutations, commentDrafts } = current(surface);
  expect(records).toEqual([PARAGRAPH]);
  expect(floating).toEqual({ kind: "none" });
  expect([...mutations.keys()]).toEqual(["PARA7777"]);
  expect(commentDrafts.size).toBe(0);
});

it("takes a read's records with the drafts and write states that stood before it", async () => {
  await using stack = new AsyncDisposableStack();
  const surface = reader();
  const { repository, service, bridge, zotero } = await repositoryOver(stack, [
    PARAGRAPH,
    WORD,
  ]);
  zotero.holdWrites();
  void repository.patchColor("PARA7777", "#ff6666").catch(passAborted);
  repository.editTextField("comment", "WRDS2222", "worth quoting");

  ingestAnnotations(surface, [PARAGRAPH, WORD], {
    annotations: service,
    bridge,
  });

  const { records, mutations, commentDrafts } = current(surface);
  expect(records).toEqual([PARAGRAPH, WORD]);
  expect([...mutations]).toEqual([
    ["PARA7777", { kind: "pending", write: "color" }],
  ]);
  expect(commentDrafts.get("WRDS2222")?.text).toBe("worth quoting");
});

it("takes a write's state and a comment draft as the repository announces them", async () => {
  await using stack = new AsyncDisposableStack();
  const surface = reader();
  const { repository, service, bridge, zotero } = await repositoryOver(stack, [
    PARAGRAPH,
    WORD,
  ]);
  using _listening = listenAnnotationEvents(surface, "RGRPDF24", {
    annotations: service,
    bridge,
  });
  const release = zotero.holdWrites();

  const saving = repository.patchColor("PARA7777", "#ff6666");
  repository.editTextField("comment", "WRDS2222", "worth quoting");
  expect(current(surface).mutations.get("PARA7777")).toEqual({
    kind: "pending",
    write: "color",
  });
  expect(current(surface).commentDrafts.get("WRDS2222")?.text).toBe(
    "worth quoting",
  );

  release();
  await saving;
  expect(current(surface).mutations.has("PARA7777")).toBe(false);
});

it("shows the saved comment from the moment its draft goes", async () => {
  await using stack = new AsyncDisposableStack();
  const surface = reader();
  const { repository, service, bridge } = await repositoryOver(
    stack,
    [PARAGRAPH, WORD],
    { shared: true },
  );
  using _listening = listenAnnotationEvents(surface, "RGRPDF24", {
    annotations: service,
    bridge,
  });
  repository.editTextField("comment", "WRDS2222", "worth quoting");
  const shown = new Set<string | null>();
  stack.defer(
    watch(surface.registry, surface.model.state, ({ records, commentDrafts }) =>
      shown.add(
        commentDrafts.get("WRDS2222")?.text ??
          records.find(({ key }) => key === "WRDS2222")!.comment,
      ),
    ),
  );

  await repository.submitTextField("comment", "WRDS2222");
  expect([...shown]).toEqual(["worth quoting"]);
});

it("holds why the changes of the library wait", async () => {
  await using stack = new AsyncDisposableStack();
  const surface = reader();
  const { service, bridge } = await repositoryOver(stack, []);
  const condition = testEvent<SendCondition>();
  using _listening = listenAnnotationEvents(surface, "RGRPDF24", {
    annotations: { ...service, sendCondition: condition.stream },
    bridge,
  });
  condition.emit({ kind: "offline" });
  expect(current(surface).send).toEqual({ kind: "offline" });
});

it("drops the selected mark Zotero erased while its comment draft held no change", async () => {
  await using stack = new AsyncDisposableStack();
  const surface = reader();
  update(surface, selectMark("WRDS2222"));
  const { repository, service, bridge, zotero } = await repositoryOver(stack, [
    PARAGRAPH,
    WORD,
  ]);
  using _listening = listenAnnotationEvents(surface, "RGRPDF24", {
    annotations: service,
    bridge,
  });
  repository.editTextField("comment", "WRDS2222", "");

  zotero.eraseInZotero("WRDS2222");
  await repository.refresh("RGRPDF24");

  const { records, floating, commentDrafts } = current(surface);
  expect(records).toEqual([PARAGRAPH]);
  expect(floating).toEqual({ kind: "none" });
  expect(commentDrafts.has("WRDS2222")).toBe(false);
});

it("holds what a write left on an Annotation, and forgets it once idle", () => {
  const surface = reader();

  update(
    surface,
    ingestMutation("WRDS2222", { kind: "pending", write: "color" }),
  );
  expect(current(surface).mutations.get("WRDS2222")).toEqual({
    kind: "pending",
    write: "color",
  });

  update(surface, ingestMutation("WRDS2222", IDLE));
  expect(current(surface).mutations.has("WRDS2222")).toBe(false);
});

it("fires the row subscriber for a change to the stored tags, not a re-read", () => {
  const surface = reader();
  update(surface, selectMark("WRDS2222"));
  const tagged = (names: string[]): AnnotationRecord => ({
    ...WORD,
    tags: names,
    tagDetails: names.map((name) => ({ name, type: 0 })),
  });
  update(surface, ingestRecords([PARAGRAPH, tagged(["to read"])]));
  const row = vi.fn();
  watch(
    surface.registry,
    selection(surface, selectSelectedRow, sameFlatList),
    row,
  );

  update(surface, ingestRecords([PARAGRAPH, tagged(["to read"])]));
  expect(row).not.toHaveBeenCalled();

  update(surface, ingestRecords([PARAGRAPH, tagged(["to read", "method"])]));
  expect(row).toHaveBeenCalledOnce();
});

it("holds a comment draft, and forgets one the repository dropped", () => {
  const surface = reader();
  const held = draft("WRDS2222");

  update(surface, ingestCommentDraft("WRDS2222", held));
  expect(current(surface).commentDrafts.get("WRDS2222")).toBe(held);

  update(surface, ingestCommentDraft("WRDS2222", null));
  expect(current(surface).commentDrafts.has("WRDS2222")).toBe(false);
});

it("keeps the editor open when an ordinary draft settles and is dropped", () => {
  const surface = reader();
  update(surface, selectMark("WRDS2222"));
  update(surface, setCommenting(true));
  update(surface, ingestCommentDraft("WRDS2222", draft("WRDS2222")));

  update(surface, ingestCommentDraft("WRDS2222", null));

  expect(current(surface).floating).toMatchObject({ commenting: true });
});

it("has room for the question of the selected mark, and not while its comment is typed", () => {
  const surface = reader();
  const shows = (key: string) => selectCanShowQuestion(current(surface), key);
  update(surface, selectMark("WRDS2222"));
  expect(shows("WRDS2222")).toBe(true);
  expect(shows("PARA7777")).toBe(false);

  update(surface, setCommenting(true));
  expect(shows("WRDS2222")).toBe(false);
});

it("keeps the editor open when Zotero changes the comment that the user types, and asks once it closes", () => {
  const surface = reader();
  const shows = () => selectCanShowQuestion(current(surface), "WRDS2222");
  update(surface, selectMark("WRDS2222"));
  update(surface, setCommenting(true));

  update(
    surface,
    ingestCommentDraft(
      "WRDS2222",
      draft("WRDS2222", { kind: "conflict", fresh: "theirs" }),
    ),
  );
  expect(current(surface).floating).toMatchObject({ commenting: true });
  expect(shows()).toBe(false);

  update(surface, setCommenting(false));
  expect(shows()).toBe(true);
});

it("closes the editor when a database switch hides the selected draft", () => {
  const surface = reader();
  update(surface, selectMark("WRDS2222"));
  update(surface, setCommenting(true));
  update(surface, ingestCommentDraft("WRDS2222", draft("WRDS2222")));

  update(surface, hideCommentDraft("WRDS2222"));

  expect(current(surface).commentDrafts.has("WRDS2222")).toBe(false);
  expect(current(surface).floating).toMatchObject({ commenting: false });
});

it("closes the editors when a database switch hides their drafts", async () => {
  await using stack = new AsyncDisposableStack();
  const surface = reader();
  update(surface, selectMark("WRDS2222"));
  const zotero = await repositoryOver(stack, [PARAGRAPH, WORD]);
  const { repository, service, bridge } = zotero;
  using _listening = listenAnnotationEvents(surface, "RGRPDF24", {
    annotations: service,
    bridge,
  });
  repository.editTextField("comment", "WRDS2222", "worth quoting");
  update(surface, setCommenting(true));
  repository.editTags("WRDS2222", ["to read"]);
  update(surface, setTagging(true));
  expect(current(surface).tagDrafts.get("WRDS2222")?.names).toEqual([
    "to read",
  ]);

  await zotero.switchDatabase();

  const { tagDrafts, commentDrafts, floating } = current(surface);
  expect(tagDrafts.has("WRDS2222")).toBe(false);
  expect(commentDrafts.has("WRDS2222")).toBe(false);
  expect(floating).toMatchObject({
    key: "WRDS2222",
    commenting: false,
    tagging: false,
  });
});

it("leaves another Annotation's editor alone when a draft is hidden", () => {
  const surface = reader();
  update(surface, selectMark("WRDS2222"));
  update(surface, setCommenting(true));

  update(surface, hideCommentDraft("PARA7777"));
  update(
    surface,
    ingestCommentDraft(
      "PARA7777",
      draft("PARA7777", { kind: "conflict", fresh: "theirs" }),
    ),
  );

  expect(current(surface).floating).toMatchObject({ commenting: true });
});

it.each([
  { comment: "<b></b>", words: false },
  { comment: "<i> <b>\n</b></i>", words: false },
  { comment: "<b>note</b>", words: true },
])("finds words in the comment $comment: $words", ({ comment, words }) => {
  const surface = reader();
  update(
    surface,
    captureSelection({ captured: CAPTURED, anchorAt: ANCHOR_AT }),
  );
  update(surface, typeComment(comment));

  const { floating } = current(surface);
  expect(floating.kind === "create" && hasWords(floating)).toBe(words);
});

it("stands the create row down while its create is in flight", () => {
  const surface = reader();
  update(
    surface,
    captureSelection({ captured: CAPTURED, anchorAt: ANCHOR_AT }),
  );

  update(surface, pressTool("highlight"));

  const row = selectCreateRow(current(surface));
  expect(row.find(({ id }) => id === "highlight")).toMatchObject({
    disabled: true,
  });
  expect(row.find(({ id }) => id === "copy")).toMatchObject({
    disabled: false,
  });
});

const FIGURE = annotation("FDRFQ7C2", "image", {
  pageIndex: 1,
  rects: [[48.75, 395.509, 570, 743.723]],
});

function widened(x2: number): EditablePosition {
  return {
    kind: "pdf-rects",
    pageIndex: 1,
    rects: [[48.75, 395.509, x2, 743.723]],
  };
}

function adjusting() {
  const surface = reader();
  update(surface, ingestRecords([PARAGRAPH, WORD, FIGURE]));
  update(surface, selectMark("FDRFQ7C2"));
  const heard = vi.fn();
  watch(surface.registry, surface.model.adjust, heard);
  return { surface, heard };
}

it("begins an adjustment that proposes the confirmed position", () => {
  const { surface } = adjusting();

  update(surface, beginAdjust({ grip: "br", from: [570, 395.509] }));

  expect(selectAdjust(current(surface))).toEqual({
    grip: "br",
    from: [570, 395.509],
    proposal: FIGURE.position,
    phase: "pressed",
  });
});

it("moves the proposal, and notifies no one for a move that changes nothing", () => {
  const { surface, heard } = adjusting();
  update(surface, beginAdjust({ grip: "r", from: [570, 569] }));
  heard.mockClear();

  update(surface, moveAdjust(widened(600)));
  update(surface, moveAdjust(widened(600.0001)));

  expect(heard).toHaveBeenCalledTimes(1);
  expect(selectAdjust(current(surface))).toMatchObject({
    proposal: widened(600),
    phase: "dragging",
  });
});

it("cancels an adjustment and keeps the mark selected", () => {
  const { surface } = adjusting();
  update(surface, beginAdjust({ grip: "r", from: [570, 569] }));
  update(surface, moveAdjust(widened(600)));

  update(surface, cancelAdjust);

  expect(selectAdjust(current(surface))).toBeNull();
  expect(current(surface).floating).toMatchObject({ key: "FDRFQ7C2" });
});

it("ends a release that moved nothing with nothing to save", () => {
  const { surface } = adjusting();
  update(surface, beginAdjust({ grip: "r", from: [570, 569] }));

  expect(modify(surface, endAdjust)).toBeNull();
  expect(selectAdjust(current(surface))).toBeNull();
});

it("holds a changed release's proposal while it saves, and takes no more moves", () => {
  const { surface } = adjusting();
  update(surface, beginAdjust({ grip: "r", from: [570, 569] }));
  update(surface, moveAdjust(widened(600)));

  expect(modify(surface, endAdjust)).toEqual(widened(600));

  update(surface, moveAdjust(widened(610)));
  expect(selectAdjust(current(surface))).toMatchObject({
    proposal: widened(600),
    phase: "saving",
  });
});

it("drops the adjustment with the selection it stood on", () => {
  const { surface } = adjusting();
  update(surface, beginAdjust({ grip: "r", from: [570, 569] }));

  update(surface, selectMark("WRDS2222"));

  expect(selectAdjust(current(surface))).toBeNull();
});

it("adjusts selected ink and a selected free-text mark", () => {
  const stroke = annotation("4PE492KU", "ink", {
    pageIndex: 0,
    width: 2,
    paths: [[203.571, 673.009, 238.518, 686.737]],
  });
  const moved: EditablePosition = {
    kind: "pdf-ink",
    pageIndex: 0,
    width: 2,
    paths: [[213.571, 663.009, 248.518, 676.737]],
  };
  const typed = annotation("TEXT1111", "text", {
    pageIndex: 0,
    rects: [[100, 100, 200, 120]],
    fontSize: 12,
    rotation: 0,
  });
  const surface = reader();
  update(surface, ingestRecords([stroke, typed]));

  update(surface, selectMark("TEXT1111"));
  update(surface, beginAdjust({ grip: "body", from: [150, 110] }));
  expect(selectAdjust(current(surface))?.proposal).toEqual(typed.position);
  update(surface, cancelAdjust);

  update(surface, selectMark("4PE492KU"));
  update(surface, beginAdjust({ grip: "body", from: [220, 680] }));
  update(surface, moveAdjust(moved));
  expect(modify(surface, endAdjust)).toEqual(moved);
});

it("carries a text range's quoted text with its proposal", () => {
  const surface = reader();
  update(surface, ingestRecords([PARAGRAPH]));
  update(surface, selectMark(PARAGRAPH.key));
  update(surface, beginAdjust({ grip: "end", from: [300, 700] }));
  const longer: EditablePosition = {
    kind: "pdf-rects",
    pageIndex: 0,
    rects: [[72, 700, 330, 712]],
  };

  update(surface, moveAdjust(longer, "the longer quote"));

  expect(selectAdjust(current(surface))).toMatchObject({
    proposal: longer,
    text: "the longer quote",
  });
  expect(modify(surface, endAdjust)).toEqual(longer);
  expect(selectAdjust(current(surface))?.text).toBe("the longer quote");
});

function capturing() {
  const surface = reader();
  update(surface, beginCapture({ pageIndex: 0, from: [100, 500] }));
  return surface;
}

it("keeps nothing from a capture released under ten points on a side", () => {
  const surface = capturing();
  update(surface, moveCapture([100, 491, 300, 500]));

  expect(modify(surface, endCapture)).toBeNull();
  expect(current(surface).floating).toEqual({ kind: "none" });
});

it("begins no second capture while one stands", () => {
  const surface = capturing();
  update(surface, moveCapture([100, 300, 300, 500]));

  update(surface, beginCapture({ pageIndex: 1, from: [5, 5] }));

  expect(selectCapture(current(surface))).toMatchObject({
    pageIndex: 0,
    rect: [100, 300, 300, 500],
  });
});

it("holds a released capture while it saves, and takes no more moves", () => {
  const surface = capturing();
  update(surface, moveCapture([100, 300, 300, 500]));

  expect(modify(surface, endCapture)).toEqual([100, 300, 300, 500]);
  update(surface, moveCapture([100, 400, 300, 500]));

  expect(selectCapture(current(surface))).toEqual({
    kind: "capture",
    pageIndex: 0,
    from: [100, 500],
    rect: [100, 300, 300, 500],
    phase: "saving",
  });
});

const STROKE = {
  pageIndex: 0,
  width: 2,
  paths: [[120.5, 600.25, 130.125, 610.5, 140, 606.75]],
  color: "#2ea8e5",
};

it("appends Pending Strokes in release order", () => {
  const surface = reader();

  update(surface, appendPendingStroke({ id: 1, ...STROKE }));
  update(surface, appendPendingStroke({ id: 2, ...STROKE, pageIndex: 1 }));

  expect(current(surface).pendingStrokes.map(({ id }) => id)).toEqual([1, 2]);
});

it("swaps a Pending Stroke for its record in one update", () => {
  const surface = reader();
  update(surface, appendPendingStroke({ id: 1, ...STROKE }));
  const record = annotation("INK11111", "ink", {
    pageIndex: 0,
    width: 2,
    paths: [[120.5, 600.25, 130.125, 610.5, 140, 606.75]],
  });
  const frames: { records: number; pending: number }[] = [];
  watch(
    surface.registry,
    selection(
      surface,
      ({ records, pendingStrokes }) => ({ records, pendingStrokes }),
      sameFlat,
    ),
    ({ records, pendingStrokes }) =>
      frames.push({ records: records.length, pending: pendingStrokes.length }),
  );

  update(surface, ingestRecords([PARAGRAPH, WORD, record]));

  expect(frames).toEqual([{ records: 3, pending: 0 }]);
});

it("keeps a Pending Stroke through a read that does not yet hold it", () => {
  const surface = reader();
  update(surface, appendPendingStroke({ id: 1, ...STROKE }));
  const other = annotation("INK22222", "ink", {
    pageIndex: 0,
    width: 2,
    paths: [[120.5, 600.25, 130.125, 610.5]],
  });

  update(surface, ingestRecords([PARAGRAPH, WORD, other]));

  expect(current(surface).pendingStrokes.map(({ id }) => id)).toEqual([1]);
});

it.each([["another colour", { color: "#ff6666" }, 2]])(
  "keeps a Pending Stroke through a record of its points in %s",
  (_, colour, width) => {
    const surface = reader();
    update(surface, appendPendingStroke({ id: 1, ...STROKE }));
    const other = {
      ...annotation("INK22222", "ink", {
        pageIndex: 0,
        width,
        paths: [[120.5, 600.25, 130.125, 610.5, 140, 606.75]],
      }),
      ...colour,
    };

    update(surface, ingestRecords([PARAGRAPH, WORD, other]));

    expect(current(surface).pendingStrokes.map(({ id }) => id)).toEqual([1]);
  },
);

it("swaps a Pending Stroke for a record that differs only in colour case", () => {
  const surface = reader();
  update(surface, appendPendingStroke({ id: 1, ...STROKE, color: "#2EA8E5" }));

  update(
    surface,
    ingestRecords([
      PARAGRAPH,
      WORD,
      annotation("INK11111", "ink", {
        pageIndex: 0,
        width: 2,
        paths: [[120.5, 600.25, 130.125, 610.5, 140, 606.75]],
      }),
    ]),
  );

  expect(current(surface).pendingStrokes).toEqual([]);
});

it("drops a settled Pending Stroke whose record already stands", () => {
  const surface = reader();
  update(surface, appendPendingStroke({ id: 1, ...STROKE }));
  const stored = annotation("INK11111", "ink", {
    pageIndex: 0,
    width: 2,
    paths: [[121, 601]],
  });
  update(surface, ingestRecords([PARAGRAPH, WORD, stored]));
  expect(current(surface).pendingStrokes).toHaveLength(1);

  update(surface, settlePendingStroke({ id: 1, key: "INK11111" }));

  expect(current(surface).pendingStrokes).toEqual([]);
});

it("swaps a settled Pending Stroke for the record of its key when the read lands", () => {
  const surface = reader();
  update(surface, appendPendingStroke({ id: 1, ...STROKE }));

  update(surface, settlePendingStroke({ id: 1, key: "INK11111" }));
  expect(current(surface).pendingStrokes).toHaveLength(1);
  update(
    surface,
    ingestRecords([
      PARAGRAPH,
      WORD,
      annotation("INK11111", "ink", {
        pageIndex: 0,
        width: 2,
        paths: [[121, 601]],
      }),
    ]),
  );

  expect(current(surface).pendingStrokes).toEqual([]);
});

it("drops a failed create's Pending Stroke and leaves the others", () => {
  const surface = reader();
  update(surface, appendPendingStroke({ id: 1, ...STROKE }));
  update(surface, appendPendingStroke({ id: 2, ...STROKE, pageIndex: 1 }));

  update(surface, dropPendingStroke(1));

  expect(current(surface).pendingStrokes.map(({ id }) => id)).toEqual([2]);
});

function drafting() {
  const surface = reader();
  update(surface, arm("text"));
  update(
    surface,
    openTextDraft({
      pageIndex: 0,
      at: [100, 500],
      fontSize: 14,
      color: "#ffd400",
    }),
  );
  return surface;
}

const FIT = {
  measure: (text: string, fontSize: number) => (text.length * fontSize) / 2,
  pageBox: [0, 0, 612, 792],
};

const FITTED = [93, 490.2, 126, 507];

function typed(key: string, overrides: Partial<AnnotationRecord> = {}) {
  return {
    ...annotation(key, "text", {
      pageIndex: 0,
      fontSize: 14,
      rotation: 0,
      rects: [FITTED],
    }),
    color: "#ffd400",
    comment: "abcd",
    ...overrides,
  };
}

it.each(["", " \n\t "])(
  "discards a Text Draft finished with nothing but %j, and commits nothing",
  (text) => {
    const surface = drafting();
    update(surface, refitTextDraft(text, FIT));

    expect(modify(surface, finishTextDraft)).toBeNull();
    expect(current(surface).floating).toEqual({ kind: "none" });
  },
);

it("takes no more typing once a Text Draft is saving, and commits it once", () => {
  const surface = drafting();
  update(surface, refitTextDraft("abcd", FIT));
  expect(modify(surface, finishTextDraft)?.step).toBe("saving");

  update(surface, refitTextDraft("abcde", FIT));

  expect(selectTextDraft(current(surface))?.text).toBe("abcd");
  expect(modify(surface, finishTextDraft)).toBeNull();
});

it("keeps a saving Text Draft through a read that does not yet hold it", () => {
  const surface = drafting();
  update(surface, refitTextDraft("abcd", FIT));
  modify(surface, finishTextDraft);

  update(
    surface,
    ingestRecords([
      PARAGRAPH,
      WORD,
      typed("TEXT2222", { comment: "abcde" }),
      typed("TEXT3333", { color: "#ff6666" }),
    ]),
  );

  expect(selectTextDraft(current(surface))?.step).toBe("saving");
});

it("keeps a Text Draft still typing through a read of the very same text", () => {
  const surface = drafting();
  update(surface, refitTextDraft("abcd", FIT));

  update(surface, ingestRecords([PARAGRAPH, WORD, typed("TEXT1111")]));

  expect(selectTextDraft(current(surface))?.step).toBe("typing");
});

it("keeps a Text Draft when a tool is armed, which finishes it instead", () => {
  const surface = drafting();

  update(surface, arm("note"));

  expect(selectTextDraft(current(surface))).not.toBeNull();
});

it("opens a Text Draft on a font-size square round the press, and stands the tool down in the same update", () => {
  const surface = reader();
  update(surface, arm("text"));
  update(surface, selectMark("WRDS2222"));
  const frames: { armed: string | null; kind: string }[] = [];
  watch(
    surface.registry,
    selection(
      surface,
      ({ armed, floating }) => ({ armed, kind: floating.kind }),
      sameFlat,
    ),
    (frame) => frames.push(frame),
  );

  update(
    surface,
    openTextDraft({
      pageIndex: 0,
      at: [100, 500],
      fontSize: 14,
      color: "#ffd400",
    }),
  );

  expect(frames).toEqual([{ armed: null, kind: "text-draft" }]);
  expect(selectTextDraft(current(surface))).toEqual({
    kind: "text-draft",
    id: 1,
    serverID: null,
    pageIndex: 0,
    fontSize: 14,
    color: "#ffd400",
    rotation: 0,
    box: [93, 493, 107, 507],
    text: "",
    step: "typing",
  });
});

it("refits the box to what is typed, keeping its top-left corner", () => {
  const surface = drafting();

  update(surface, refitTextDraft("abcd", FIT));

  const draft = selectTextDraft(current(surface));
  expect(draft?.text).toBe("abcd");
  draft?.box.forEach((value, index) =>
    expect(value).toBeCloseTo(FITTED[index]!, 9),
  );
});

it("stores a box as wide as each line the fit measured, once Zotero rounds it", () => {
  const surface = drafting();
  const measure = (text: string) => text.length * 5.0002;
  update(surface, refitTextDraft("ab\ncd", { ...FIT, measure }));

  const { box } = selectTextDraft(current(surface))!;
  const [stored] = (
    JSON.parse(
      writePosition({ pageIndex: 0, fontSize: 14, rotation: 0, rects: [box] }),
    ) as { rects: number[][] }
  ).rects;

  expect(
    freeTextLines("ab\ncd", stored![2]! - stored![0]!, {
      fontSize: 14,
      measure,
    }),
  ).toEqual(["ab", "cd"]);
});

it("holds a finished Text Draft as saving and hands it to the create", () => {
  const surface = drafting();
  update(surface, refitTextDraft("abcd", FIT));

  const committed = modify(surface, finishTextDraft);

  expect(committed).toMatchObject({ text: "abcd", step: "saving" });
  expect(selectTextDraft(current(surface))).toBe(committed);
});

it("swaps a saving Text Draft for its record in one update", () => {
  const surface = drafting();
  update(surface, refitTextDraft("abcd", FIT));
  modify(surface, finishTextDraft);
  const frames: { records: number; draft: boolean }[] = [];
  watch(
    surface.registry,
    selection(
      surface,
      (state) => ({
        records: state.records.length,
        draft: selectTextDraft(state) !== null,
      }),
      sameFlat,
    ),
    (frame) => frames.push(frame),
  );

  update(
    surface,
    ingestRecords([PARAGRAPH, WORD, typed("TEXT1111", { color: "#FFD400" })]),
  );

  expect(frames).toEqual([{ records: 3, draft: false }]);
});

it("drops a settled Text Draft whose record already stands", () => {
  const surface = drafting();
  update(surface, refitTextDraft("abcd", FIT));
  modify(surface, finishTextDraft);
  update(
    surface,
    ingestRecords([
      PARAGRAPH,
      WORD,
      { ...typed("TEXT1111"), position: typed("X").position, comment: "abcd " },
    ]),
  );
  expect(selectTextDraft(current(surface))).not.toBeNull();

  update(surface, settleTextDraft("TEXT1111"));

  expect(current(surface).floating).toEqual({ kind: "none" });
});

it("swaps a settled Text Draft for the record of its key when the read lands", () => {
  const surface = drafting();
  update(surface, refitTextDraft("abcd", FIT));
  modify(surface, finishTextDraft);

  update(surface, settleTextDraft("TEXT1111"));
  expect(selectTextDraft(current(surface))?.key).toBe("TEXT1111");
  update(
    surface,
    ingestRecords([PARAGRAPH, WORD, typed("TEXT1111", { comment: "x" })]),
  );

  expect(current(surface).floating).toEqual({ kind: "none" });
});

it.each(["before", "after"] as const)(
  "drops a Text Draft whose reply was lost when a read shows that Zotero saved it, %s its save ends",
  (order) => {
    const surface = drafting();
    update(surface, refitTextDraft("abcd", FIT));
    const refused = draftRefused(modify(surface, finishTextDraft)!);
    const read = ingestRecords([typed("TEXT1111")]);

    for (const step of order === "before" ? [read, refused] : [refused, read])
      update(surface, step);

    expect(current(surface)).toMatchObject({
      floating: { kind: "none" },
      unsaved: [],
    });
  },
);

function finishTypingAfterARefusedComment() {
  const surface = reader();
  update(
    surface,
    captureSelection({ captured: CAPTURED, anchorAt: ANCHOR_AT }),
  );
  update(surface, typeComment("worth quoting"));
  update(surface, pressTool());
  const [comment] = modify(surface, takeSaves);
  update(
    surface,
    openTextDraft({
      pageIndex: 0,
      at: [100, 500],
      fontSize: 14,
      color: "#ffd400",
    }),
  );
  update(surface, refitTextDraft("ab", FIT));
  update(surface, draftRefused(comment!));
  update(surface, refitTextDraft("abcd", FIT));
  return { surface, committed: modify(surface, finishTextDraft) };
}

it.each([
  {
    order: "its save ends before the read that holds it",
    saved: [settleTextDraft("TEXT1111"), ingestRecords([typed("TEXT1111")])],
  },
  {
    order: "the read that holds its key lands before its save ends",
    saved: [
      ingestRecords([typed("TEXT1111", { comment: "abcd " })]),
      settleTextDraft("TEXT1111"),
    ],
  },
])(
  "keeps a Text Draft typed while Zotero refuses a comment, and shows the comment once $order",
  ({ saved }) => {
    const { surface, committed } = finishTypingAfterARefusedComment();
    expect(committed?.text).toBe("abcd");
    expect(selectTextDraft(current(surface))).toBe(committed);

    for (const step of saved) update(surface, step);

    expect(current(surface).floating).toMatchObject({
      kind: "create",
      comment: "worth quoting",
      step: "refused",
    });
  },
);

it("hands over a refused comment for one more save when the view closes while a Text Draft is saving", () => {
  const { surface, committed } = finishTypingAfterARefusedComment();
  expect(committed?.text).toBe("abcd");

  expect(modify(surface, leaveAll)).toEqual([]);

  expect(modify(surface, takeSaves)).toMatchObject([
    { comment: "worth quoting" },
  ]);
});

const SELECTED = captureSelection({ captured: CAPTURED, anchorAt: ANCHOR_AT });
const TYPING = openTextDraft({
  pageIndex: 0,
  at: [100, 700],
  fontSize: 14,
  color: "#ffd400",
});

it.each<{ open: string; steps: Transition[]; offered: boolean }>([
  { open: "colors of a selected text", steps: [SELECTED], offered: false },
  {
    open: "comment field with no words yet",
    steps: [SELECTED, setCommenting(true)],
    offered: true,
  },
  {
    open: "comment with its field closed",
    steps: [SELECTED, typeComment("worth quoting")],
    offered: true,
  },
  { open: "text annotation in typing", steps: [TYPING], offered: true },
  {
    open: "refused text annotation behind a selected mark",
    steps: [
      TYPING,
      refitTextDraft("abcd", FIT),
      (state) => draftRefused(selectTextDraft(state)!)(state),
      ingestRecords([PARAGRAPH]),
      selectMark(PARAGRAPH.key),
    ],
    offered: true,
  },
])(
  "keeps the tools of a group that becomes read-only for a $open: $offered",
  ({ steps, offered }) => {
    const { surface } = observed();
    for (const step of steps) update(surface, step);

    update(
      surface,
      ingestCapability({ kind: "read-only", reason: "group-read-only" }, NOW),
    );

    expect(selectToolsOffered(current(surface))).toBe(offered);
  },
);
