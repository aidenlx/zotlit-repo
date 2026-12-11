import { expect, it } from "@effect/vitest";

import type {
  FileSyncSourceId,
  LibraryKind,
  SourceResolution,
} from "./file-sync.ts";
import {
  FILE_SYNC_SOURCES,
  fileSyncChoiceOf,
  resolveFileSource,
} from "./file-sync.ts";

interface Offered {
  readonly id: FileSyncSourceId;
}

const offer = (ids: readonly FileSyncSourceId[]): Offered[] =>
  ids.map((id) => ({ id }));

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
const RELEASE = ["zotero-storage", "webdav"] as const;

const DEFAULTS: readonly Row[] = [
  ["my-library", null, [], "no-source"],
  ["my-library", null, CLOUD, "zotlit-cloud"],
  ["my-library", null, BOTH, "zotlit-cloud"],
  ["my-library", null, ALL, "zotlit-cloud"],
  ["my-library", null, ["zotero-storage"], "zotero-storage"],
  ["my-library", null, RELEASE, "zotero-storage"],
  ["my-library", null, ["webdav"], "unregistered zotero-storage"],
];

it("reads My Library with no choice from ZotLit Cloud on a build that offers it, and from Zotero storage on one that does not", () => {
  expect(
    DEFAULTS.map(([library, stored, ids]) => [
      library,
      stored,
      ids,
      answer(resolveFileSource(library, stored, offer(ids))),
    ]),
  ).toEqual(DEFAULTS);
});

const TABLE: readonly Row[] = [
  ["my-library", "zotlit-cloud", [], "no-source"],
  ["group", null, [], "no-source"],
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
  ["my-library", "zotero-storage", BOTH, "zotero-storage"],
  ["my-library", "zotlit-cloud", BOTH, "zotlit-cloud"],
  ["my-library", "webdav", BOTH, "zotlit-cloud, fell back from webdav"],
  ["my-library", "webdav", ALL, "webdav"],
  ["my-library", "zotero-storage", ALL, "zotero-storage"],
  ["group", null, ALL, "zotero-storage"],
  ["group", "webdav", ALL, "zotero-storage"],
  ["my-library", "webdav", RELEASE, "webdav"],
  [
    "my-library",
    "zotlit-cloud",
    ["zotero-storage"],
    "zotero-storage, fell back from zotlit-cloud",
  ],
  [
    "my-library",
    "webdav",
    ["zotero-storage"],
    "zotero-storage, fell back from webdav",
  ],
  ["group", null, ["zotero-storage"], "zotero-storage"],
];

it("answers the stored choice of My Library, and Zotero storage for a group library", () => {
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

it("answers a source for each library and stored choice on a build that offers Zotero storage", () => {
  const unanswered = (["my-library", "group"] as const).flatMap((library) =>
    [null, ...ALL].flatMap((stored) =>
      subsets(ALL)
        .filter((ids) => ids.includes("zotero-storage"))
        .flatMap((ids) => {
          const { kind } = resolveFileSource(library, stored, offer(ids));
          return kind === "source" ? [] : [{ library, stored, ids, kind }];
        }),
    ),
  );
  expect(unanswered).toEqual([]);
});

it("reads a choice from a device key, and no choice from any other value", () => {
  expect(
    [...ALL, null, undefined, "dropbox", 1, ["webdav"]].map((raw) =>
      fileSyncChoiceOf(raw),
    ),
  ).toEqual([...ALL, null, null, null, null, null]);
});
