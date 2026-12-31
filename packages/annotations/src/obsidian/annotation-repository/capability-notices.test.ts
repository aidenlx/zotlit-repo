import { DateTime } from "effect";
import { describe, expect, it } from "vitest";

import { anyOf } from "@zotlit/shared/__fixtures__/matchers";

import { editingCapabilityCopy } from "./capability-copy.ts";
import {
  accessNotice,
  allowEditingNotice,
  CapabilityNoticeLedger,
  onlineAccessNotice,
} from "./capability-notices.ts";
import type { EditingCapability } from "./capability.ts";
import { capabilityOfFailure } from "./capability.ts";

import { cooldownFailureOf } from "#__fixtures__/annotation-repository/capability.ts";
import { refusalText } from "#obsidian/annot-view/card-conflict.ts";

const ATTACHMENT = "ABCD2345";
const OTHER_ATTACHMENT = "WXYZ6789";

const WRITABLE = { kind: "writable" } as const;
const CLOSED = { kind: "read-only", reason: "zotero-unavailable" } as const;
const NEEDS_AUTH = { kind: "authorization-required" } as const;

function clock(start = "2026-09-17T10:00:00Z") {
  let now = DateTime.makeUnsafe(start);
  return {
    read: () => now,
    advance: (seconds: number) => {
      now = DateTime.add(now, { seconds });
    },
    get instant() {
      return now;
    },
  };
}

function copyOf(capability: EditingCapability, now: DateTime.Utc) {
  const { label, detail } = editingCapabilityCopy(capability, now);
  return { label, detail };
}

function everyAttachmentIs(
  ledger: CapabilityNoticeLedger,
  capability: EditingCapability,
) {
  return new Map(
    ledger.openEpisodes().map((attachmentKey) => [attachmentKey, capability]),
  );
}

it("gives a remembered grant a brief success notice", () => {
  const notice = allowEditingNotice({ value: undefined }, clock().instant);

  expect(notice).toMatchObject({ action: null });
  expect(notice?.durationMs).toBe(3000);
});

it("tells how long Zotero lets no one ask for permission", () => {
  const { instant } = clock();
  const failure = cooldownFailureOf(60);
  const { label, detail } = copyOf(
    capabilityOfFailure(failure, instant),
    instant,
  );
  expect(allowEditingNotice({ failure }, instant)).toMatchObject({
    title: label,
    lines: [detail],
  });
});

it("tells why the group that needs edit access is still closed", () => {
  const settled = {
    kind: "known",
    access: {
      userID: 42,
      library: { access: "edit", notes: true },
      groups: { 8: "edit" },
    },
  } as const;
  expect(onlineAccessNotice(settled, { groupID: 7 }).lines).toEqual([
    refusalText({ kind: "group-lost" }),
  ]);
  const given = onlineAccessNotice(settled, { groupID: 8 });
  expect(given).toEqual({
    ...onlineAccessNotice(settled),
    asked: { groupID: 8 },
  });
  expect(given.action).toBeNull();
});

it("asks for the group of the refused change, first and from the answer", () => {
  const first = accessNotice({
    reason: refusalText({ kind: "group-lost" }),
    action: "Connect",
    annotationKey: "PUPR5FG5g7",
  });
  expect(first.asked).toMatchObject({ groupID: 7 });

  const answer = onlineAccessNotice(
    {
      kind: "known",
      access: {
        userID: 42,
        library: { access: "edit", notes: true },
        groups: {},
      },
    },
    first.asked,
  );
  expect(answer.action).not.toBeNull();
  expect(answer.asked).toMatchObject({ groupID: 7 });
});

describe("a blocked keyboard gesture", () => {
  it("says why once per reason per Attachment per capability episode", () => {
    const time = clock();
    const ledger = new CapabilityNoticeLedger(time.read);
    const { label, detail } = copyOf(CLOSED, time.instant);

    const first = ledger.blockedGesture(ATTACHMENT, CLOSED);
    expect(first).toEqual({
      title: label,
      lines: [detail],
      action: anyOf(String),
    });

    time.advance(600);
    expect(ledger.blockedGesture(ATTACHMENT, CLOSED)).toBeNull();
    expect(ledger.blockedGesture(ATTACHMENT, CLOSED)).toBeNull();

    expect(ledger.blockedGesture(OTHER_ATTACHMENT, CLOSED)).not.toBeNull();

    const needsAuth = copyOf(NEEDS_AUTH, time.instant);
    expect(ledger.blockedGesture(ATTACHMENT, NEEDS_AUTH)).toMatchObject({
      title: needsAuth.label,
      lines: [needsAuth.detail],
    });
    expect(ledger.blockedGesture(ATTACHMENT, NEEDS_AUTH)).toBeNull();
  });

  it("closes the episode when editing works again, and speaks on the next one", () => {
    const time = clock();
    const ledger = new CapabilityNoticeLedger(time.read);

    expect(ledger.blockedGesture(ATTACHMENT, CLOSED)).not.toBeNull();
    expect(ledger.blockedGesture(ATTACHMENT, CLOSED)).toBeNull();

    ledger.refresh(everyAttachmentIs(ledger, WRITABLE));
    expect(ledger.blockedGesture(ATTACHMENT, CLOSED)).not.toBeNull();

    expect(ledger.blockedGesture(ATTACHMENT, WRITABLE)).toBeNull();
    expect(ledger.blockedGesture(ATTACHMENT, CLOSED)).not.toBeNull();
  });
});

it("offers no settings for a group that lets this user edit nothing", () => {
  const ledger = new CapabilityNoticeLedger(clock().read);

  expect(
    ledger.blockedGesture(ATTACHMENT, {
      kind: "read-only",
      reason: "group-read-only",
    }),
  ).toMatchObject({ action: null });
});

describe("a Write Conflict the user cannot see", () => {
  it("speaks again once that conflict is over, and for another Annotation", () => {
    const time = clock();
    const ledger = new CapabilityNoticeLedger(time.read);
    ledger.conflictOffScreen("PUPR5FG5");

    expect(ledger.conflictOffScreen("C94NJNYG")).toBe(true);

    ledger.conflictResolved("PUPR5FG5");
    expect(ledger.conflictOffScreen("PUPR5FG5")).toBe(true);
  });
});
