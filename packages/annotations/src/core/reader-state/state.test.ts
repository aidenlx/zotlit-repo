import type {
  TagDraft,
  TextFieldDraft,
} from "#core/annotation-repository/write-state.ts";
import type { WriteConflict } from "#core/annotation-repository/write-state.ts";
import { DateTime } from "effect";
import { describe, expect, it } from "vitest";

import type {
  LibraryFacts,
  LibraryState,
  MarkFacts,
  MarkState,
  NewMarkFacts,
} from "./model.ts";
import {
  draftStateOf,
  libraryStateOf,
  markStateOf,
  summaryOf,
} from "./state.ts";

const LATER = DateTime.makeUnsafe(60_000);
const MONDAY = 1000;

const DESKTOP: MarkFacts = {
  where: "desktop",
  mutation: { kind: "idle" },
  unsent: null,
  textDrafts: { comment: null, text: null },
  tagDraft: null,
  hidden: false,
  lock: null,
  capability: { kind: "writable" },
  send: null,
};
const ONLINE: MarkFacts = {
  ...DESKTOP,
  where: "online",
  send: { kind: "ready" },
};

const about = { onlyCopy: false, mayHaveArrived: false };
const waits = { ...about, kind: "waiting", since: MONDAY } as const;
const refused = (
  refusal: Extract<MarkFacts["unsent"], { kind: "refused" }>["refusal"],
  wish: "save" | "delete" = "save",
) => ({ ...about, kind: "refused", refusal, wish }) as const;
const asks = {
  ...about,
  kind: "question",
  question: { kind: "change-vs-change", fields: ["comment", "color"] },
} as const;

const where = { annotationKey: "A", attachmentKey: "P", serverID: "S" };
const typed = (of: Partial<TextFieldDraft> = {}): TextFieldDraft => ({
  ...where,
  baseline: "old",
  text: "new",
  state: { kind: "editing" },
  ...of,
});
const tagged = (of: Partial<TagDraft> = {}): TagDraft => ({
  ...where,
  baseline: [],
  names: ["new"],
  state: { kind: "editing" },
  ...of,
});
const comment = (of?: Partial<TextFieldDraft>) => ({
  textDrafts: { comment: typed(of), text: null },
});
const failed = (
  failure: Extract<MarkFacts["mutation"], { kind: "failed" }>["failure"],
) => ({ mutation: { kind: "failed", failure } }) as const;
const conflict = (of: WriteConflict) =>
  ({ mutation: { kind: "conflict", conflict: of } }) as const;
const recolored = conflict({ write: "color", attempted: "red", fresh: "blue" });
const readOnly = (
  reason: Extract<MarkFacts["capability"], { kind: "read-only" }>["reason"],
) => ({ capability: { kind: "read-only", reason } }) as const;

const SAVED = {
  state: "saved",
  severity: "silent",
  reason: null,
  remedy: "none",
} as const;
const waiting = (
  kind: Extract<MarkState, { state: "waiting" }>["reason"]["kind"],
  since: number | null = MONDAY,
) =>
  ({
    state: "waiting",
    severity: "passive",
    reason: { kind, since },
    remedy: kind === "connection" ? "reconnect" : "none",
  }) as const;
const decision = (
  reason: Extract<MarkState, { state: "decision" }>["reason"],
) =>
  ({
    state: "decision",
    severity: "action",
    reason,
    remedy: "decide",
  }) as const;
const notKept = (
  fields: Extract<MarkState, { state: "not-kept" }>["reason"]["fields"],
  cause: Extract<MarkState, { state: "not-kept" }>["reason"]["cause"] = null,
) =>
  ({
    state: "not-kept",
    severity: "action",
    reason: { fields, cause },
    remedy: "save-again",
  }) as const;
const locked = (kind: "external" | "another-user") =>
  ({
    state: "locked",
    severity: "silent",
    reason: { kind },
    remedy: "none",
  }) as const;
const cannotSave = (
  reason: Extract<MarkState, { state: "cannot-save" }>["reason"],
  remedy: "check-again" | "edit" = "check-again",
) => ({ state: "cannot-save", severity: "action", reason, remedy }) as const;
const needsPermission = (
  reason: Extract<MarkState, { state: "needs-permission" }>["reason"],
  remedy: "allow-editing" | "reconnect" = "allow-editing",
) =>
  ({ state: "needs-permission", severity: "action", reason, remedy }) as const;
const unavailable = (
  kind: Extract<MarkState, { state: "zotero-unavailable" }>["reason"]["kind"],
) =>
  ({
    state: "zotero-unavailable",
    severity: "passive",
    reason: { kind },
    remedy: "none",
  }) as const;

type Row = [name: string, facts: Partial<MarkFacts>, state: MarkState];

describe("a mark of the online library", () => {
  it.each<Row>([
    ["Zotero has it", {}, SAVED],
    ["it waits for its request", { unsent: waits }, waiting("sending")],
    [
      "the device is offline",
      { unsent: waits, send: { kind: "offline" } },
      waiting("offline"),
    ],
    [
      "Zotero is busy",
      { unsent: waits, send: { kind: "paused", until: LATER } },
      waiting("paused"),
    ],
    [
      "Zotero refuses the connection, also while offline",
      {
        unsent: { ...waits, cause: "connection" },
        send: { kind: "offline" },
      },
      waiting("connection"),
    ],
    [
      "the same fields changed on both sides",
      {
        unsent: asks,
        ...conflict({ write: "comment", attempted: "a", fresh: "b" }),
      },
      decision({ kind: "change-vs-change", fields: ["comment", "color"] }),
    ],
    [
      "changed here, deleted in Zotero",
      { unsent: { ...about, kind: "deleted-in-zotero" } },
      decision({ kind: "change-vs-delete" }),
    ],
    [
      "the list has the lock of a delete question before its record",
      { lock: { reason: "delete-question" } },
      decision({ kind: "delete-vs-change", fields: [] }),
    ],
    [
      "no write permission",
      { unsent: refused({ kind: "no-write-access" }) },
      needsPermission({ where: "online", kind: "no-write-access" }),
    ],
    [
      "My Library is no longer in the key",
      { unsent: refused({ kind: "my-library-lost" }) },
      needsPermission(
        { where: "online", kind: "my-library-lost" },
        "reconnect",
      ),
    ],
    [
      "the user left the group",
      { unsent: refused({ kind: "group-lost" }) },
      needsPermission({ where: "online", kind: "group-lost" }),
    ],
    [
      "only some members edit the group",
      { unsent: refused({ kind: "library-read-only" }) },
      cannotSave({ kind: "library-read-only", wish: "save" }),
    ],
    [
      "the PDF is not in Zotero, for a delete",
      { unsent: refused({ kind: "pdf-not-in-zotero" }, "delete") },
      cannotSave({ kind: "pdf-not-in-zotero", wish: "delete" }),
    ],
    [
      "too large",
      { unsent: refused({ kind: "too-large" }) },
      cannotSave({ kind: "too-large", wish: "save" }, "edit"),
    ],
    [
      "not accepted, with the message of Zotero",
      { unsent: refused({ kind: "invalid", message: "Bad color" }) },
      cannotSave({ kind: "invalid", message: "Bad color", wish: "save" }),
    ],
    ["Zotero has the words of an editor that is still open", comment(), SAVED],
    [
      "the device did not store the words",
      {
        ...comment({
          state: { kind: "failed", failure: { kind: "not-stored" } },
          manualSave: true,
        }),
        unsent: waits,
      },
      notKept(["comment"], "not-stored"),
    ],
    [
      "another member made it",
      { lock: { reason: "another-user" } },
      locked("another-user"),
    ],
  ])("%s", (_name, facts, state) => {
    expect(markStateOf({ ...ONLINE, ...facts })).toEqual(state);
  });
});

describe("a mark of the local Zotero", () => {
  it.each<Row>([
    [
      "a color is being saved",
      { mutation: { kind: "pending", write: "color" } },
      waiting("sending", null),
    ],
    ["words wait for their autosave", comment(), waiting("sending", null)],
    [
      "words wait for the press on Save",
      comment({ manualSave: true }),
      notKept(["comment"]),
    ],
    [
      "words are typed while Zotero is closed",
      { ...comment(), ...readOnly("zotero-unavailable") },
      notKept(["comment"]),
    ],
    [
      "Zotero locks the mark under the words",
      { ...comment(), lock: { reason: "another-user" } },
      notKept(["comment"]),
    ],
    [
      "a comment, a quoted text and tags did not reach Zotero",
      {
        textDrafts: {
          comment: typed({
            state: { kind: "failed", failure: { kind: "unknown-outcome" } },
            manualSave: true,
          }),
          text: typed({ manualSave: true }),
        },
        tagDraft: tagged({ held: true, manualSave: true }),
      },
      notKept(["comment", "text", "tags"], "unknown-outcome"),
    ],
    [
      "the words are saved again",
      {
        ...comment({ state: { kind: "pending" }, manualSave: true }),
        mutation: { kind: "pending", write: "comment" },
      },
      waiting("sending", null),
    ],
    [
      "an editor is open with nothing typed",
      {
        ...comment({ text: "old", manualSave: true }),
        tagDraft: tagged({ names: [], manualSave: true }),
      },
      SAVED,
    ],
    [
      "the words belong to another Zotero database",
      { hidden: true },
      unavailable("server-changed"),
    ],
    [
      "Zotero deleted the mark under unsaved words, and then closed",
      {
        ...comment(),
        ...readOnly("zotero-unavailable"),
        unsent: { ...about, kind: "deleted-in-zotero" },
      },
      decision({ kind: "change-vs-delete" }),
    ],
    [
      "two texts and a color changed on both sides",
      {
        ...recolored,
        textDrafts: {
          comment: typed({ state: { kind: "conflict", fresh: "b" } }),
          text: typed({ state: { kind: "conflict", fresh: "b" } }),
        },
      },
      decision({
        kind: "change-vs-change",
        fields: ["comment", "color", "text"],
      }),
    ],
    [
      "the range moved on both sides, with its text",
      conflict({
        write: "geometry",
        attempted: {
          position: { pageIndex: 0, rects: [] },
          sortIndex: "",
          text: "mine",
        },
        input: "pointer",
        fresh: { position: { kind: "unknown", raw: {} }, text: "theirs" },
      }),
      decision({ kind: "change-vs-change", fields: ["position", "text"] }),
    ],
    [
      "deleted here, changed in Zotero",
      conflict({ write: "delete", attempted: null, fresh: null }),
      decision({ kind: "delete-vs-change", fields: [] }),
    ],
    [
      "Zotero does not have the mark that changes",
      failed({ kind: "not-found" }),
      decision({ kind: "change-vs-delete" }),
    ],
    [
      "no answer came to a color",
      failed({ kind: "unknown-outcome" }),
      waiting("sending", null),
    ],
    [
      "a color failed, and Zotero wants an approval",
      {
        ...failed({ kind: "unauthorized" }),
        capability: { kind: "authorization-required" },
      },
      needsPermission({ where: "desktop", kind: "authorization-required" }),
    ],
    [
      "a color failed, and Zotero is closed",
      {
        ...failed({ kind: "unreachable" }),
        ...readOnly("zotero-unavailable"),
      },
      unavailable("zotero-unavailable"),
    ],
    [
      "a color failed, and the library is read-only",
      {
        ...failed({ kind: "library-read-only" }),
        ...readOnly("library-read-only"),
      },
      cannotSave({ kind: "library-read-only", wish: null }),
    ],
    [
      "a color failed, and Zotero is open again",
      failed({ kind: "unreachable" }),
      SAVED,
    ],
    [
      "Zotero has a newer version than a color, and ZotLit cannot read it",
      failed({ kind: "conflict" }),
      cannotSave({ kind: "conflict", wish: null }),
    ],
    [
      "Zotero did not accept a color, and then closed",
      {
        ...failed({ kind: "invalid-response", issue: "400 Bad color" }),
        ...readOnly("zotero-unavailable"),
      },
      cannotSave({ kind: "invalid-response", wish: null }),
    ],
    [
      "ZotLit does not find the mark that changes",
      failed({ kind: "unknown-annotation" }),
      cannotSave({ kind: "unknown-annotation", wish: null }),
    ],
    [
      "ZotLit cannot read what Zotero answers, so it did not send a color",
      {
        ...failed({ kind: "invalid-response", issue: "" }),
        ...readOnly("invalid-response"),
      },
      unavailable("invalid-response"),
    ],
    [
      "a move was too large, so it did not happen",
      {
        ...failed({ kind: "position-too-large" }),
        ...readOnly("zotero-unavailable"),
      },
      SAVED,
    ],
    [
      "the library needs an approval, and the mark is in Zotero",
      { capability: { kind: "authorization-required" } },
      SAVED,
    ],
    [
      "Zotero imported it from the PDF",
      { lock: { reason: "external" } },
      locked("external"),
    ],
  ])("%s", (_name, facts, state) => {
    expect(markStateOf({ ...DESKTOP, ...facts })).toEqual(state);
  });
});

it("needs the permission of the local Zotero, before and after a change", () => {
  const local = { ...DESKTOP, send: { kind: "ready" } } as const;
  const missing = needsPermission({
    where: "desktop",
    kind: "no-write-access",
  });
  expect(
    libraryStateOf({
      ...local,
      capability: { kind: "writable", missing: "no-write-access" },
    }),
  ).toEqual(missing);
  expect(
    markStateOf({ ...local, unsent: refused({ kind: "no-write-access" }) }),
  ).toEqual(missing);
});

describe("a new mark with no key", () => {
  it.each<[string, NewMarkFacts, MarkState | null]>([
    [
      "Zotero refused a highlight with a comment",
      { kind: "highlight", step: "refused", hasComment: true },
      notKept(["comment"]),
    ],
    [
      "Zotero refused a highlight with no comment",
      { kind: "highlight", step: "refused", hasComment: false },
      notKept([]),
    ],
    [
      "Zotero refused a text annotation",
      { kind: "text", step: "refused" },
      notKept(["text"]),
    ],
    [
      "it is being saved",
      { kind: "highlight", step: "saving", hasComment: true },
      waiting("sending", null),
    ],
    [
      "the user writes its comment",
      { kind: "highlight", step: "writing", hasComment: true },
      null,
    ],
    [
      "the user moves its ends",
      { kind: "highlight", step: "adjusting", hasComment: true },
      null,
    ],
    ["the user types its text", { kind: "text", step: "typing" }, null],
  ])("%s", (_name, draft, state) => {
    expect(draftStateOf(draft)).toEqual(state);
  });
});

describe("a mark with several states shows the first of the order", () => {
  const lock = { reason: "another-user" } as const;
  const held = comment({ manualSave: true });
  const noAccess = refused({ kind: "no-write-access" });
  it.each<[string, MarkFacts, MarkState["state"]]>([
    [
      "Not kept before Your decision",
      { ...DESKTOP, ...recolored, ...held },
      "not-kept",
    ],
    [
      "Your decision before Needs permission",
      { ...ONLINE, ...recolored, unsent: noAccess },
      "decision",
    ],
    [
      "Your decision before Locked",
      { ...ONLINE, unsent: asks, lock },
      "decision",
    ],
    [
      "Needs permission before Zotero not available",
      { ...ONLINE, unsent: noAccess, hidden: true },
      "needs-permission",
    ],
    [
      "Cannot be saved before Zotero not available",
      { ...ONLINE, unsent: refused({ kind: "too-large" }), hidden: true },
      "cannot-save",
    ],
    [
      "Zotero not available before Waiting",
      { ...DESKTOP, ...comment(), hidden: true },
      "zotero-unavailable",
    ],
    ["Waiting before Locked", { ...ONLINE, unsent: waits, lock }, "waiting"],
  ])("%s", (_name, facts, state) => {
    expect(markStateOf(facts).state).toBe(state);
  });
});

describe("a library", () => {
  const readOnlyFor = (kind: "library-read-only" | "group-read-only") =>
    ({
      state: "read-only",
      severity: "passive",
      reason: { kind },
      remedy: "none",
    }) as const;
  it.each<[string, Partial<LibraryFacts>, LibraryState]>([
    ["takes changes", {}, SAVED],
    ["is offline", { send: { kind: "offline" } }, waiting("offline", null)],
    [
      "is a read-only group, also while offline",
      { ...readOnly("group-read-only"), send: { kind: "offline" } },
      readOnlyFor("group-read-only"),
    ],
    [
      "is read-only in the local Zotero",
      { ...readOnly("library-read-only"), send: null },
      readOnlyFor("library-read-only"),
    ],
    [
      "waits for the approval in Zotero",
      { capability: { kind: "authorizing", awaiting: "zotero" }, send: null },
      needsPermission({
        where: "desktop",
        kind: "authorizing",
        awaiting: "zotero",
      }),
    ],
    [
      "can ask again in some seconds",
      { capability: { kind: "cooldown", retryAfter: LATER }, send: null },
      needsPermission({
        where: "desktop",
        kind: "cooldown",
        retryAfter: LATER,
      }),
    ],
    ...(
      [
        "zotero-unavailable",
        "probing",
        "local-api-disabled",
        "incompatible-zotero",
        "server-changed",
        "invalid-response",
      ] as const
    ).map((reason): [string, Partial<LibraryFacts>, LibraryState] => [
      `cannot reach Zotero: ${reason}`,
      { ...readOnly(reason), send: null },
      unavailable(reason),
    ]),
  ])("%s", (_name, facts, state) => {
    expect(libraryStateOf({ ...ONLINE, ...facts })).toEqual(state);
  });
});

describe("the summary of a PDF", () => {
  const marks = (of: Record<string, MarkState | null>) =>
    Object.entries(of).map(([key, state]) => ({ key, state }));
  const noAccess = needsPermission({
    where: "online",
    kind: "no-write-access",
  });
  const question = decision({ kind: "change-vs-delete" });

  it("names the marks to resolve in the given order, and one permission for all", () => {
    const states = marks({
      Z: question,
      Y: noAccess,
      X: SAVED,
      C: cannotSave({ kind: "too-large", wish: "save" }, "edit"),
      B: noAccess,
      A: notKept(["tags"]),
    });
    expect(summaryOf(states, SAVED)).toEqual({
      pending: 4,
      pendingKeys: ["Z", "C", "A"],
      waiting: { count: 0, since: null, needsConnection: false },
      remedies: new Set(["decide", "allow-editing", "edit", "save-again"]),
    });
  });

  it("counts what waits, from the earliest known time, and never as pending", () => {
    const states = marks({
      A: waiting("sending", null),
      B: waiting("connection", 3000),
      C: waiting("paused", 2000),
    });
    expect(summaryOf(states, SAVED)).toEqual({
      pending: 0,
      pendingKeys: [],
      waiting: { count: 3, since: 2000, needsConnection: true },
      remedies: new Set(["reconnect"]),
    });
  });

  it("counts the new marks among the others, but not the one in work", () => {
    const states = marks({
      B: question,
      "draft:2": notKept(["text"]),
      "draft:3": null,
      "draft:4": waiting("sending", null),
      A: question,
    });
    expect(summaryOf(states, SAVED)).toMatchObject({
      pending: 3,
      pendingKeys: ["B", "draft:2", "A"],
      waiting: { count: 1 },
    });
  });

  it("has the permission of a library with no marks", () => {
    const library = libraryStateOf({
      where: "desktop",
      capability: { kind: "authorization-required" },
      send: null,
    });
    expect(summaryOf([], library)).toMatchObject({
      pending: 1,
      remedies: new Set(["allow-editing"]),
    });
  });
});
