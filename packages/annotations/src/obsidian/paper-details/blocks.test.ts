import { expect, it } from "vitest";

import type { EditAccess } from "@zotlit/plugin-services/core/library-source/access.ts";
import type {
  LocalApiFailure,
  LocalApiState,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

import type { Writer } from "./blocks.ts";
import { wayBlocks } from "./blocks.ts";

import { wayChoices } from "#core/paper-details/model.ts";

const PROBING: LocalApiState = { kind: "probing" };
const down = (
  kind: "unreachable" | "local-api-disabled" | "incompatible-zotero",
) =>
  ({
    kind: "unavailable",
    failure: { kind } as LocalApiFailure,
  }) as LocalApiState;

const beside = (
  state: LocalApiState,
  { isReadOnly = false, hasCompanion = true } = {},
) => wayBlocks({ kind: "local", state, isReadOnly }, { state, hasCompanion });

it.each([
  {
    when: "nothing is wrong",
    blocks: beside(PROBING),
    lookup: null,
    write: null,
  },
  {
    when: "Zotero is closed",
    blocks: beside(down("unreachable")),
    lookup: "zotero-closed",
    write: "zotero-closed",
  },
  {
    when: "Zotero has no local write API",
    blocks: beside(down("incompatible-zotero")),
    lookup: null,
    write: "zotero-too-old",
  },
  {
    when: "the local API is off",
    blocks: beside(down("local-api-disabled")),
    lookup: null,
    write: "local-api-disabled",
  },
  {
    when: "the Companion is not installed",
    blocks: beside(PROBING, { hasCompanion: false }),
    lookup: "no-companion",
    write: null,
  },
  {
    when: "the library is read-only",
    blocks: beside(PROBING, { isReadOnly: true }),
    lookup: "read-only",
    write: "read-only",
  },
])("on a computer, when $when", ({ blocks, lookup, write }) => {
  expect(blocks).toEqual({
    recognize: lookup,
    identifier: lookup,
    existing: write,
    title: write,
  });
});

const online = (access: EditAccess): Writer => ({
  kind: "online",
  access,
  groupID: null,
});

it("on a phone, sends the two lookups to a computer and leaves the other two", () => {
  expect(wayBlocks(online({ kind: "unknown" }), null)).toEqual({
    recognize: "needs-computer",
    identifier: "needs-computer",
    existing: null,
    title: null,
  });
});

it.each([
  {
    when: "all ways can run",
    blocks: beside(PROBING),
    choices: {
      available: ["recognize", "identifier", "existing", "title"],
      blocked: [],
    },
  },
  {
    when: "a phone writes to zotero.org",
    blocks: wayBlocks(online({ kind: "unknown" }), null),
    choices: {
      available: ["title", "existing"],
      blocked: [{ block: "needs-computer", ways: ["identifier", "recognize"] }],
    },
  },
  {
    when: "Zotero is closed",
    blocks: beside(down("unreachable")),
    choices: {
      available: [],
      blocked: [
        {
          block: "zotero-closed",
          ways: ["title", "existing", "identifier", "recognize"],
        },
      ],
    },
  },
])("orders the ways when $when", ({ blocks, choices }) => {
  expect(wayChoices(blocks)).toEqual(choices);
});
