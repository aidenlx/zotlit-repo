import TurndownService from "turndown";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  citekeysToCiteTemplateData,
  parseEmbeddedCitationItems,
  parseEmbeddedCitationSnapshot,
} from "@zotlit/db";
import type { Attachment, Item } from "@zotlit/db";
import { makeItem } from "@zotlit/db/item-fixture";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { TemplateEngine } from "@zotlit/templates";
import defaultCitation from "@zotlit/templates/defaults/citation.liquid?raw";
import { TemplateFacade } from "@zotlit/templates/facade";
import { grantJavaScriptTemplates } from "@zotlit/templates/javascript-consent";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { NoteParserDeps } from "./note-parser.ts";
import { createNoteParser } from "./note-parser.ts";

const citedItem = vi.fn<(indexedKey: string) => Item | undefined>();
const embeddedAttachment = vi.fn<(key: string) => Attachment | undefined>();

function mockDbCitekeys(
  entries: Record<string, string | null>,
  groupID: number | null = null,
) {
  citedItem.mockImplementation((indexedKey) => {
    const key = Object.keys(entries).find(
      (entry) => formatIndexedKey(entry, groupID) === indexedKey,
    );
    return key === undefined
      ? undefined
      : makeItem(
          { itemType: "journalArticle", citationKey: entries[key]! },
          { key, indexedKey },
        );
  });
}

const ITEMS = "http://zotero.org/users/local/XmplLib8/items";
const ATTACHMENT = `${ITEMS}/XMPLATC4`;

const renderCite = (
  items: readonly {
    citationKey: string | null;
    locator?: string | null;
    labelShort?: string;
    suppressAuthor?: boolean;
  }[],
) =>
  `[${items
    .filter((c) => c.citationKey)
    .map((c) => {
      const key = `${c.suppressAuthor ? "-" : ""}@${c.citationKey}`;
      return c.locator ? `${key}, ${c.labelShort ?? "p."} ${c.locator}` : key;
    })
    .join("; ")}]`;

const embeddedImage = vi.fn(
  (attachment: Attachment) => `[[${attachment.key}]]`,
);
const unknownImage = vi.fn<NoteDeps["unknownImage"]>();

const deps: NoteDeps = {
  citedItems: {
    get: (key: string) => citedItem(key),
  } satisfies Partial<ReadonlyMap<string, Item>> as ReadonlyMap<string, Item>,
  groupID: null,
  attachments: {
    get: (key: string) => embeddedAttachment(key),
  } satisfies Partial<ReadonlyMap<string, Attachment>> as ReadonlyMap<
    string,
    Attachment
  >,
  useColoredHighlightSyntax: false,
  renderCite,
  embeddedImage,
  unknownImage,
};

function storageAttachment(key: string, filename = "img.png") {
  return { key, path: `storage:${filename}`, linkMode: 4 };
}

beforeEach(() => {
  vi.resetAllMocks();
});

type NoteDeps = Omit<NoteParserDeps, "citationMap" | "citationSnapshots">;

interface NoteBody {
  readonly html: string;
  readonly citationItems: string | null;
}

function note(html: string, citationItems?: unknown): NoteBody {
  return {
    html,
    citationItems:
      citationItems === undefined
        ? null
        : encodeURIComponent(JSON.stringify(citationItems)),
  };
}

function convert({ html, citationItems }: NoteBody, options: NoteDeps): string {
  return createNoteParser(TurndownService, {
    ...options,
    citationMap: parseEmbeddedCitationItems(citationItems),
    citationSnapshots: parseEmbeddedCitationSnapshot(citationItems),
  }).turndown(html);
}

function cite(payload: Record<string, unknown>, text = "(citation)"): string {
  const attr = encodeURIComponent(JSON.stringify(payload));
  return `<span class="citation" data-citation="${attr}">${text}</span>`;
}

function annot(
  className: string,
  payload: Record<string, unknown>,
  text: string,
): string {
  const attr = encodeURIComponent(JSON.stringify(payload));
  return `<span class="${className}" data-annotation="${attr}">${text}</span>`;
}

describe("blank lines", () => {
  it("preserves intentional blank lines instead of collapsing them", () => {
    const md = convert(note("<p>a</p><hr><hr><p>b</p>"), deps);
    expect(md).toBe("a\n\n---\n\n---\n\nb");
  });

  it("keeps a fenced code block's internal blank lines in the note body", () => {
    const md = convert(
      note("<pre><code>line1\n\n\n\nline2</code></pre>"),
      deps,
    );
    expect(md).toBe("```\nline1\n\n\n\nline2\n```");
  });
});

describe("highlight annotation", () => {
  const md = convert(
    note(
      annot(
        "highlight",
        {
          attachmentURI: ATTACHMENT,
          annotationKey: "XMPLANN6",
          color: "#e56eee",
          pageLabel: "62",
        },
        "might aid in our understanding",
      ),
    ),
    deps,
  );

  it("wraps the excerpt in a linked, colored <mark>", () => {
    expect(md).toBe(
      '[<mark class="zotlit-hl" data-color="magenta" ' +
        'style="background-color: var(--zotlit-hl-magenta, #e56eee);">' +
        "might aid in our understanding</mark>]" +
        "(zotero://open/library/items/XMPLATC4?annotation=XMPLANN6&page=62)",
    );
  });

  it("uses linked emoji-based syntax when enabled", () => {
    const md = convert(
      note(
        annot(
          "highlight",
          {
            attachmentURI: ATTACHMENT,
            annotationKey: "XMPLANN6",
            color: "#2ea8e5",
            pageLabel: "62",
          },
          "might aid in our understanding",
        ),
      ),
      { ...deps, useColoredHighlightSyntax: true },
    );

    expect(md).toBe(
      "[==🔵might aid in our understanding==]" +
        "(zotero://open/library/items/XMPLATC4?annotation=XMPLANN6&page=62)",
    );
  });

  it.each(["#e56eee", "#aaaaaa", "#a6507b"])(
    "maps %s excerpts to a custom emoji and preserves the backlink",
    (color) => {
      const md = convert(
        note(
          annot(
            "highlight",
            {
              attachmentURI: ATTACHMENT,
              annotationKey: "XMPLANN6",
              color,
              pageLabel: "62",
            },
            "Highlighted text",
          ),
        ),
        {
          ...deps,
          useColoredHighlightSyntax: true,
          highlightMappings: {
            magenta: { output: "custom", customEmoji: "👩‍🔬" },
            gray: { output: "custom", customEmoji: "👩‍🔬" },
            plum: { output: "custom", customEmoji: "👩‍🔬" },
          },
        },
      );

      expect(md).toBe(
        "[==👩‍🔬Highlighted text==](zotero://open/library/items/XMPLATC4?annotation=XMPLANN6&page=62)",
      );
    },
  );

  it.each(["🔴🔵"])(
    "keeps linked HTML for an incomplete custom mapping: %j",
    (customEmoji) => {
      const md = convert(
        note(
          annot(
            "highlight",
            {
              attachmentURI: ATTACHMENT,
              annotationKey: "XMPLANN6",
              color: "#2ea8e5",
            },
            "Highlighted text",
          ),
        ),
        {
          ...deps,
          useColoredHighlightSyntax: true,
          highlightMappings: { blue: { output: "custom", customEmoji } },
        },
      );

      expect(md).toContain('[<mark class="zotlit-hl" data-color="blue"');
      expect(md).toContain(
        "](zotero://open/library/items/XMPLATC4?annotation=XMPLANN6)",
      );
    },
  );

  it("keeps linked HTML for an unsupported color when enabled", () => {
    const md = convert(
      note(
        annot(
          "highlight",
          {
            attachmentURI: ATTACHMENT,
            annotationKey: "XMPLANN6",
            color: "#e56eee",
          },
          "might aid in our understanding",
        ),
      ),
      { ...deps, useColoredHighlightSyntax: true },
    );

    expect(md).toContain('[<mark class="zotlit-hl" data-color="magenta"');
    expect(md).toContain(
      "](zotero://open/library/items/XMPLATC4?annotation=XMPLANN6)",
    );
  });
});

describe("underline annotation", () => {
  it("wraps the excerpt in a linked, colored <u>", () => {
    const md = convert(
      note(
        annot(
          "underline",
          {
            attachmentURI: ATTACHMENT,
            annotationKey: "XMPLANN4",
            color: "#ffd400",
            pageLabel: "62",
          },
          "reference alternative as valu",
        ),
      ),
      deps,
    );
    expect(md).toBe(
      '[<u class="zotlit-ul" data-color="yellow" ' +
        'style="text-decoration-color: var(--zotlit-ul-yellow, #ffd400);">' +
        "reference alternative as valu</u>]" +
        "(zotero://open/library/items/XMPLATC4?annotation=XMPLANN4&page=62)",
    );
  });
});

describe("annotation edge cases", () => {
  it("preserves user-edited span text (not the DB annotation text)", () => {
    const md = convert(
      note(
        annot(
          "highlight",
          { attachmentURI: ATTACHMENT, annotationKey: "K", color: "#ffd400" },
          "edited by the user",
        ),
      ),
      deps,
    );
    expect(md).toContain(">edited by the user</mark>");
  });

  it("emits a plain mark without a link when the attachment URI is malformed", () => {
    const md = convert(
      note(
        annot(
          "highlight",
          {
            attachmentURI: "not-a-zotero-uri",
            annotationKey: "K",
            color: "#ffd400",
          },
          "no link",
        ),
      ),
      deps,
    );
    expect(md).toBe(
      '<mark class="zotlit-hl" data-color="yellow" ' +
        'style="background-color: var(--zotlit-hl-yellow, #ffd400);">no link</mark>',
    );
  });

  it("falls back to inline hex for an unmapped color", () => {
    const md = convert(
      note(
        annot(
          "highlight",
          { attachmentURI: ATTACHMENT, annotationKey: "K", color: "#123456" },
          "odd color",
        ),
      ),
      deps,
    );
    expect(md).toContain(
      '<mark class="zotlit-hl" style="background-color: #123456;">',
    );
    expect(md).not.toContain("data-color");
    expect(md).not.toContain("var(");
  });

  it("builds a group-library backlink for a group attachment", () => {
    const md = convert(
      note(
        annot(
          "highlight",
          {
            attachmentURI: "http://zotero.org/groups/9/items/XMPLATC4",
            annotationKey: "K",
            color: "#ffd400",
          },
          "group excerpt",
        ),
      ),
      deps,
    );
    expect(md).toContain(
      "(zotero://open/groups/9/items/XMPLATC4?annotation=K)",
    );
  });

  it("omits the page hint when the payload has no pageLabel", () => {
    const md = convert(
      note(
        annot(
          "highlight",
          { attachmentURI: ATTACHMENT, annotationKey: "K", color: "#ffd400" },
          "no page",
        ),
      ),
      deps,
    );
    expect(md).toContain("items/XMPLATC4?annotation=K)");
    expect(md).not.toContain("page=");
  });
});

describe("embedded image resolution", () => {
  const img = (key: string) =>
    `<p><img data-attachment-key="${key}" alt=""></p>`;

  it("tells about an image that the library does not know, and keeps none of its HTML", () => {
    embeddedAttachment.mockReturnValue(undefined);
    const md = convert(note(img("GONE1234")), deps);
    expect(md).toBe("");
    expect(unknownImage).toHaveBeenCalledExactlyOnceWith("GONE1234");
    expect(embeddedImage).not.toHaveBeenCalled();
  });
});

describe("citation resolution", () => {
  const oneCite = cite({
    citationItems: [{ uris: [`${ITEMS}/XMPLITM3`] }],
    properties: {},
  });

  it("resolves a cited item to its live DB citation key, emitted verbatim", () => {
    mockDbCitekeys({ XMPLITM3: "Hensher2011" });
    const md = convert(note(oneCite), deps);
    expect(md).toContain("[@Hensher2011]");
    expect(md).not.toContain("\\[");
  });

  it("falls back to the embedded snapshot map when the DB misses", () => {
    const md = convert(
      note(oneCite, [
        {
          uris: [`${ITEMS}/XMPLITM3`],
          itemData: { id: `${ITEMS}/XMPLITM3`, "citation-key": "Embedded2020" },
        },
      ]),
      deps,
    );
    expect(md).toContain("[@Embedded2020]");
  });

  it("emits a visible sentinel when the DB and embedded map both miss", () => {
    const md = convert(note(oneCite), deps);
    expect(md).toContain("[@XMPLITM3?]");
  });

  it("leaves an unresolvable (no-ref) citation as raw-HTML passthrough", () => {
    const md = convert(
      note(cite({ citationItems: [{ uris: ["not-a-uri"] }], properties: {} })),
      deps,
    );
    expect(md).toContain("data-citation");
    expect(md).not.toContain("[@");
  });

  it("renders a multi-item mark through one joined cite render", () => {
    mockDbCitekeys({ XMPLITM3: "Hensher2011" });
    const md = convert(
      note(
        cite({
          citationItems: [
            { uris: [`${ITEMS}/XMPLITM3`] },
            { uris: [`${ITEMS}/XMPLITM2`] },
          ],
          properties: {},
        }),
        [
          {
            uris: [`${ITEMS}/XMPLITM2`],
            itemData: { id: `${ITEMS}/XMPLITM2`, "citation-key": "Kang2013" },
          },
        ],
      ),
      deps,
    );
    expect(md).toContain("[@Hensher2011; @Kang2013]");
  });

  it("still resolves via embedded and sentinel when the DB is degraded", () => {
    const md = convert(
      note(
        cite({
          citationItems: [
            { uris: [`${ITEMS}/XMPLITM3`] },
            { uris: [`${ITEMS}/NOEMBED0`] },
          ],
          properties: {},
        }),
        [
          {
            uris: [`${ITEMS}/XMPLITM3`],
            itemData: {
              id: `${ITEMS}/XMPLITM3`,
              "citation-key": "Embedded2020",
            },
          },
        ],
      ),
      deps,
    );
    expect(md).toContain("[@Embedded2020; @NOEMBED0?]");
  });

  it("resolves a group-library citation in the group's own library, not the note's", () => {
    mockDbCitekeys({ GRP1TEM: "GroupCite2020" }, 9);
    const md = convert(
      note(
        cite({
          citationItems: [
            { uris: [`http://zotero.org/groups/9/items/GRP1TEM`] },
          ],
          properties: {},
        }),
      ),
      deps,
    );
    expect(citedItem).toHaveBeenCalledWith("GRP1TEMg9");
    expect(md).toContain("[@GroupCite2020]");
  });

  it("resolves a personal-library ref of a group note in the note's group", () => {
    mockDbCitekeys({ XMPLITM3: "GroupNote2020" }, 5);
    const md = convert(note(oneCite), {
      ...deps,
      groupID: 5,
    });
    expect(citedItem).toHaveBeenCalledWith("XMPLITM3g5");
    expect(md).toContain("[@GroupNote2020]");
  });

  it("leaves a citation of a group the database does not hold to the sentinel", () => {
    mockDbCitekeys({ GRP1TEM: "PersonalCite2020" });
    const md = convert(
      note(
        cite({
          citationItems: [
            { uris: [`http://zotero.org/groups/9/items/GRP1TEM`] },
          ],
          properties: {},
        }),
      ),
      deps,
    );
    expect(citedItem).toHaveBeenCalledWith("GRP1TEMg9");
    expect(md).toContain("[@GRP1TEM?]");
  });

  it("trims the rendered citation so it stays inline (the document's trailing \\n)", () => {
    mockDbCitekeys({ XMPLITM3: "Hensher2011" });
    const md = convert(note(`x ${oneCite} y`), {
      ...deps,
      renderCite: (items) => `${renderCite(items)}\n`,
    });
    expect(md).toBe("x [@Hensher2011] y");
  });

  it("threads a page locator through to the rendered citation (9.2-CSL #02)", () => {
    mockDbCitekeys({ XMPLITM3: "Hensher2011" });
    const md = convert(
      note(
        cite({
          citationItems: [{ uris: [`${ITEMS}/XMPLITM3`], locator: "62" }],
          properties: {},
        }),
      ),
      deps,
    );
    expect(md).toContain("[@Hensher2011, p. 62]");
  });

  it("renders a non-page label with its Pandoc abbreviation", () => {
    mockDbCitekeys({ XMPLITM3: "Hensher2011" });
    const md = convert(
      note(
        cite({
          citationItems: [
            {
              uris: [`${ITEMS}/XMPLITM3`],
              locator: "3",
              label: "chapter",
            },
          ],
          properties: {},
        }),
      ),
      deps,
    );
    expect(md).toContain("[@Hensher2011, chap. 3]");
  });

  it("threads locator/label/suppress-author through the production renderCite glue (citekeysToCiteTemplateData + the built-in Citation Template)", () => {
    const facade = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    facade.define("citation", defaultCitation, "liquid");
    mockDbCitekeys({ XMPLITM3: "Hensher2011" });
    const md = convert(
      note(
        cite({
          citationItems: [
            {
              uris: [`${ITEMS}/XMPLITM3`],
              locator: "62",
              "suppress-author": true,
            },
          ],
          properties: {},
        }),
      ),
      {
        ...deps,
        renderCite: (items) =>
          facade.render("citation", citekeysToCiteTemplateData(items, "main")),
      },
    );
    expect(md).toContain("[-@Hensher2011, 62]");
  });

  it("renders suppress-author as a Pandoc -@key prefix", () => {
    mockDbCitekeys({ XMPLITM3: "Hensher2011" });
    const md = convert(
      note(
        cite({
          citationItems: [
            { uris: [`${ITEMS}/XMPLITM3`], "suppress-author": true },
          ],
          properties: {},
        }),
      ),
      deps,
    );
    expect(md).toContain("[-@Hensher2011]");
  });

  it("composes suppress-author with the unresolved-key sentinel", () => {
    const md = convert(
      note(
        cite({
          citationItems: [
            { uris: [`${ITEMS}/XMPLITM3`], "suppress-author": true },
          ],
          properties: {},
        }),
      ),
      deps,
    );
    expect(md).toContain("[-@XMPLITM3?]");
  });

  it("falls back to raw-HTML passthrough when a citation prop has the wrong type", () => {
    const md = convert(
      note(
        cite({
          citationItems: [
            { uris: [`${ITEMS}/XMPLITM3`], "suppress-author": "yes" },
          ],
          properties: {},
        }),
      ),
      deps,
    );
    expect(md).toContain("data-citation");
    expect(md).not.toContain("[@");
  });
});

describe("citation resolution — DB item data (9.2-CSL #03)", () => {
  const oneCite = cite({
    citationItems: [{ uris: [`${ITEMS}/XMPLITM3`] }],
    properties: {},
  });

  it("exposes the DB-resolved item's title/date to a custom author-year cite template through the production renderCite glue", () => {
    const engine = new TemplateEngine(grantJavaScriptTemplates());
    engine.define(
      "citation",
      "<%= zt.citations.map(c => `${c.item.title} (${c.item.date?.year ?? 'n.d.'})`).join('; ') %>",
    );
    citedItem.mockReturnValue(
      makeItem({
        itemType: "journalArticle",
        title: "Stated choice methods",
        date: "2011",
        citationKey: "Hensher2011",
      }),
    );
    const md = convert(note(oneCite), {
      ...deps,
      renderCite: (items) =>
        engine.render("citation", citekeysToCiteTemplateData(items, "main")),
    });
    expect(md).toContain("Stated choice methods (2011)");
  });

  it("still uses the note's embedded snapshot citekey when the DB item carries none, while keeping the DB item's other data", () => {
    const engine = new TemplateEngine(grantJavaScriptTemplates());
    engine.define(
      "citation",
      "<%= zt.citations.map(c => `${c.item.citekey}: ${c.item.title}`).join('; ') %>",
    );
    citedItem.mockReturnValue(
      makeItem({
        itemType: "journalArticle",
        title: "Stated choice methods",
        citationKey: null,
      }),
    );
    const md = convert(
      note(oneCite, [
        {
          uris: [`${ITEMS}/XMPLITM3`],
          itemData: { id: `${ITEMS}/XMPLITM3`, "citation-key": "Embedded2020" },
        },
      ]),
      {
        ...deps,
        renderCite: (items) =>
          engine.render("citation", citekeysToCiteTemplateData(items, "main")),
      },
    );
    expect(md).toContain("Embedded2020: Stated choice methods");
  });
});

describe("citation resolution — embedded item data (9.2-CSL #04)", () => {
  const dataDrivenCite =
    "<%= zt.citations.map(c => `${c.item.citekey}: ${c.item.title} " +
    "(${c.item.date?.year ?? 'n.d.'}) — ${c.item.containerTitle}`).join('; ') %>";

  const embedded = (uri: string, over: Record<string, unknown> = {}) => ({
    uris: [uri],
    itemData: {
      id: uri,
      type: "article-journal",
      title: "Stated choice methods",
      "container-title": "Transport Reviews",
      issued: { "date-parts": [[2011]] },
      "citation-key": "Kang2013",
      ...over,
    },
  });

  function withDataTemplate(): NoteDeps {
    const engine = new TemplateEngine(grantJavaScriptTemplates());
    engine.define("citation", dataDrivenCite);
    return {
      ...deps,
      renderCite: (items) =>
        engine.render("citation", citekeysToCiteTemplateData(items, "main")),
    };
  }

  it("renders full item data from the embedded snapshot for a cross-library cite the DB can't resolve", () => {
    const uri = "http://zotero.org/groups/9/items/GRP1TEM";
    const md = convert(
      note(cite({ citationItems: [{ uris: [uri] }], properties: {} }), [
        embedded(uri),
      ]),
      withDataTemplate(),
    );
    expect(md).toContain(
      "Kang2013: Stated choice methods (2011) — Transport Reviews",
    );
  });

  it("resolves full embedded item data when the DB is degraded (client not ready)", () => {
    const uri = `${ITEMS}/XMPLITM3`;
    const md = convert(
      note(cite({ citationItems: [{ uris: [uri] }], properties: {} }), [
        embedded(uri),
      ]),
      withDataTemplate(),
    );
    expect(md).toContain(
      "Kang2013: Stated choice methods (2011) — Transport Reviews",
    );
  });

  it("keeps the live DB item's data over the embedded snapshot when both resolve", () => {
    citedItem.mockReturnValue(
      makeItem({
        itemType: "journalArticle",
        title: "Live DB title",
        publicationTitle: "Live DB journal",
        citationKey: "Hensher2011",
      }),
    );
    const uri = `${ITEMS}/XMPLITM3`;
    const md = convert(
      note(cite({ citationItems: [{ uris: [uri] }], properties: {} }), [
        embedded(uri, {
          title: "Stale snapshot title",
          "citation-key": "Snapshot2020",
        }),
      ]),
      withDataTemplate(),
    );
    expect(md).toContain("Hensher2011: Live DB title");
    expect(md).not.toContain("Stale snapshot title");
    expect(md).not.toContain("Snapshot2020");
  });
});
