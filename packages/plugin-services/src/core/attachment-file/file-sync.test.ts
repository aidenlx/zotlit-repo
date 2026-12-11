import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import type { AccountPlanState } from "@zotlit/obsidian-kit/account-plan.ts";

import type {
  FileSyncSource,
  FileSyncSourceId,
  LibraryKind,
  SourceResolution,
} from "./file-sync.ts";
import {
  defaultFileSyncSource,
  FILE_SYNC_SOURCES,
  fileSyncChoiceOf,
  resolveFileSource,
} from "./file-sync.ts";

interface Offered {
  readonly id: FileSyncSourceId;
}

const offer = (ids: readonly FileSyncSourceId[]): Offered[] =>
  ids.map((id) => ({ id }));

/** The answer as ids, so a row of the table reads as one line. */
const answer = (resolution: SourceResolution<Offered>): string =>
  resolution.kind === "source"
    ? resolution.fellBackFrom === null
      ? resolution.source.id
      : `${resolution.source.id}, fell back from ${resolution.fellBackFrom}`
    : resolution.kind === "unregistered"
      ? `unregistered ${resolution.source}`
      : "no-source";

type Row = readonly [
  library: LibraryKind,
  stored: FileSyncSourceId | null,
  offered: readonly FileSyncSourceId[],
  byDefault: FileSyncSourceId,
  reads: string,
];

const ALL = FILE_SYNC_SOURCES;
const CLOUD = ["zotlit-cloud"] as const;
const BOTH = ["zotero-storage", "zotlit-cloud"] as const;

const TABLE: readonly Row[] = [
  // A build that offers no source: a release build has no ZotLit Cloud.
  ["my-library", null, [], "zotlit-cloud", "no-source"],
  ["my-library", "zotlit-cloud", [], "zotlit-cloud", "no-source"],
  ["group", null, [], "zotlit-cloud", "no-source"],
  // ZotLit Cloud is the only source.
  ["my-library", null, CLOUD, "zotlit-cloud", "zotlit-cloud"],
  ["my-library", "zotlit-cloud", CLOUD, "zotlit-cloud", "zotlit-cloud"],
  [
    "my-library",
    "webdav",
    CLOUD,
    "zotlit-cloud",
    "zotlit-cloud, fell back from webdav",
  ],
  [
    "my-library",
    "zotero-storage",
    CLOUD,
    "zotlit-cloud",
    "zotlit-cloud, fell back from zotero-storage",
  ],
  ["group", null, CLOUD, "zotlit-cloud", "unregistered zotero-storage"],
  [
    "group",
    "zotlit-cloud",
    CLOUD,
    "zotlit-cloud",
    "unregistered zotero-storage",
  ],
  // Builds that offer more sources.
  ["my-library", null, BOTH, "zotlit-cloud", "zotlit-cloud"],
  ["my-library", "zotero-storage", BOTH, "zotlit-cloud", "zotero-storage"],
  [
    "my-library",
    "webdav",
    BOTH,
    "zotlit-cloud",
    "zotlit-cloud, fell back from webdav",
  ],
  ["my-library", "webdav", ALL, "zotlit-cloud", "webdav"],
  ["group", "webdav", ALL, "zotlit-cloud", "zotero-storage"],
  [
    "my-library",
    "webdav",
    ["zotero-storage"],
    "zotlit-cloud",
    "unregistered webdav",
  ],
  // With no ZotLit Cloud that can read, Zotero storage is the default.
  ["my-library", null, ["zotero-storage"], "zotero-storage", "zotero-storage"],
  [
    "my-library",
    "zotlit-cloud",
    ["zotero-storage"],
    "zotero-storage",
    "zotero-storage, fell back from zotlit-cloud",
  ],
  [
    "my-library",
    "webdav",
    ["zotero-storage"],
    "zotero-storage",
    "zotero-storage, fell back from webdav",
  ],
  ["my-library", null, BOTH, "zotero-storage", "zotero-storage"],
  ["my-library", "zotlit-cloud", BOTH, "zotero-storage", "zotlit-cloud"],
  ["group", null, ["zotero-storage"], "zotero-storage", "zotero-storage"],
];

it("answers the source for each library kind, choice and build", () => {
  expect(
    TABLE.map(([library, stored, ids, byDefault]) => [
      library,
      stored,
      ids,
      byDefault,
      answer(resolveFileSource(library, { stored, byDefault }, offer(ids))),
    ]),
  ).toEqual(TABLE);
});

const DEFAULTS: readonly (readonly [
  plan: AccountPlanState | null,
  reads: FileSyncSourceId,
])[] = [
  // A build with no ZotLit Cloud.
  [null, "zotero-storage"],
  ["signed-out", "zotero-storage"],
  ["none", "zotero-storage"],
  ["unknown", "zotlit-cloud"],
  ["active", "zotlit-cloud"],
];

it("reads My Library with no choice from ZotLit Cloud only when it can read for the account", () => {
  expect(DEFAULTS.map(([plan]) => [plan, defaultFileSyncSource(plan)])).toEqual(
    DEFAULTS,
  );
});

const subsets = <A>(items: readonly A[]): A[][] =>
  items.reduce<A[][]>(
    (all, item) => [...all, ...all.map((subset) => [...subset, item])],
    [[]],
  );

it("never answers a source that the build does not offer", () => {
  const answers = (["my-library", "group"] as const).flatMap((library) =>
    [null, ...ALL].flatMap((stored) =>
      subsets(ALL).flatMap((ids) =>
        ALL.map((byDefault) => {
          const offered = offer(ids);
          const resolution = resolveFileSource(
            library,
            { stored, byDefault },
            offered,
          );
          return {
            id: resolution.kind === "source" ? resolution.source.id : null,
            offered:
              resolution.kind !== "source" ||
              offered.includes(resolution.source),
          };
        }),
      ),
    ),
  );
  expect({
    outside: answers.filter(({ offered }) => !offered),
    ids: new Set(answers.flatMap(({ id }) => (id === null ? [] : [id]))),
  }).toEqual({ outside: [], ids: new Set(ALL) });
});

it("reads a choice from a device key, and no choice from any other value", () => {
  expect(
    [...ALL, null, undefined, "dropbox", 1, ["webdav"]].map((raw) =>
      fileSyncChoiceOf(raw),
    ),
  ).toEqual([...ALL, null, null, null, null, null]);
});

it.effect(
  "holds a source that needs three values, two of them secrets, in the shape of every source",
  () =>
    Effect.gen(function* () {
      interface SetupNeed {
        readonly kind: "setup";
        readonly missing: readonly {
          readonly value: string;
          readonly secret: boolean;
        }[];
      }
      const missing = [
        { value: "address", secret: false },
        { value: "user", secret: true },
        { value: "password", secret: true },
      ];
      const webdav: FileSyncSource<SetupNeed> = {
        id: "webdav",
        shape: "whole",
        need: Effect.succeed({ kind: "setup", missing }),
        locate: () =>
          Effect.succeed({
            kind: "unavailable",
            reason: { kind: "not-in-source" },
          }),
      };
      const need = yield* webdav.need;
      expect(need).toEqual({ kind: "setup", missing });
    }),
);
