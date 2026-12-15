import type { QueryDataset } from "#dataset.ts";
import { ANNOTATIONS } from "#query-annotations.ts";
import { ATTACHMENTS } from "#query-attachments.ts";
import { ITEMS } from "#query-items.ts";
import type { ItemQueryRequest } from "#request.ts";

/** Each short form with the Filter Expression that it stands for (ADR 0138, "The language"), written out. */
export const SHORT_FORM_PAIRS: readonly (readonly [
  dataset: QueryDataset,
  short: string,
  long: string,
])[] = [
  [
    ITEMS,
    'hasTag("attachment-method")',
    'tags.contains("attachment-method") || attachments.filter(value.tags.contains("attachment-method")).length > 0 || annotations.filter(value.tags.contains("attachment-method")).length > 0',
  ],
  [
    ITEMS,
    'hasTag("method", "to-read")',
    'tags.containsAny("method", "to-read") || attachments.filter(value.tags.containsAny("method", "to-read")).length > 0 || annotations.filter(value.tags.containsAny("method", "to-read")).length > 0',
  ],
  [
    ITEMS,
    '!hasTag("method")',
    '!(tags.contains("method") || attachments.filter(value.tags.contains("method")).length > 0 || annotations.filter(value.tags.contains("method")).length > 0)',
  ],
  [
    ITEMS,
    'hasColor("yellow")',
    'annotations.filter(value.colorName == "yellow").length > 0',
  ],
  [
    ITEMS,
    'hasColor("Yellow", "#123456")',
    'annotations.filter(value.colorName == "yellow" || value.color == "#123456").length > 0',
  ],
  [
    ITEMS,
    '!hasColor("#123456")',
    'annotations.filter(value.color == "#123456").isEmpty()',
  ],
  [
    ITEMS,
    'creators.named("lovelace")',
    'creators.filter(value.fold().split(/[^\\p{L}\\p{M}\\p{N}]+/u).containsAll("lovelace")).length > 0',
  ],
  [
    ITEMS,
    'creators.named("Hopper Grace", "turing")',
    'creators.filter(value.fold().split(/[^\\p{L}\\p{M}\\p{N}]+/u).containsAll("hopper", "grace") || value.fold().split(/[^\\p{L}\\p{M}\\p{N}]+/u).containsAll("turing")).length > 0',
  ],
  [
    ATTACHMENTS,
    'hasTag("attachment-method")',
    'tags.contains("attachment-method") || item.tags.contains("attachment-method") || annotations.filter(value.tags.contains("attachment-method")).length > 0',
  ],
  [
    ATTACHMENTS,
    'hasTag("method", "to-read")',
    'tags.containsAny("method", "to-read") || item.tags.containsAny("method", "to-read") || annotations.filter(value.tags.containsAny("method", "to-read")).length > 0',
  ],
  [
    ATTACHMENTS,
    'hasColor("yellow")',
    'annotations.filter(value.colorName == "yellow").length > 0',
  ],
  [
    ATTACHMENTS,
    'item.creators.named("lovelace")',
    'item.creators.filter(value.fold().split(/[^\\p{L}\\p{M}\\p{N}]+/u).containsAll("lovelace")).length > 0',
  ],
  [
    ANNOTATIONS,
    'hasTag("attachment-method")',
    'tags.contains("attachment-method") || attachment.tags.contains("attachment-method") || item.tags.contains("attachment-method")',
  ],
  [
    ANNOTATIONS,
    'hasTag("method", "to-read")',
    'tags.containsAny("method", "to-read") || attachment.tags.containsAny("method", "to-read") || item.tags.containsAny("method", "to-read")',
  ],
  [
    ANNOTATIONS,
    'hasColor("yellow", "#123456")',
    'colorName == "yellow" || color == "#123456"',
  ],
  [ANNOTATIONS, '!hasColor("yellow")', '!(colorName == "yellow")'],
];

export const RELATION_SCENARIO_QUERIES: readonly {
  readonly name: string;
  readonly dataset: QueryDataset;
  readonly request: Omit<ItemQueryRequest, "libraries">;
}[] = [
  ...(
    [
      [ITEMS, 'tags.contains("to-read")'],
      [ATTACHMENTS, 'fileType == "pdf"'],
      [ANNOTATIONS, 'type == "highlight" || type == "underline"'],
    ] as const
  ).flatMap(([dataset, filter]) => [
    {
      name: `${dataset.id} search alone`,
      dataset,
      request: { search: "formatted" },
    },
    {
      name: `${dataset.id} search with a filter`,
      dataset,
      request: { search: "excerpt", filter, fields: ["indexedKey"] },
    },
    {
      name: `${dataset.id} search in relevance descending, limit 3`,
      dataset,
      request: {
        search: "excerpt",
        fields: ["indexedKey"],
        sort: [{ field: "relevance", direction: "desc" as const }],
        limit: 3,
      },
    },
    {
      name: `${dataset.id} search by key, limit all`,
      dataset,
      request: {
        search: "excerpt -linked",
        fields: ["indexedKey"],
        sort: [{ field: "indexedKey", direction: "desc" as const }],
        limit: null,
      },
    },
    {
      name: `${dataset.id} search with conditions on the match`,
      dataset,
      request: {
        search: "excerpt -color:#123456 tag:method",
        fields: ["indexedKey", "matchCount"],
      },
    },
    {
      name: `${dataset.id} search with its matches, limit 2`,
      dataset,
      request: {
        search: "excerpt",
        fields: ["indexedKey", "matches", "matchCount"],
        limit: 2,
      },
    },
  ]),
  ...(
    [
      ["a color", "excerpt color:#123456"],
      ["a list of excluded colors", "excerpt -color:#123456,red"],
      ["a tag of an annotation", "excerpt tag:method"],
      ["an excluded tag of an annotation", "excerpt -tag:method"],
    ] as const
  ).map(([condition, search]) => ({
    name: `items search with ${condition} on the match`,
    dataset: ITEMS,
    request: { search, fields: ["indexedKey", "matches", "matchCount"] },
  })),
  ...[ITEMS, ATTACHMENTS, ANNOTATIONS].map((dataset) => ({
    name: `${dataset.id} key projection and sort`,
    dataset,
    request: {
      fields: ["indexedKey", "key"],
      sort: [{ field: "indexedKey", direction: "desc" as const }],
    },
  })),
  {
    name: "Attachment file types from Annotations",
    dataset: ANNOTATIONS,
    request: {
      filter: 'attachment.fileType == "pdf"',
      fields: ["attachment.fileType"],
      group: "attachment.fileType",
    },
  },
  ...(
    [
      [ITEMS, "attachments", 'value.tags.contains("downloaded")'],
      [ITEMS, "attachments", 'value.key == "PDF2LIVE"'],
      [ITEMS, "attachments", 'value.indexedKey == "PDF2LIVE"'],
      [
        ITEMS,
        "attachments",
        '["PDF2LIVE", "PDF2GRUPg314"].contains(value.indexedKey)',
      ],
      [ITEMS, "attachments", 'value.contentType == "application/pdf"'],
      [ITEMS, "attachments", 'value.fileType == "pdf"'],
      [ITEMS, "attachments", 'value.fileType == "epub"'],
      [ITEMS, "attachments", 'value.fileType == "web"'],
      [ITEMS, "attachments", 'value.fileType == "other"'],
      [ITEMS, "attachments", 'value.linkMode == "linked_file"'],
      [ITEMS, "attachments", 'value.item.collections.within("Thesis")'],
      [
        ITEMS,
        "annotations",
        'value.type == "highlight" && value.color == "#ffd400"',
      ],
      [
        ITEMS,
        "annotations",
        'value.tags.contains("method") || value.key == "ANN2NOTE"',
      ],
      [ATTACHMENTS, "annotations", 'value.tags.contains("method")'],
      [ATTACHMENTS, "annotations", 'value.attachment.indexedKey == "PDF2LIVE"'],
      [
        ITEMS,
        "attachments",
        'value.annotations.filter(value.tags.contains("method")).length >= 1',
      ],
    ] as const
  ).flatMap(([dataset, relation, predicate]) =>
    [
      `${relation}.filter(${predicate}).length > 0`,
      `${relation}.filter(${predicate}).length >= 1`,
      `!${relation}.filter(${predicate}).isEmpty()`,
    ].map((filter) => ({
      name: `relation existence: ${filter}`,
      dataset,
      request: { filter, fields: [], limit: 2 },
    })),
  ),
  ...[
    'attachments.filter(value.indexedKey == "PDF2LIVEg118").length > 0',
    'attachments.filter(value.item.indexedKey == "ART2FULLg118").length > 0',
    'annotations.filter(value.color == "yellow").length > 0',
    'attachments.filter(value.annotations.filter(value.color == "yellow").length > 0).length > 0',
    'if(true, attachments, []).filter(value.title == "Full Text PDF").length > 0',
    'if(false, attachments, annotations[0].item.attachments).filter(value.title == "Full Text PDF").length > 0',
    'annotations.filter(value.color == "#ffd400" && value.type == "image").length > 0',
    'annotations.filter(value.tags.contains("method") && index == 0).length > 0',
    'annotations.filter(value.tags.contains("method") || index == 0).length > 0',
    'annotations.filter(key == "ART2FULL" && value.type == "highlight").length > 0',
    'annotations.filter(key == "ART2FULL").length > 0',
    'annotations.filter(value.indexedKey == "ANN2HGHTg314").length > 0',
    'annotations.filter(value.item.collections.contains("Thesis/Methods")).length > 0',
    'annotations.filter(value.item.title == "A complete article").length > 0',
    '!(annotations.filter(value.tags.contains("method")).length > 0)',
    'annotations.filter(value.tags.contains("method")).isEmpty()',
    'annotations.filter(value.tags.contains("method")).length > 1',
    'annotations.filter(value.tags.contains("method")).length >= 2',
    'attachments.filter(value.annotations.filter(value.tags.contains("method")).isEmpty()).length > 0',
    'attachments.filter(value.contentType == "application/pdf" && value.annotations.filter(value.tags.contains("method")).isEmpty()).length > 0',
    'notes.filter(value.title == "Child note").length > 0',
    'notes.filter(value.indexedKey == "NTE2GRUPg4815").length > 0',
    "notes.filter(value.item.title == title).length > 0",
    "!notes.isEmpty()",
    "notes.isEmpty()",
  ].map((filter) => ({
    name: `relation residual: ${filter}`,
    dataset: ITEMS,
    request: { filter, fields: ["title"], limit: 2 },
  })),
  ...[
    [
      "papers with no usable PDF",
      'attachments.filter(value.contentType == "application/pdf" && value.exists).isEmpty()',
    ],
    [
      "papers in a Collection with no highlight yet",
      'collections.within("Thesis") && annotations.filter(value.type == "highlight").isEmpty()',
    ],
    [
      "papers with more than one PDF",
      'attachments.filter(value.contentType == "application/pdf").length > 1',
    ],
    [
      "papers with marks tagged method",
      'annotations.filter(value.tags.contains("method") && value.dateModified.year == 2024).length > 0',
    ],
    [
      "papers with yellow marks in their files",
      'attachments.filter(value.annotations.filter(value.color == "#ffd400").length > 0).length > 0',
    ],
    ["papers with no file", "!attachments"],
    ["papers with an empty file list", "attachments.isEmpty()"],
    [
      "papers with the first mark on their first file",
      'attachments.filter(index == 0 && value.annotations.filter(index == 0 && value.tags.contains("method")).length > 0).length > 0',
    ],
    [
      "papers with marks reached through a map",
      'attachments.map(value.annotations).flat().filter(value.color == "#ffd400").length > 0',
    ],
    [
      "papers whose marks reach their parent",
      'annotations.filter(value.attachment.title == "Full Text PDF" && value.item.title == title).length > 0',
    ],
    [
      "one paper with a usable PDF",
      'key == "ART2FULL" && attachments.filter(value.exists).length > 0',
    ],
    [
      "papers with any mark",
      '!annotations.filter(value.type == "highlight").isEmpty()',
    ],
  ].map(([name, filter]) => ({
    name: name!,
    dataset: ITEMS,
    request: {
      filter: filter!,
      fields: [
        "title",
        "attachments[].path",
        "annotations[].text",
        "attachments[].annotations[].text",
        "annotations.length",
      ],
      limit: 2,
    },
  })),
  ...SHORT_FORM_PAIRS.flatMap(([dataset, ...filters]) =>
    filters.map((filter) => ({
      name: `short form pair: ${filter}`,
      dataset,
      request: { filter, fields: [] },
    })),
  ),
  {
    name: "file summaries",
    dataset: ITEMS,
    request: {
      fields: [
        "attachments",
        "attachments[0].item",
        "annotations",
        "annotations[].attachment.tags",
      ],
    },
  },
  {
    name: "reading notes of each paper",
    dataset: ITEMS,
    request: {
      filter: "notes.length > 0",
      fields: ["notes", "notes[].title", "notes[0].item.title", "notes.length"],
    },
  },
  {
    name: "marks on each file",
    dataset: ATTACHMENTS,
    request: {
      filter: 'annotations.filter(value.color == "#ffd400").length > 0',
      fields: ["annotations", "annotations.length", "item"],
      limit: 2,
    },
  },
  {
    name: "a mark's sibling files and marks",
    dataset: ANNOTATIONS,
    request: {
      filter:
        'item.attachments.filter(value.contentType == "application/pdf").length > 1 && attachment.annotations.length > 0',
      fields: [
        "item",
        "attachment",
        "item.attachments[].path",
        "attachment.annotations[].text",
      ],
      limit: 2,
    },
  },
];
