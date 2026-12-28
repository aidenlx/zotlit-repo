import { DateTime } from "effect";
import { expect, it } from "vitest";

import type { EditAccess } from "@zotlit/plugin-services/core/library-source/access.ts";
import type {
  LocalApiFailure,
  LocalApiState,
  WriteAuthorizationState,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

import type { EditingCapability } from "./capability.ts";
import {
  capabilityReason,
  editingCapabilityOf,
  editingOffered,
  onlineCapabilityOf,
} from "./capability.ts";

import { cooldownFailureOf } from "#__fixtures__/annotation-repository/capability.ts";
import { libraryStateOf } from "#core/reader-state/state.ts";

const NOW = DateTime.makeUnsafe("2026-09-16T15:52:21Z");

const SOURCE = {
  kind: "zotero-local-api",
  serverID: "XmplSrv00Id1",
} as const;

it("lets a session with a remembered authorization write, and asks otherwise", () => {
  expect(
    capabilityOf({ kind: "available", source: SOURCE, authorized: true }),
  ).toEqual({ kind: "writable" });
  expect(
    capabilityOf({ kind: "available", source: SOURCE, authorized: false }),
  ).toEqual({ kind: "authorization-required" });
});

it("says it is checking while no probe has answered", () => {
  expect(capabilityOf({ kind: "probing" })).toEqual({
    kind: "read-only",
    reason: "probing",
  });
});

it.each<[LocalApiFailure, string]>([
  [{ kind: "unreachable" }, "zotero-unavailable"],
  [{ kind: "unknown-outcome" }, "zotero-unavailable"],
  [{ kind: "local-api-disabled" }, "local-api-disabled"],
  [{ kind: "incompatible-zotero" }, "incompatible-zotero"],
  [{ kind: "server-changed" }, "server-changed"],
  [{ kind: "library-read-only" }, "library-read-only"],
  [{ kind: "invalid-response", issue: "server id absent" }, "invalid-response"],
  [{ kind: "conflict" }, "invalid-response"],
])("reads %o as read-only with its own reason", (failure, reason) => {
  expect(capabilityOf({ kind: "unavailable", failure })).toEqual({
    kind: "read-only",
    reason,
  });
});

it.each<LocalApiFailure>([
  { kind: "unauthorized" },
  { kind: "denied" },
  { kind: "not-confirmed" },
])("keeps authorization available after %o", (failure) => {
  expect(capabilityOf({ kind: "unavailable", failure })).toEqual({
    kind: "authorization-required",
  });
});

it("turns Zotero's cooldown into the instant it ends", () => {
  const failure: LocalApiFailure = cooldownFailureOf(97);

  expect(capabilityOf({ kind: "unavailable", failure })).toEqual({
    kind: "cooldown",
    retryAfter: DateTime.makeUnsafe("2026-09-16T15:53:58Z"),
  });
});

const NO_WRITES: WriteAuthorizationState = {
  authorizing: false,
  confirming: false,
  libraryReadOnly: false,
  cooldownUntil: null,
};

function capabilityOf(
  state: LocalApiState,
  writes: WriteAuthorizationState = NO_WRITES,
): EditingCapability {
  return editingCapabilityOf(state, writes, NOW);
}

it("says it is asking while a gesture stands at Zotero's dialog", () => {
  expect(
    capabilityOf(
      { kind: "available", source: SOURCE, authorized: false },
      { ...NO_WRITES, authorizing: true },
    ),
  ).toEqual({ kind: "authorizing", awaiting: "zotero" });
});

it("says it waits in Obsidian while the researcher confirms the grant", () => {
  expect(
    capabilityOf(
      { kind: "available", source: SOURCE, authorized: false },
      { ...NO_WRITES, authorizing: true, confirming: true },
    ),
  ).toEqual({ kind: "authorizing", awaiting: "obsidian" });
});

it("gives each wait of an authorization its own reason", () => {
  expect(capabilityReason({ kind: "authorizing", awaiting: "zotero" })).toBe(
    "authorizing:zotero",
  );
  expect(capabilityReason({ kind: "authorizing", awaiting: "obsidian" })).toBe(
    "authorizing:obsidian",
  );
});

it("reads a library Zotero refuses writes to as read-only, whatever else holds", () => {
  const libraryReadOnly = { ...NO_WRITES, libraryReadOnly: true };

  expect(
    capabilityOf(
      { kind: "available", source: SOURCE, authorized: true },
      { ...libraryReadOnly, authorizing: true },
    ),
  ).toEqual({ kind: "read-only", reason: "library-read-only" });
});

it("counts down Zotero's dialog cooldown only while it blocks the asking", () => {
  const cooldownUntil = DateTime.add(NOW, { seconds: 44 });
  const cooling = { ...NO_WRITES, cooldownUntil };

  expect(
    capabilityOf(
      { kind: "available", source: SOURCE, authorized: false },
      cooling,
    ),
  ).toEqual({ kind: "cooldown", retryAfter: cooldownUntil });
  expect(
    capabilityOf(
      { kind: "available", source: SOURCE, authorized: true },
      cooling,
    ),
  ).toEqual({ kind: "writable" });
  expect(
    capabilityOf(
      { kind: "available", source: SOURCE, authorized: false },
      { ...NO_WRITES, cooldownUntil: NOW },
    ),
  ).toEqual({ kind: "authorization-required" });
});

const ONLINE: Extract<EditAccess, { kind: "known" }> = {
  kind: "known",
  access: {
    userID: 42,
    library: { access: "no-permission", notes: true },
    groups: { 7: "edit", 8: "group-read-only" },
  },
};

it.each<{
  access: EditAccess;
  groupID: number | null;
  expected: EditingCapability;
  offered: boolean;
}>([
  {
    access: ONLINE,
    groupID: 7,
    expected: { kind: "writable" },
    offered: true,
  },
  {
    access: ONLINE,
    groupID: 8,
    expected: { kind: "read-only", reason: "group-read-only" },
    offered: false,
  },
  {
    access: { kind: "unknown" },
    groupID: null,
    expected: { kind: "writable" },
    offered: true,
  },
  {
    access: { kind: "blocked", problem: "Connect Zotero again." },
    groupID: 8,
    expected: { kind: "writable" },
    offered: true,
  },
  {
    access: {
      kind: "blocked",
      problem: "Connect Zotero again.",
      last: ONLINE.access,
    },
    groupID: 8,
    expected: { kind: "read-only", reason: "group-read-only" },
    offered: false,
  },
  {
    access: {
      kind: "blocked",
      problem: "Connect Zotero again.",
      last: ONLINE.access,
    },
    groupID: null,
    expected: { kind: "writable" },
    offered: true,
  },
])(
  "reads the access $access to the library $groupID of the online library as $expected",
  ({ access, groupID, expected, offered }) => {
    const capability = onlineCapabilityOf(access, groupID);
    expect(capability).toEqual(expected);
    expect(editingOffered(capability)).toBe(offered);
  },
);

it.each([
  {
    name: "Zotero gives no write access to My Library",
    access: ONLINE.access,
    groupID: null,
    kind: "no-write-access",
    remedy: "allow-editing",
  },
  {
    name: "the key does not reach the group",
    access: ONLINE.access,
    groupID: 9,
    kind: "group-lost",
    remedy: "allow-editing",
  },
  {
    name: "the key no longer reaches My Library",
    access: { ...ONLINE.access, library: null },
    groupID: null,
    kind: "my-library-lost",
    remedy: "reconnect",
  },
] as const)(
  "lets the user mark and says before the first mark that $name",
  ({ access, groupID, kind, remedy }) => {
    const capability = onlineCapabilityOf({ kind: "known", access }, groupID);
    expect(capability.kind).toBe("writable");
    expect(
      libraryStateOf({
        where: "online",
        capability,
        send: { kind: "ready" },
      }),
    ).toEqual({
      state: "needs-permission",
      severity: "action",
      reason: { where: "online", kind },
      remedy,
    });
  },
);
