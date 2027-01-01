import { describe, expect, it } from "vitest";

import type { Attachment, NoteSource } from "@zotlit/db";
import {
  buildNoteContextFromSource,
  citekeysToCiteTemplateData,
  USER_LIBRARY_ID,
} from "@zotlit/db";
import { makeItem } from "@zotlit/db/item-fixture";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { inlineCitation } from "@zotlit/templates";
import defaultCitation from "@zotlit/templates/defaults/citation.liquid?raw";
import { TemplateFacade } from "@zotlit/templates/facade";
import { grantJavaScriptTemplates } from "@zotlit/templates/javascript-consent";

import {
  buildAnnotationResolvers,
  renderAnnotationSources,
} from "./annotation-render.ts";
import type { PrintedZoteroFiles } from "./zotero-files.ts";
import { printedZoteroFiles } from "./zotero-files.ts";

import { annotationSources } from "#__fixtures__/note-import/annotation-sources.ts";
import { DEFAULT_TEMPLATES } from "#core/template/defaults.ts";

function makeAttachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    itemID: 1,
    libraryID: USER_LIBRARY_ID,
    groupID: null,
    key: "ATCH2345",
    indexedKey: "ATCH2345",
    parentItemID: 2,
    path: "storage:paper.pdf",
    contentType: null,
    linkMode: 0,
    dateAdded: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    dateModified: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    ...overrides,
  };
}

const NO_IMAGES = {
  annotationImageLink: () => null,
  fileNameAfterDownload: () => undefined,
  refusals: () => [],
};
const PAPER = "file:///data/storage/ATCH2345/paper.pdf";

const onComputer = () =>
  printedZoteroFiles(
    { dataDir: "/data", baseAttachmentPath: "/base" },
    NO_IMAGES,
  );

const onPhone = () =>
  printedZoteroFiles({ dataDir: null, baseAttachmentPath: null }, NO_IMAGES);

const refused = (reason: string) => [
  {
    subject: { kind: "file", key: "ATCH2345", name: "paper.pdf" },
    problem: { reason },
  },
];

describe("the link to an attachment file", () => {
  it("anchors an annotation link to its page and to the annotation itself", () => {
    const files = onComputer();
    const link = files.resolvers.fileLink(makeAttachment(), {
      page: 3,
      annotation: "ANNX2345",
    });
    expect(link()).toBe(`[paper.pdf](${PAPER}#page=3&zt-annotation=ANNX2345)`);
    expect(files.refused()).toBeUndefined();
  });

  it("takes the name that Zotero shortened while it downloaded the file", () => {
    const { resolvers } = printedZoteroFiles(
      { dataDir: "/data", baseAttachmentPath: "/base" },
      {
        ...NO_IMAGES,
        fileNameAfterDownload: (key) =>
          key === "ATCH2345" ? "pap.pdf" : undefined,
      },
    );
    const shortened = "/data/storage/ATCH2345/pap.pdf";
    expect(resolvers.filePath(makeAttachment())).toBe(shortened);
    expect(resolvers.fileLink(makeAttachment())()).toBe(
      `[pap.pdf](file://${shortened})`,
    );
  });

  it("overrides the display text and subpath when given", () => {
    const link = onComputer().resolvers.fileLink(makeAttachment(), { page: 3 });
    expect(link("The PDF")).toBe(`[The PDF](${PAPER}#page=3)`);
    expect(link("The PDF", "#section")).toBe(`[The PDF](${PAPER}#section)`);
  });

  it.each<[string, Partial<Attachment>]>([
    ["web link", { path: "https://example.com", linkMode: 3 }],
    ["attachment with a malformed path", { path: "storage:sub/paper.pdf" }],
    ["attachment with a malformed item key", { key: "not-a-key" }],
  ])(
    "is empty on each device for a %s, which names no file",
    (_name, broken) => {
      for (const files of [onComputer(), onPhone()]) {
        const attachment = makeAttachment(broken);
        expect(files.resolvers.fileLink(attachment)()).toBeNull();
        expect(files.resolvers.filePath(attachment)).toBeNull();
        expect(files.refused()).toBeUndefined();
      }
    },
  );

  it("refuses the text on a computer that does not know the base folder of the file", () => {
    const files = printedZoteroFiles(
      { dataDir: "/data", baseAttachmentPath: null },
      NO_IMAGES,
    );
    files.resolvers.fileLink(
      makeAttachment({ path: "attachments:paper.pdf", linkMode: 2 }),
    )();
    expect(files.refused()?.refusals).toEqual(refused("missing"));
  });
});

describe("a device whose library gives no local files", () => {
  it.each([
    [
      "link",
      ({ resolvers }: PrintedZoteroFiles) =>
        resolvers.fileLink(makeAttachment())(),
    ],
    [
      "path",
      ({ resolvers }: PrintedZoteroFiles) =>
        resolvers.filePath(makeAttachment()),
    ],
  ])("refuses a text that prints a file %s", (_what, print) => {
    const files = onPhone();
    print(files);
    expect(files.refused()?.refusals).toEqual(refused("no-local-files"));
  });
});

describe("the built-in note template", () => {
  const facade = new TemplateFacade();
  facade.define("note", DEFAULT_TEMPLATES.note, "liquid");
  facade.define("content", "", "liquid");
  const instant = Temporal.Instant.from("2024-01-01T00:00:00Z");
  const source: NoteSource = {
    item: {
      itemID: 2,
      libraryID: USER_LIBRARY_ID,
      groupID: null,
      key: "ITEM2345",
      indexedKey: "ITEM2345",
      dateAdded: instant,
      dateModified: instant,
      creators: [],
      primaryCreatorType: "author",
      customFields: new Map(),
      fields: { itemType: "journalArticle", title: "Paper" },
      baseFields: {
        publicationTitle: null,
        publisher: null,
        volume: null,
        issue: null,
        pages: null,
      },
      venue: null,
    },
    username: null,
    attachments: [makeAttachment({ path: "storage:paper.pdf", linkMode: 0 })],
    annotationsByAttachment: new Map(),
    tagsByItemID: new Map(),
    collectionsByItemID: new Map(),
    relatedItems: [],
    childNotes: [],
  };
  const noteOn = (files: PrintedZoteroFiles) =>
    facade.render(
      "note",
      buildNoteContextFromSource(source, {
        annotation: buildAnnotationResolvers(files),
        item: {
          authorsShort: () => "",
          notePath: () => null,
          noteLink: () => null,
        },
      }),
    );

  it("has the same text with and without a local Zotero data directory", () => {
    const phone = onPhone();
    const onDesktop = noteOn(onComputer());
    expect(onDesktop).toContain(
      "[paper.pdf](obsidian://zotlit/open-in-reader?attachment-key=ATCH2345)",
    );
    expect(noteOn(phone)).toBe(onDesktop);
    expect(phone.refused()).toBeUndefined();
  });
});

type RenderDeps = Parameters<typeof renderAnnotationSources>[1];

it("gives an Annotation Template the citation of the annotation's Item and page", () => {
  const facade = new TemplateFacade({
    javascript: grantJavaScriptTemplates(),
  });
  facade.define("citation", defaultCitation, "liquid");
  facade.define("annotation", "> [!note]\n>\n> <%= zt.citation %>", "eta");
  const callouts = renderAnnotationSources(
    annotationSources(
      makeItem(
        { itemType: "journalArticle", citationKey: "Hensher2011" },
        { itemID: 1, key: "HENSHER2", indexedKey: "HENSHER2" },
      ),
      [{ key: "K1", pageLabel: "62" }],
    ),
    {
      template: stubService<RenderDeps["template"]>("Template", {
        render: (name, data) => facade.render(name, data),
        renderCitation: (refs, variant) =>
          inlineCitation(
            facade.render(
              "citation",
              citekeysToCiteTemplateData(refs, variant),
            ),
          ),
      }),
      files: onComputer(),
    },
  );
  expect(callouts.get("K1")).toBe("> [!note]\n>\n> [@Hensher2011, 62]");
});
