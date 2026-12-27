import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type {
  AnnotationRecord,
  TextFieldDraft,
  TagDraft,
} from "#obsidian/annotation-repository/service.ts";
import type { MutationState } from "#obsidian/annotation-repository/write.ts";
import { describe, expect, it } from "vitest";

import type {
  CardBlock,
  CardControls,
  CardControlsInput,
} from "./card-controls.ts";
import {
  annotationBlocks,
  cardControls,
  capabilityBlock,
  capabilityBlocks,
  fieldEditorControls,
  editingBlockedReason,
  groupControl,
  heldTextDraft,
  heldTagDraft,
  shownComment,
  shownTagNames,
} from "./card-controls.ts";

import { deadlineAfter } from "#__fixtures__/annotation-repository/capability.ts";
import { editingCapabilityCopy } from "#obsidian/annotation-repository/capability-copy.ts";
import { IDLE } from "#obsidian/annotation-repository/write.ts";

const NOW = Temporal.Instant.from("2026-09-16T15:52:21Z");

const LIVE: EditingCapability = { kind: "writable" };

const BLOCKED: EditingCapability[] = [
  { kind: "authorization-required" },
  { kind: "authorizing", awaiting: "zotero" },
  { kind: "cooldown", retryAfter: deadlineAfter(NOW, 30) },
  ...(
    [
      "zotero-unavailable",
      "local-api-disabled",
      "incompatible-zotero",
      "invalid-response",
      "server-changed",
      "library-read-only",
      "probing",
    ] as const
  ).map((reason): EditingCapability => ({ kind: "read-only", reason })),
];

function controlsOf(
  capability: EditingCapability,
  mutation: MutationState = { kind: "idle" },
  card: Pick<CardControlsInput, "type"> = { type: "highlight" },
): CardControls {
  return cardControls({
    blocks: capabilityBlocks(capability, NOW),
    mutation,
    hasTags: false,
    ...card,
  });
}

function states(controls: CardControls): boolean[] {
  return [controls.color, controls.comment, controls.delete].map(
    ({ disabled }) => disabled,
  );
}

function tooltips(controls: CardControls): string[] {
  return [controls.color, controls.comment, controls.delete].map(
    ({ tooltip }) => tooltip,
  );
}

function blocks(controls: CardControls): (CardBlock | null)[] {
  return [controls.color, controls.comment, controls.delete].map(
    ({ blocked }) => blocked,
  );
}

it("keeps a verb the capability blocks pressable, so its press reaches the reason", () => {
  for (const capability of BLOCKED) {
    const controls = controlsOf(capability);
    const copy = editingCapabilityCopy(capability, NOW);
    const reason = copy.detail ?? copy.label;
    const action =
      capability.kind === "authorization-required" ? "allow-editing" : null;

    expect(states(controls)).toEqual([false, false, false]);
    expect(blocks(controls)).toEqual([
      { reason, action, source: "capability" },
      { reason, action, source: "capability" },
      { reason, action, source: "capability" },
    ]);
    expect(tooltips(controls)).toEqual(
      tooltips(controlsOf({ kind: "writable" })),
    );
  }
});

it("shows a write in flight as disabled verbs, whatever the capability says", () => {
  const pending = controlsOf(
    { kind: "writable" },
    { kind: "pending", write: "color" },
  );
  const idle = controlsOf({ kind: "writable" });

  expect(states(pending)).toEqual([true, true, true]);
  expect(blocks(pending)).toEqual([null, null, null]);
  expect(new Set(tooltips(pending)).size).toBe(1);
  expect(tooltips(pending)[0]).not.toBe(tooltips(idle)[0]);
});

it("draws a comment write in flight as nothing at all", () => {
  const comment = { kind: "pending", write: "comment" } as const;

  expect(controlsOf({ kind: "writable" }, comment)).toEqual(
    controlsOf({ kind: "writable" }),
  );
  expect(editingBlockedReason({ kind: "writable" }, comment, NOW)).toBeNull();
});

it("leaves a settled write's verbs to the capability, so the user can try again", () => {
  const unsettled: MutationState[] = [
    { kind: "failed", failure: { kind: "conflict" } },
    {
      kind: "conflict",
      conflict: { write: "color", attempted: "#ff6666", fresh: "#5fb236" },
    },
  ];

  const probing = capabilityBlock(
    { kind: "read-only", reason: "probing" },
    NOW,
  );
  for (const mutation of unsettled) {
    expect(states(controlsOf({ kind: "writable" }, mutation))).toEqual([
      false,
      false,
      false,
    ]);
    expect(
      blocks(controlsOf({ kind: "read-only", reason: "probing" }, mutation)),
    ).toEqual([probing, probing, probing]);
  }
});

it("keeps every verb live while a tag session saves, since that save is no gesture", () => {
  const tags = { kind: "pending", write: "tags", session: true } as const;

  expect(controlsOf({ kind: "writable" }, tags)).toEqual(
    controlsOf({ kind: "writable" }),
  );
  expect(editingBlockedReason({ kind: "writable" }, tags, NOW)).toBeNull();
});

it("stands every verb down while a tag undo or redo is in flight", () => {
  const step = { kind: "pending", write: "tags" } as const;

  expect(controlsOf({ kind: "writable" }, step)).toEqual(
    controlsOf({ kind: "writable" }, { kind: "pending", write: "color" }),
  );
  expect(editingBlockedReason({ kind: "writable" }, step, NOW)).toBe(
    editingBlockedReason(
      { kind: "writable" },
      { kind: "pending", write: "color" },
      NOW,
    ),
  );
});

function flags(...args: Parameters<typeof fieldEditorControls>) {
  const { readOnly, saveDisabled, manual } = fieldEditorControls(...args);
  return { readOnly, saveDisabled, manual };
}

it("shows the current save outcome and preserves a manual recovery action", () => {
  const draft: TextFieldDraft = {
    annotationKey: "PUPR5FG5",
    attachmentKey: "RGRPDF24",
    serverID: "fixture",
    baseline: "",
    text: "Research note",
    state: { kind: "editing" },
  };
  expect(
    flags(
      capabilityBlock({ kind: "authorization-required" }, NOW),
      { ...draft, manualSave: true, state: { kind: "pending" } },
      NOW,
    ),
  ).toEqual({
    readOnly: true,
    saveDisabled: true,
    manual: true,
  });
  expect(
    flags(
      capabilityBlock({ kind: "writable" }, NOW),
      {
        ...draft,
        manualSave: true,
        state: { kind: "failed", failure: { kind: "unknown-outcome" } },
      },
      NOW,
    ),
  ).toEqual({
    readOnly: false,
    saveDisabled: false,
    manual: true,
  });
  expect(
    flags(
      capabilityBlock({ kind: "read-only", reason: "zotero-unavailable" }, NOW),
      { ...draft, manualSave: true },
      NOW,
    ),
  ).toEqual({
    readOnly: true,
    saveDisabled: true,
    manual: true,
  });
  expect(
    flags(
      capabilityBlock({ kind: "writable" }, NOW),
      { ...draft, manualSave: true },
      NOW,
    ),
  ).toEqual({
    readOnly: false,
    saveDisabled: false,
    manual: true,
  });
});

describe("the held-draft panel", () => {
  const draft: TextFieldDraft = {
    annotationKey: "PUPR5FG5",
    attachmentKey: "RGRPDF24",
    serverID: "fixture",
    baseline: "",
    text: "Research note",
    state: { kind: "editing" },
  };
  const kinds = (capability: EditingCapability, held: TextFieldDraft) =>
    heldTextDraft("comment", held, {
      block: capabilityBlock(capability, NOW),
      now: NOW,
    })?.actions.map((action) => action.kind) ?? null;

  it("stays quiet where nothing is asked of the user", () => {
    expect(
      heldTextDraft("comment", null, {
        block: capabilityBlock({ kind: "writable" }, NOW),
        now: NOW,
      }),
    ).toBeNull();
    expect(
      heldTextDraft(
        "comment",
        { ...draft, text: "" },
        { block: capabilityBlock({ kind: "writable" }, NOW), now: NOW },
      ),
    ).toBeNull();
    expect(
      heldTextDraft(
        "comment",
        { ...draft, state: { kind: "pending" } },
        { block: capabilityBlock({ kind: "writable" }, NOW), now: NOW },
      ),
    ).toBeNull();
    expect(
      heldTextDraft(
        "comment",
        { ...draft, state: { kind: "conflict", fresh: "In Zotero" } },
        { block: capabilityBlock({ kind: "writable" }, NOW), now: NOW },
      ),
    ).toBeNull();
    expect(
      heldTextDraft("comment", draft, {
        block: capabilityBlock({ kind: "writable" }, NOW),
        now: NOW,
      }),
    ).toBeNull();
  });

  it("carries a way out of every state it announces", () => {
    expect(kinds({ kind: "writable" }, { ...draft, manualSave: true })).toEqual(
      ["save", "discard"],
    );
    expect(kinds({ kind: "authorization-required" }, draft)).toEqual([
      "save",
      "allow-editing",
      "discard",
    ]);
    expect(
      kinds({ kind: "read-only", reason: "zotero-unavailable" }, draft),
    ).toEqual(["save", "discard"]);
  });

  it("offers Discard where nothing else can act", () => {
    const held = heldTextDraft("comment", draft, {
      block: capabilityBlock(
        { kind: "read-only", reason: "zotero-unavailable" },
        NOW,
      ),
      now: NOW,
    });
    expect(held?.text).toBe("Research note");
    expect(
      held?.actions.map(({ kind, enabled, primary }) => ({
        kind,
        enabled,
        primary,
      })),
    ).toEqual([
      {
        kind: "save",
        enabled: false,
        primary: false,
      },
      {
        kind: "discard",
        enabled: true,
        primary: false,
      },
    ]);
  });
});

describe("the held tags panel", () => {
  const draft: TagDraft = {
    annotationKey: "PUPR5FG5",
    attachmentKey: "RGRPDF24",
    serverID: "fixture",
    baseline: ["review"],
    names: ["review", "figure"],
    state: { kind: "editing" },
    manualSave: true,
    held: true,
  };

  it("stays quiet while a session is open, a save is in flight, or nothing changed", () => {
    expect(
      heldTagDraft(
        capabilityBlock({ kind: "writable" }, NOW),
        { ...draft, held: false },
        NOW,
      ),
    ).toBeNull();
    expect(
      heldTagDraft(
        capabilityBlock({ kind: "writable" }, NOW),
        { ...draft, names: ["review"] },
        NOW,
      ),
    ).toBeNull();
    expect(
      heldTagDraft(
        capabilityBlock({ kind: "writable" }, NOW),
        { ...draft, state: { kind: "pending" } },
        NOW,
      ),
    ).toBeNull();
  });

  it("holds a refused tag save with Save tags off, Allow editing first and Discard", () => {
    const refused = heldTagDraft(
      capabilityBlock({ kind: "authorization-required" }, NOW),
      {
        ...draft,
        state: { kind: "failed", failure: { kind: "unauthorized" } },
      },
      NOW,
    );
    expect(refused?.names).toEqual(["review", "figure"]);
    expect(
      refused?.actions.map(({ kind, enabled, primary }) => ({
        kind,
        enabled,
        primary,
      })),
    ).toEqual([
      {
        kind: "save",
        enabled: false,
        primary: false,
      },
      {
        kind: "allow-editing",
        enabled: true,
        primary: true,
      },
      {
        kind: "discard",
        enabled: true,
        primary: false,
      },
    ]);
  });
});

describe("what a surface draws of an Annotation", () => {
  const record = { comment: "Saved note", tags: ["review", "figure"] };
  const tags: TagDraft = {
    annotationKey: "PUPR5FG5",
    attachmentKey: "RGRPDF24",
    serverID: "fixture",
    baseline: ["review"],
    names: ["review", "nlp"],
    state: { kind: "editing" },
  };
  const comment: TextFieldDraft = {
    annotationKey: "PUPR5FG5",
    attachmentKey: "RGRPDF24",
    serverID: "fixture",
    baseline: "",
    text: "Typed note",
    state: { kind: "editing" },
  };

  it("draws a draft's own value while it is edited, held, or failed", () => {
    expect(shownTagNames(record, tags)).toEqual(["review", "nlp"]);
    expect(shownComment(record, comment)).toBe("Typed note");
    const failure = { kind: "unreachable" } as const;
    expect(
      shownTagNames(record, { ...tags, state: { kind: "failed", failure } }),
    ).toEqual(["review", "nlp"]);
  });

  it("draws the record once a tag draft is saving, since it holds the proposal", () => {
    expect(
      shownTagNames(record, { ...tags, state: { kind: "pending" } }),
    ).toEqual(["review", "figure"]);
  });

  it("keeps a text draft's own value while it saves, so a submit sends what was typed", () => {
    expect(
      shownComment(record, { ...comment, state: { kind: "pending" } }),
    ).toBe("Typed note");
  });
});

describe("a verb over a group of cards", () => {
  it("names the Lock Reason of the first card whose lock refuses the verb", () => {
    const card = (lock: AnnotationRecord["lock"]) =>
      cardControls({
        blocks: annotationBlocks({
          annotation: { lock },
          capability: LIVE,
          now: NOW,
        }),
        mutation: IDLE,
        hasTags: false,
        type: "highlight",
      });
    const cards = [
      card(null),
      card({ reason: "delete-question" }),
      card({ reason: "another-user" }),
      card({ reason: "external" }),
    ];
    expect(groupControl(cards.map(({ color }) => color))).toEqual({
      disabled: false,
      blocked: cards[1]!.color.blocked,
    });
    expect(groupControl(cards.map((controls) => controls.delete))).toEqual({
      disabled: false,
      blocked: cards[2]!.delete.blocked,
    });
  });

  it("is refused while a write is in flight on any card of it", () => {
    const idle = controlsOf(LIVE).delete;
    const pending = controlsOf(LIVE, {
      kind: "pending",
      write: "color",
    }).delete;
    expect(groupControl([idle, pending])).toEqual({
      disabled: true,
      blocked: null,
    });
  });
});
