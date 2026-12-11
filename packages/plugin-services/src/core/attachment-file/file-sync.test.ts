import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import type {
  FileSyncSource,
  FileSyncSourceId,
  LibraryKind,
  SourceResolution,
} from "./file-sync.ts";
import {
  DEFAULT_FILE_SYNC_SOURCE,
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
  reads: string,
];

const ALL = FILE_SYNC_SOURCES;
const CLOUD = ["zotlit-cloud"] as const;
const BOTH = ["zotero-storage", "zotlit-cloud"] as const;

const TABLE: readonly Row[] = [
  // A build that offers no source: a release build has no ZotLit Cloud.
  ["my-library", null, [], "no-source"],
  ["my-library", "zotlit-cloud", [], "no-source"],
  ["group", null, [], "no-source"],
  // ZotLit Cloud is the only source.
  ["my-library", null, CLOUD, "zotlit-cloud"],
  ["my-library", "zotlit-cloud", CLOUD, "zotlit-cloud"],
  ["my-library", "webdav", CLOUD, "zotlit-cloud, fell back from webdav"],
  [
    "my-library",
    "zotero-storage",
    CLOUD,
    "zotlit-cloud, fell back from zotero-storage",
  ],
  ["group", null, CLOUD, "unregistered zotero-storage"],
  ["group", "zotlit-cloud", CLOUD, "unregistered zotero-storage"],
  // Builds that offer more sources.
  ["my-library", null, BOTH, "zotlit-cloud"],
  ["my-library", "zotero-storage", BOTH, "zotero-storage"],
  ["my-library", "webdav", BOTH, "zotlit-cloud, fell back from webdav"],
  ["my-library", "webdav", ALL, "webdav"],
  ["group", "webdav", ALL, "zotero-storage"],
  ["my-library", "webdav", ["zotero-storage"], "unregistered webdav"],
];

it("answers the source for each library kind, choice and build", () => {
  expect(
    TABLE.map(([library, stored, ids]) => [
      library,
      stored,
      ids,
      answer(resolveFileSource(library, stored, offer(ids))),
    ]),
  ).toEqual(TABLE);
});

const subsets = <A>(items: readonly A[]): A[][] =>
  items.reduce<A[][]>(
    (all, item) => [...all, ...all.map((subset) => [...subset, item])],
    [[]],
  );

it("never answers a source that the build does not offer", () => {
  const answers = (["my-library", "group"] as const).flatMap((library) =>
    [null, ...ALL].flatMap((stored) =>
      subsets(ALL).map((ids) => {
        const offered = offer(ids);
        const resolution = resolveFileSource(library, stored, offered);
        return {
          id: resolution.kind === "source" ? resolution.source.id : null,
          offered:
            resolution.kind !== "source" || offered.includes(resolution.source),
        };
      }),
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
  expect(DEFAULT_FILE_SYNC_SOURCE).toBe("zotlit-cloud");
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
