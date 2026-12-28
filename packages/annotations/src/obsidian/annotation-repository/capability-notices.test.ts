import { DateTime } from "effect";
import { describe, expect, it } from "vitest";

import { anyOf } from "@zotlit/shared/__fixtures__/matchers";

import { editingCapabilityCopy } from "./capability-copy.ts";
import {
  allowEditingNotice,
  CapabilityNoticeLedger,
} from "./capability-notices.ts";
import type { EditingCapability } from "./capability.ts";
import { capabilityOfFailure } from "./capability.ts";

import { cooldownFailureOf } from "#__fixtures__/annotation-repository/capability.ts";

const ATTACHMENT = "ABCD2345";
const OTHER_ATTACHMENT = "WXYZ6789";
const LIBRARY = "users/0";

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

function readOnlyLines(
  reason: Extract<EditingCapability, { kind: "read-only" }>["reason"],
  now: DateTime.Utc,
): string[] {
  const { label, detail } = copyOf({ kind: "read-only", reason }, now);
  return detail === null ? [label] : [label, detail];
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

  expect(notice).toMatchObject({ sticky: false, action: null });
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

describe("a blocked keyboard gesture", () => {
  it("says why once per reason per Attachment per capability episode", () => {
    const time = clock();
    const ledger = new CapabilityNoticeLedger(time.read);
    const { label, detail } = copyOf(CLOSED, time.instant);

    const first = ledger.blockedGesture(ATTACHMENT, CLOSED);
    expect(first).toEqual({
      title: label,
      lines: [detail],
      sticky: false,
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

describe("a write Zotero refused", () => {
  it("rolls back with one sticky notice for the requests ZotLit should not send", () => {
    const time = clock();
    const ledger = new CapabilityNoticeLedger(time.read);

    const invalid = ledger.writeRefused(
      { kind: "invalid-response", issue: "400 Invalid JSON" },
      LIBRARY,
    );
    const unsupported = ledger.writeRefused(
      { kind: "incompatible-zotero" },
      LIBRARY,
    );

    expect(invalid).toMatchObject({ sticky: true });
    expect(unsupported).toMatchObject({ sticky: true });
    expect(invalid).not.toHaveProperty("durationMs");
    expect(unsupported).not.toHaveProperty("durationMs");
    expect(invalid?.lines).toEqual(
      readOnlyLines("invalid-response", time.instant),
    );
    expect(unsupported?.lines).toEqual(
      readOnlyLines("incompatible-zotero", time.instant),
    );
    expect(invalid?.title).toBe(unsupported?.title);
  });

  it("says a read-only library once while that refusal stands, per library", () => {
    const ledger = new CapabilityNoticeLedger(clock().read);
    const refusal = { kind: "library-read-only" } as const;

    expect(ledger.writeRefused(refusal, LIBRARY)).not.toBeNull();
    expect(ledger.writeRefused(refusal, LIBRARY)).toBeNull();
    expect(ledger.writeRefused(refusal, "groups/4711")).not.toBeNull();
    expect(ledger.writeRefused(refusal, "groups/4711")).toBeNull();

    ledger.writeRefusalsRetired();
    expect(ledger.writeRefused(refusal, LIBRARY)).not.toBeNull();
    expect(ledger.writeRefused(refusal, "groups/4711")).not.toBeNull();
  });

  it("leaves the refusals the write path answers itself alone", () => {
    const ledger = new CapabilityNoticeLedger(clock().read);
    const answered = [
      { kind: "unauthorized" },
      { kind: "denied" },
      { kind: "not-confirmed" },
      { kind: "conflict" },
      { kind: "unreachable" },
      { kind: "local-api-disabled" },
      { kind: "unknown-outcome" },
      { kind: "server-changed" },
      cooldownFailureOf(60),
    ] as const;

    expect(
      answered.map((failure) => ledger.writeRefused(failure, LIBRARY)),
    ).toEqual(answered.map(() => null));
  });
});

describe("a Zotero database swapped under the port", () => {
  it("says one notice per database, whatever found the change", () => {
    const time = clock();
    const ledger = new CapabilityNoticeLedger(time.read);

    const first = ledger.serverChanged("A1B2C3D4E5F6");
    expect(first?.lines).toEqual(readOnlyLines("server-changed", time.instant));
    expect(first).toMatchObject({ sticky: false });

    expect(ledger.serverChanged("A1B2C3D4E5F6")).toBeNull();
    expect(ledger.serverChanged("A1B2C3D4E5F6")).toBeNull();

    ledger.refresh(everyAttachmentIs(ledger, WRITABLE));
    expect(ledger.serverChanged("A1B2C3D4E5F6")).toBeNull();

    expect(ledger.serverChanged("F6E5D4C3B2A1")).not.toBeNull();
    expect(ledger.serverChanged("F6E5D4C3B2A1")).toBeNull();
    expect(ledger.serverChanged("A1B2C3D4E5F6")).not.toBeNull();
  });
});

describe("a Write Conflict the user cannot see", () => {
  it("speaks again once that conflict is over, and for another Annotation", () => {
    const time = clock();
    const ledger = new CapabilityNoticeLedger(time.read);
    ledger.conflictOffScreen("PUPR5FG5");

    expect(ledger.conflictOffScreen("C94NJNYG")).not.toBeNull();

    ledger.conflictResolved("PUPR5FG5");
    expect(ledger.conflictOffScreen("PUPR5FG5")).not.toBeNull();
  });
});
