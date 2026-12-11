import { isSingleFieldCreator } from "@zotlit/zotero-api";
import type { Creator as WebApiCreator } from "@zotlit/zotero-api";

import type { FakeLibrary, FakeZoteroApi } from "./fake-zotero-api.ts";
import type {
  AccountShape,
  GeneratedAccount,
  GeneratedLibrary,
  GroupShape,
  LibraryShape,
  Random,
} from "./workload-library.ts";
import {
  annotationItem,
  eligibleTopItems,
  itemWithChildren,
  keyMaker,
  noteHtml,
  seededRandom,
  storedFile,
} from "./workload-library.ts";

export const PROFILE_NAMES = [
  "small",
  "typical",
  "large",
  "very-large",
  "humanities",
  "biomedical",
  "annotation-heavy",
  "collector",
  "group-heavy",
] as const;

export type ProfileName = (typeof PROFILE_NAMES)[number];

export const CHANGE_SET_NAMES = [
  "no-change",
  "scattered-edits",
  "bulk-tag",
  "tag-rename",
  "collection-move",
  "collection-delete",
  "bulk-delete",
  "trash",
  "import",
  "small-import",
  "reading-session",
  "creator-fix",
  "one-group",
  "edited-during-download",
] as const;

export type ChangeSetName = (typeof CHANGE_SET_NAMES)[number];

export interface WorkloadProfile {
  readonly name: ProfileName;
  readonly description: string;
  readonly optIn: boolean;
  readonly account: (scale: number) => AccountShape;
  readonly changes: readonly ChangeSetName[];
}

const at = (count: number, scale: number, least = 1) =>
  Math.max(least, Math.round(count * scale));

export function mixedShape(items: number): LibraryShape {
  return {
    items,
    itemTypes: [
      ["journalArticle", 50],
      ["book", 9],
      ["bookSection", 9],
      ["conferencePaper", 6],
      ["webpage", 5],
      ["report", 4],
      ["preprint", 4],
      ["thesis", 3],
      ["newspaperArticle", 2],
      ["magazineArticle", 2],
      ["document", 2],
      ["presentation", 1],
      ["dataset", 1],
      ["blogPost", 1],
      ["manuscript", 1],
    ],
    creators: {
      median: 2.5,
      spread: 0.7,
      teamShare: 0.01,
      teamSize: [50, 400],
      people: Math.max(20, Math.round(items * 1.2)),
      institutionShare: 0.02,
    },
    tags: {
      vocabulary: Math.max(30, Math.round(items * 0.3)),
      median: 3,
      zipf: 1.1,
      automaticShare: 0.4,
    },
    abstractShare: 0.6,
    abstractWords: [80, 400],
    extraShare: 0.3,
    nonLatinShare: 0.06,
    notes: { perItem: 0.25, paragraphs: [1, 12], standalone: 0.03 },
    attachments: {
      perItem: 0.9,
      kinds: [
        ["pdf", 70],
        ["snapshot", 15],
        ["link", 8],
        ["linkedFile", 5],
        ["epub", 2],
      ],
    },
    annotations: {
      annotatedShare: 0.25,
      median: 12,
      spread: 1,
      max: 1500,
      kinds: [
        ["highlight", 62],
        ["underline", 12],
        ["note", 10],
        ["image", 8],
        ["ink", 5],
        ["text", 3],
      ],
      inkPoints: [40, 1500],
    },
    collections: {
      count: Math.max(5, Math.round(items * 0.02)),
      depth: 4,
      perItem: [1, 3],
      unfiledShare: 0.25,
      trashShare: 0.01,
    },
    relationShare: 0.03,
    trashShare: 0.02,
  };
}

function group(shape: LibraryShape, name: string, members: number): GroupShape {
  return { ...shape, name, members };
}

function mixedAccount(items: number): AccountShape {
  return {
    user: mixedShape(items),
    groups: [
      group(
        mixedShape(Math.max(5, Math.round(items * 0.1))),
        "Lab reading list",
        6,
      ),
      group(
        mixedShape(Math.max(3, Math.round(items * 0.03))),
        "Co-authored review",
        3,
      ),
    ],
  };
}

const ALL: readonly ChangeSetName[] = CHANGE_SET_NAMES;

function humanities(items: number): LibraryShape {
  const mixed = mixedShape(items);
  return {
    ...mixed,
    itemTypes: [
      ["book", 30],
      ["bookSection", 25],
      ["journalArticle", 22],
      ["manuscript", 5],
      ["thesis", 4],
      ["letter", 4],
      ["document", 3],
      ["newspaperArticle", 3],
      ["encyclopediaArticle", 2],
      ["artwork", 1],
      ["map", 1],
    ],
    creators: {
      ...mixed.creators,
      median: 1.3,
      spread: 0.5,
      teamShare: 0,
      people: Math.max(20, items),
    },
    tags: {
      vocabulary: Math.max(30, Math.round(items * 0.2)),
      median: 2,
      zipf: 1.05,
      automaticShare: 0.1,
    },
    abstractShare: 0.3,
    extraShare: 0.4,
    nonLatinShare: 0.25,
    notes: { perItem: 1.6, paragraphs: [3, 40], standalone: 0.15 },
    attachments: {
      perItem: 0.6,
      kinds: [
        ["pdf", 60],
        ["linkedFile", 20],
        ["link", 10],
        ["snapshot", 5],
        ["epub", 5],
      ],
    },
    annotations: { ...mixed.annotations, annotatedShare: 0.35, median: 25 },
    collections: {
      ...mixed.collections,
      count: Math.max(5, Math.round(items * 0.04)),
      depth: 5,
      perItem: [1, 4],
    },
  };
}

function biomedical(items: number): LibraryShape {
  const mixed = mixedShape(items);
  return {
    ...mixed,
    itemTypes: [
      ["journalArticle", 92],
      ["preprint", 4],
      ["report", 2],
      ["conferencePaper", 1],
      ["book", 1],
    ],
    creators: {
      median: 6,
      spread: 0.6,
      teamShare: 0.03,
      teamSize: [80, 600],
      people: Math.max(50, items * 4),
      institutionShare: 0.03,
    },
    tags: {
      vocabulary: Math.max(100, items * 2),
      median: 12,
      zipf: 1,
      automaticShare: 0.85,
    },
    abstractShare: 0.95,
    abstractWords: [200, 400],
    extraShare: 0.5,
    nonLatinShare: 0.02,
    notes: { perItem: 0.1, paragraphs: [1, 6], standalone: 0.01 },
    attachments: {
      perItem: 1.1,
      kinds: [
        ["pdf", 85],
        ["snapshot", 10],
        ["link", 5],
      ],
    },
    annotations: { ...mixed.annotations, annotatedShare: 0.15, median: 8 },
    collections: {
      ...mixed.collections,
      count: Math.max(5, Math.round(items * 0.01)),
      depth: 3,
    },
  };
}

function annotationHeavy(items: number): LibraryShape {
  const mixed = mixedShape(items);
  return {
    ...mixed,
    attachments: {
      perItem: 1.4,
      kinds: [
        ["pdf", 90],
        ["epub", 10],
      ],
    },
    annotations: {
      annotatedShare: 0.9,
      median: 50,
      spread: 1,
      max: 1500,
      kinds: [
        ["highlight", 50],
        ["underline", 15],
        ["note", 12],
        ["image", 10],
        ["ink", 10],
        ["text", 3],
      ],
      inkPoints: [100, 3000],
    },
    notes: { perItem: 0.8, paragraphs: [2, 20], standalone: 0.05 },
    collections: {
      ...mixed.collections,
      count: Math.max(3, Math.round(items * 0.04)),
    },
  };
}

function collector(items: number): LibraryShape {
  const mixed = mixedShape(items);
  return {
    ...mixed,
    collections: {
      count: Math.max(10, Math.round(items * 0.375)),
      depth: 8,
      perItem: [1, 6],
      unfiledShare: 0.05,
      trashShare: 0.03,
    },
    attachments: { ...mixed.attachments, perItem: 0.8 },
    annotations: { ...mixed.annotations, annotatedShare: 0.05 },
    trashShare: 0.05,
  };
}

export const PROFILES: Readonly<Record<ProfileName, WorkloadProfile>> = {
  small: {
    name: "small",
    description:
      "A new user: 500 items of the mixed shape and two small groups.",
    optIn: false,
    account: (scale) => mixedAccount(at(500, scale, 10)),
    changes: ALL,
  },
  typical: {
    name: "typical",
    description:
      "A working researcher: 5,000 items of the mixed shape and two groups.",
    optIn: false,
    account: (scale) => mixedAccount(at(5000, scale, 10)),
    changes: ALL,
  },
  large: {
    name: "large",
    description:
      "A long career: 50,000 items of the mixed shape and two groups.",
    optIn: false,
    account: (scale) => mixedAccount(at(50_000, scale, 10)),
    changes: ALL,
  },
  "very-large": {
    name: "very-large",
    description:
      "A lab archive: 200,000 items of the mixed shape and two groups.",
    optIn: true,
    account: (scale) => mixedAccount(at(200_000, scale, 10)),
    changes: ALL,
  },
  humanities: {
    name: "humanities",
    description:
      "3,000 items, mostly books and sections, many long notes, a quarter in non-Latin scripts, one reading group.",
    optIn: false,
    account: (scale) => ({
      user: humanities(at(3000, scale, 10)),
      groups: [group(humanities(at(300, scale, 3)), "Reading group", 4)],
    }),
    changes: [
      "no-change",
      "small-import",
      "scattered-edits",
      "import",
      "creator-fix",
      "trash",
      "bulk-delete",
      "reading-session",
    ],
  },
  biomedical: {
    name: "biomedical",
    description:
      "6,000 journal articles with long author lists, teams of hundreds, 12 tags each from a vocabulary of 12,000, mostly automatic.",
    optIn: false,
    account: (scale) => ({
      user: biomedical(at(6000, scale, 10)),
      groups: [group(biomedical(at(1500, scale, 3)), "Lab", 10)],
    }),
    changes: [
      "no-change",
      "small-import",
      "scattered-edits",
      "bulk-tag",
      "tag-rename",
      "creator-fix",
      "import",
    ],
  },
  "annotation-heavy": {
    name: "annotation-heavy",
    description:
      "400 items with 1.4 PDFs each and about 40,000 annotations, up to 1,500 on one PDF, with ink and image annotations.",
    optIn: false,
    account: (scale) => ({
      user: annotationHeavy(at(400, scale, 8)),
      groups: [],
    }),
    changes: [
      "no-change",
      "small-import",
      "reading-session",
      "tag-rename",
      "bulk-delete",
      "trash",
      "edited-during-download",
    ],
  },
  collector: {
    name: "collector",
    description:
      "4,000 items in 1,500 collections nested 8 deep, each item in 1 to 6 collections.",
    optIn: false,
    account: (scale) => ({ user: collector(at(4000, scale, 10)), groups: [] }),
    changes: [
      "no-change",
      "small-import",
      "collection-move",
      "collection-delete",
      "bulk-tag",
      "scattered-edits",
      "trash",
    ],
  },
  "group-heavy": {
    name: "group-heavy",
    description:
      "2,000 personal items and 5 groups of 4,000, 1,500, 600, 250 and 80 items.",
    optIn: false,
    account: (scale) => ({
      user: mixedShape(at(2000, scale, 10)),
      groups: [
        group(mixedShape(at(4000, scale, 5)), "Department library", 12),
        group(mixedShape(at(1500, scale, 4)), "Project", 8),
        group(mixedShape(at(600, scale, 3)), "Seminar", 5),
        group(mixedShape(at(250, scale, 2)), "Co-authors", 3),
        group(mixedShape(at(80, scale, 2)), "Archive", 2),
      ],
    }),
    changes: [
      "no-change",
      "small-import",
      "one-group",
      "scattered-edits",
      "import",
      "bulk-delete",
      "trash",
    ],
  },
};

export interface LibrarySnapshot {
  readonly restore: () => void;
}

function snapshotLibrary(library: FakeLibrary) {
  const items = [...library.items].map(
    ([key, stored]) => [key, { ...stored }] as const,
  );
  const collections = [...library.collections].map(
    ([key, stored]) => [key, { ...stored }] as const,
  );
  const settings = [...library.settings].map(
    ([key, setting]) => [key, { ...setting }] as const,
  );
  const { version } = library;
  const deletions = [...library.deletions];
  return () => {
    library.items.clear();
    for (const [key, stored] of items) library.items.set(key, { ...stored });
    library.collections.clear();
    for (const [key, stored] of collections)
      library.collections.set(key, { ...stored });
    library.settings.clear();
    for (const [key, setting] of settings)
      library.settings.set(key, { ...setting });
    library.version = version;
    library.deletions.splice(0, library.deletions.length, ...deletions);
  };
}

export function snapshotApi(api: FakeZoteroApi): LibrarySnapshot {
  const groups = [...api.groups];
  const libraries = [api.user, ...api.groups.values()].map(snapshotLibrary);
  return {
    restore: () => {
      api.groups.clear();
      for (const [id, library] of groups) api.groups.set(id, library);
      for (const restore of libraries) restore();
      api.clearRequests();
    },
  };
}

export interface ChangeContext {
  readonly api: FakeZoteroApi;
  readonly account: GeneratedAccount;
  readonly random: Random;
}

export type Frequency = "common" | "occasional" | "rare";

export const FREQUENCIES: readonly Frequency[] = [
  "common",
  "occasional",
  "rare",
];

export interface ChangeSet {
  readonly name: ChangeSetName;
  readonly frequency: Frequency;
  readonly size: (account: AccountShape) => number | null;
  readonly describe: (size: number | null) => string;
  readonly apply: (context: ChangeContext) => void;
}

function sampleAll<T>(
  random: Random,
  values: readonly T[],
  count: number,
): T[] {
  if (values.length < count)
    throw new Error(
      `The change set needs ${count} objects and the library has ${values.length}`,
    );
  return sample(random, values, count);
}

const largestGroup = (account: { readonly groups: readonly LibraryShape[] }) =>
  account.groups.reduce<{ index: number; shape: LibraryShape } | null>(
    (best, shape, index) =>
      best && best.shape.items >= shape.items ? best : { index, shape },
    null,
  );

const count = (value: number) => value.toLocaleString("en-US");

const REGULAR_EXCLUDED = new Set(["note", "attachment", "annotation"]);

const isTrashed = (data: { readonly deleted?: boolean | 0 | 1 }) =>
  data.deleted === true || data.deleted === 1;

const isParentKey = (parent: string | false | undefined): parent is string =>
  typeof parent === "string" && parent !== "";

function topItems(library: FakeLibrary, { trashed = false } = {}): string[] {
  const keys: string[] = [];
  for (const [key, stored] of library.items) {
    const { data } = stored;
    if (isParentKey(data.parentItem) || REGULAR_EXCLUDED.has(data.itemType))
      continue;
    if (isTrashed(data) !== trashed) continue;
    keys.push(key);
  }
  return keys;
}

function sample<T>(random: Random, values: readonly T[], count: number): T[] {
  const copy = [...values];
  const wanted = Math.min(count, copy.length);
  for (let index = 0; index < wanted; index++) {
    const swap = index + random.int(copy.length - index);
    [copy[index], copy[swap]] = [copy[swap]!, copy[index]!];
  }
  return copy.slice(0, wanted);
}

const capped = (items: number, nominal: number, fraction: number) =>
  Math.max(1, Math.min(nominal, Math.floor(items * fraction)));

const eligible =
  (size: (items: number) => number) =>
  (shape: LibraryShape): number =>
    Math.min(eligibleTopItems(shape), size(shape.items));

const SIZES = {
  scatteredEdits: eligible((items) =>
    Math.min(500, Math.max(20, Math.ceil(items * 0.005))),
  ),
  bulkTag: eligible(() => 2000),
  bulkDelete: eligible((items) => capped(items, 1000, 0.1)),
  trash: eligible((items) => capped(items, 1000, 0.1)),
  import: () => 300,
  smallImport: () => 5,
  groupEdits: eligible((items) => capped(items, 200, 0.1)),
  editedDuringDownload: eligible((items) => capped(items, 50, 0.1)),
} as const;

function changeGenerator(
  context: ChangeContext,
  library: FakeLibrary,
  generated: GeneratedLibrary,
): GeneratedLibrary {
  const made = keyMaker(context.random);
  return {
    ...generated,
    random: context.random,
    newKey: () => {
      for (;;) {
        const key = made();
        if (!library.items.has(key) && !library.collections.has(key))
          return key;
      }
    },
  };
}

function scatteredEdits(
  library: FakeLibrary,
  { random, count }: { readonly random: Random; readonly count: number },
) {
  const fields = ["title", "extra", "date", "abstractNote"] as const;
  const edited = sampleAll(random, topItems(library), count);
  for (const [index, key] of edited.entries()) {
    const data = library.items.get(key)!.data;
    const field =
      fields.find(
        (name, offset) => offset >= index % fields.length && name in data,
      ) ?? "title";
    const value =
      field === "date"
        ? String(random.between(1950, 2026))
        : `${typeof data[field] === "string" ? data[field] : ""} (revised ${index})`.trim();
    library.updateItem(key, {
      [field]: value,
      dateModified: "2026-11-01T09:00:00Z",
    });
  }
  return edited;
}

function pdfAttachments(library: FakeLibrary): string[] {
  const keys: string[] = [];
  for (const [key, stored] of library.items) {
    const { data } = stored;
    if (
      data.itemType !== "attachment" ||
      data.contentType !== "application/pdf" ||
      isTrashed(data)
    )
      continue;
    const parent = isParentKey(data.parentItem)
      ? library.items.get(data.parentItem)
      : undefined;
    if (parent === undefined || !isTrashed(parent.data)) keys.push(key);
  }
  return keys;
}

function annotationsOf(
  library: FakeLibrary,
  attachments: ReadonlySet<string>,
): string[] {
  const keys: string[] = [];
  for (const [key, stored] of library.items)
    if (
      stored.data.itemType === "annotation" &&
      attachments.has(String(stored.data.parentItem))
    )
      keys.push(key);
  return keys;
}

function tagCounts(library: FakeLibrary): Map<string, number> {
  const counts = new Map<string, number>();
  for (const stored of library.items.values())
    for (const { tag } of stored.data.tags ?? [])
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return counts;
}

const creatorId = (creator: WebApiCreator) =>
  isSingleFieldCreator(creator)
    ? creator.name
    : `${creator.lastName}|${creator.firstName ?? ""}`;

function collectionMembers(library: FakeLibrary): Map<string, string[]> {
  const members = new Map<string, string[]>();
  for (const [key, stored] of library.items)
    for (const collection of stored.data.collections ?? []) {
      const list = members.get(collection) ?? [];
      list.push(key);
      members.set(collection, list);
    }
  return members;
}

function readingSession(
  context: ChangeContext,
  {
    library,
    generated,
  }: { readonly library: FakeLibrary; readonly generated: GeneratedLibrary },
) {
  const { random } = context;
  const made = changeGenerator(context, library, generated);
  const attachments = sample(random, pdfAttachments(library), 3);
  if (attachments.length === 0) return;
  const added: string[] = [];
  for (let index = 0; index < 80; index++) {
    const key = made.newKey();
    library.putItem(
      annotationItem(made, {
        key,
        parentItem: attachments[index % attachments.length]!,
        pageCount: 300,
      }),
    );
    added.push(key);
  }
  for (const key of sample(random, added, 20)) {
    library.updateItem(key, {
      annotationComment: "First thought on rereading.",
      dateModified: "2026-11-02T10:00:00Z",
    });
    library.updateItem(key, {
      annotationComment: "A second, longer thought on rereading this passage.",
      annotationColor: "#5fb236",
      dateModified: "2026-11-02T10:05:00Z",
    });
  }
  const earlier = annotationsOf(library, new Set(attachments)).filter(
    (key) => !added.includes(key),
  );
  for (const key of sample(random, earlier, 5)) library.deleteItem(key);
  for (const key of sample(random, earlier, 10))
    if (library.items.has(key))
      library.updateItem(key, { annotationColor: "#ff6666" });
  if (library.ref.type === "user")
    for (const [index, key] of attachments.entries())
      library.updateItem(key, { lastRead: 1_790_000_000 + index * 600 });
  const parent = library.items.get(attachments[0]!)!.data.parentItem;
  if (isParentKey(parent))
    library.putItem({
      key: made.newKey(),
      itemType: "note",
      parentItem: parent,
      note: noteHtml(random, [2, 8]),
      tags: [],
      relations: {},
    });
}

export const CHANGE_SETS: Readonly<Record<ChangeSetName, ChangeSet>> = {
  "no-change": {
    name: "no-change",
    frequency: "common",
    size: () => 0,
    describe: () => "A sync with no change in any library.",
    apply: () => undefined,
  },
  "scattered-edits": {
    name: "scattered-edits",
    frequency: "common",
    size: (account) => SIZES.scatteredEdits(account.user),
    describe: (size) =>
      `One field (title, extra, date or abstract) edited on ${count(size ?? 0)} items (0.5% of the library, 20 to 500, and at most the items outside the trash), picked at random.`,
    apply: (context) => {
      scatteredEdits(context.api.user, {
        random: context.random,
        count: SIZES.scatteredEdits(context.account.user.shape),
      });
    },
  },
  "bulk-tag": {
    name: "bulk-tag",
    frequency: "occasional",
    size: (account) => SIZES.bulkTag(account.user),
    describe: (size) =>
      `One new tag added to ${count(size ?? 0)} items (2,000, or every item outside the trash of a smaller library).`,
    apply: ({ api, random, account }) => {
      for (const key of sampleAll(
        random,
        topItems(api.user),
        SIZES.bulkTag(account.user.shape),
      )) {
        const data = api.user.items.get(key)!.data;
        api.user.updateItem(key, {
          tags: [...(data.tags ?? []), { tag: "to read 2026" }],
        });
      }
    },
  },
  "tag-rename": {
    name: "tag-rename",
    frequency: "occasional",
    size: () => null,
    describe: () =>
      "The third most used tag renamed: every item, note and annotation that carries it changes.",
    apply: ({ api }) => {
      const [, , third] = [...tagCounts(api.user)].sort(
        (a, b) => b[1] - a[1] !== 0 ? b[1] - a[1] : (a[0] < b[0] ? -1 : 1),
      );
      if (!third) throw new Error("The library has fewer than three tags");
      const [name] = third;
      for (const [key, stored] of api.user.items)
        if (stored.data.tags?.some((tag) => tag.tag === name))
          api.user.updateItem(key, {
            tags: stored.data.tags.map((tag) =>
              tag.tag === name ? { ...tag, tag: `${name} (renamed)` } : tag,
            ),
          });
    },
  },
  "collection-move": {
    name: "collection-move",
    frequency: "occasional",
    size: () => null,
    describe: () =>
      "Up to 300 items (at most 30% of its members) moved from the fullest collection to another collection.",
    apply: ({ api, random }) => {
      const members = [...collectionMembers(api.user)].filter(
        ([key]) => {
          const collection = api.user.collections.get(key);
          return collection === undefined || !isTrashed(collection.data);
        },
      );
      members.sort(
        (a, b) => b[1].length - a[1].length !== 0 ? b[1].length - a[1].length : (a[0] < b[0] ? -1 : 1),
      );
      const [from, target] = [
        members[0],
        members[Math.min(members.length - 1, 3)],
      ];
      if (!from || !target || from[0] === target[0])
        throw new Error("The library has fewer than two filled collections");
      for (const key of sample(
        random,
        from[1],
        capped(from[1].length, 300, 0.3),
      )) {
        const collections = api.user.items.get(key)!.data.collections ?? [];
        api.user.updateItem(key, {
          collections: [
            ...new Set([
              ...collections.filter((member) => member !== from[0]),
              target[0],
            ]),
          ],
        });
      }
    },
  },
  "collection-delete": {
    name: "collection-delete",
    frequency: "occasional",
    size: () => null,
    describe: () =>
      "A collection with subcollections deleted: its subtree goes and its items leave it.",
    apply: ({ api }) => {
      const children = new Map<string, number>();
      for (const stored of api.user.collections.values())
        if (stored.data.parentCollection !== false)
          children.set(
            stored.data.parentCollection,
            (children.get(stored.data.parentCollection) ?? 0) + 1,
          );
      const ranked = [...children].sort(
        (a, b) => b[1] - a[1] !== 0 ? b[1] - a[1] : (a[0] < b[0] ? -1 : 1),
      );
      const chosen =
        ranked[Math.floor(ranked.length / 2)]?.[0] ??
        api.user.collections.keys().next().value;
      if (!chosen) throw new Error("The library has no collection");
      api.user.deleteCollection(chosen);
    },
  },
  "bulk-delete": {
    name: "bulk-delete",
    frequency: "rare",
    size: (account) => SIZES.bulkDelete(account.user),
    describe: (size) =>
      `${count(size ?? 0)} items (1,000, or 10% of a smaller library) deleted for good, with their attachments, notes and annotations.`,
    apply: ({ api, random, account }) => {
      for (const key of sampleAll(
        random,
        topItems(api.user),
        SIZES.bulkDelete(account.user.shape),
      ))
        api.user.deleteItem(key);
    },
  },
  trash: {
    name: "trash",
    frequency: "occasional",
    size: (account) => SIZES.trash(account.user),
    describe: (size) =>
      `${count(size ?? 0)} items (1,000, or 10% of a smaller library) moved to the trash and up to 20 restored from it.`,
    apply: ({ api, random, account }) => {
      const restored = sample(
        random,
        topItems(api.user, { trashed: true }),
        20,
      );
      for (const key of sampleAll(
        random,
        topItems(api.user),
        SIZES.trash(account.user.shape),
      ))
        api.user.trashItem(key);
      for (const key of restored) api.user.restoreItem(key);
    },
  },
  import: {
    name: "import",
    frequency: "occasional",
    size: () => SIZES.import(),
    describe: (size) =>
      `${count(size ?? 0)} new regular items with their attachments and notes, with creators and tags of the library.`,
    apply: (context) => {
      const { api } = context;
      const made = changeGenerator(context, api.user, context.account.user);
      for (let index = 0; index < SIZES.import(); index++) {
        const { parent, children } = itemWithChildren(made);
        api.user.putItem(parent);
        for (const child of children)
          api.user.putItem(child, {}, { file: storedFile(child) });
      }
    },
  },
  "small-import": {
    name: "small-import",
    frequency: "common",
    size: () => SIZES.smallImport(),
    describe: (size) =>
      `${count(size ?? 0)} new regular items with their attachments and notes, as a researcher saves from the browser.`,
    apply: (context) => {
      const { api } = context;
      const made = changeGenerator(context, api.user, context.account.user);
      for (let index = 0; index < SIZES.smallImport(); index++) {
        const { parent, children } = itemWithChildren(made);
        api.user.putItem(parent);
        for (const child of children)
          api.user.putItem(child, {}, { file: storedFile(child) });
      }
    },
  },
  "reading-session": {
    name: "reading-session",
    frequency: "common",
    size: () => 80,
    describe: () =>
      "80 new annotations on 3 PDFs, 20 of them edited twice before the sync, 5 earlier ones deleted and 10 recoloured, the PDFs' last-read times and a new note.",
    apply: (context) =>
      readingSession(context, {
        library: context.api.user,
        generated: context.account.user,
      }),
  },
  "creator-fix": {
    name: "creator-fix",
    frequency: "occasional",
    size: () => null,
    describe: () =>
      "The name of the most frequent creator corrected on every item that lists it.",
    apply: ({ api }) => {
      const counts = new Map<string, number>();
      for (const stored of api.user.items.values())
        for (const creator of stored.data.creators ?? [])
          counts.set(
            creatorId(creator),
            (counts.get(creatorId(creator)) ?? 0) + 1,
          );
      const [top] = [...counts].sort(
        (a, b) => b[1] - a[1] !== 0 ? b[1] - a[1] : (a[0] < b[0] ? -1 : 1),
      );
      if (!top) throw new Error("The library has no creator");
      for (const [key, stored] of api.user.items) {
        const creators = stored.data.creators ?? [];
        if (!creators.some((creator) => creatorId(creator) === top[0]))
          continue;
        api.user.updateItem(key, {
          creators: creators.map((creator) =>
            creatorId(creator) !== top[0]
              ? creator
              : isSingleFieldCreator(creator)
                ? { ...creator, name: `${creator.name} (corrected)` }
                : {
                    ...creator,
                    firstName: `${creator.firstName ?? ""} Maria`.trim(),
                  },
          ),
        });
      }
    },
  },
  "one-group": {
    name: "one-group",
    frequency: "common",
    size: (account) => {
      const largest = largestGroup(account);
      return largest ? SIZES.groupEdits(largest.shape) : null;
    },
    describe: (size) =>
      `${count(size ?? 0)} items (200, or 10% of a smaller group) edited and a reading session in the largest group; the other libraries do not change.`,
    apply: (context) => {
      const groups = [...context.account.groups];
      const largest = largestGroup({
        groups: groups.map(([, generated]) => generated.shape),
      });
      if (!largest) throw new Error("The profile has no group");
      const [id, generated] = groups[largest.index]!;
      const library = context.api.groups.get(id)!;
      scatteredEdits(library, {
        random: context.random,
        count: SIZES.groupEdits(largest.shape),
      });
      readingSession(context, { library, generated });
    },
  },
  "edited-during-download": {
    name: "edited-during-download",
    frequency: "common",
    size: (account) => SIZES.editedDuringDownload(account.user),
    describe: (size) =>
      `${count(size ?? 0)} items edited, and one of them edited again while the download runs, so the pass sees the library change and starts again.`,
    apply: ({ api, random, account }) => {
      const edited = scatteredEdits(api.user, {
        random,
        count: SIZES.editedDuringDownload(account.user.shape),
      });
      const again = edited[0]!;
      api.inject({
        match: (request) =>
          request.path.endsWith("/items") &&
          request.query.itemKey !== undefined,
        before: () => {
          api.user.updateItem(again, {
            title: "Edited again while the sync downloads",
            dateModified: "2026-11-01T09:30:00Z",
          });
        },
      });
    },
  },
};

export function changeRandom(seed: number, name: ChangeSetName): Random {
  let hash = seed >>> 0;
  for (const char of name)
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return seededRandom(hash);
}
