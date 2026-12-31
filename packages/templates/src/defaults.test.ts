import { describe, expect, it } from "vitest";

import {
  DEFAULT_ANNOTATION_ETA as annotationEta,
  DEFAULT_ANNOTATION_LIQUID as annotationLiquid,
} from "./default-annotation.ts";
import { TemplateFacade } from "./facade.ts";
import { grantJavaScriptTemplates } from "./javascript-consent.ts";

import contentEta from "#defaults/content.eta?raw";
import contentLiquid from "#defaults/content.liquid?raw";
import filenameEta from "#defaults/filename.eta?raw";
import filenameLiquid from "#defaults/filename.liquid?raw";
import noteEta from "#defaults/note.eta?raw";
import noteLiquid from "#defaults/note.liquid?raw";

const PAGE_FIVE =
  "zotero://open/library/items/ATTX2345?annotation=ANNX2345&page=5";

function defineLiquidDefaults(facade: TemplateFacade): void {
  facade.define("annotation", annotationLiquid, "liquid");
  facade.define("content", contentLiquid, "liquid");
  facade.define("note", noteLiquid, "liquid");
}

describe("Liquid default templates via the facade", () => {
  const DURABLE =
    "zotero://open/library/items/ATTX2345?annotation=ANNX2345&page=iv";

  it.each([null, ""])(
    "links an annotation whose page label is %j",
    (pageLabel) => {
      const facade = new TemplateFacade({
        javascript: grantJavaScriptTemplates(),
      });
      facade.define("annotation", annotationLiquid, "liquid");

      expect(
        facade.render("annotation", {
          pageLabel,
          backlink: DURABLE,
          imgLink: null,
          text: "Highlighted text",
          comment: null,
        }),
      ).toContain(`> [!note] [Zotero](${DURABLE})\n`);
    },
  );

  it("embeds the excerpt image via the embed filter when imgLink is present", () => {
    const facade = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    facade.define("annotation", annotationLiquid, "liquid");

    const rendered = facade.render("annotation", {
      pageLabel: "5",
      imgLink: () => "[[ANNOT.png]]",
      text: "with image",
      comment: null,
    });

    expect(rendered).toContain("> ![[ANNOT.png]]with image");
  });

  it("keeps multi-line annotation text and comment inside the callout", () => {
    const facade = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    facade.define("annotation", annotationLiquid, "liquid");

    const rendered = facade.render("annotation", {
      pageLabel: "5",
      backlink: PAGE_FIVE,
      imgLink: null,
      text: "first line\nsecond line",
      comment: "comment A\ncomment B",
    });

    expect(rendered).toBe(
      [
        `> [!note] Page [5](${PAGE_FIVE})`,
        ">",
        "> first line",
        "> second line",
        ">",
        "> comment A",
        "> comment B",
        "",
      ].join("\n"),
    );
  });

  it("omits the comment block when comment is null (normalized empty)", () => {
    const facade = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    facade.define("annotation", annotationLiquid, "liquid");

    const rendered = facade.render("annotation", {
      pageLabel: "5",
      backlink: PAGE_FIVE,
      imgLink: null,
      text: "only text",
      comment: null,
    });

    expect(rendered).toBe(
      [`> [!note] Page [5](${PAGE_FIVE})`, ">", "> only text", ""].join("\n"),
    );
  });

  const noteContext = {
    title: "Paper",
    backlink: "zotero://select/items/1",
    attachments: [],
    annotations: [],
    notes: [],
  };

  it("changes the composed note/content output when annotation is redefined", () => {
    const facade = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    defineLiquidDefaults(facade);
    facade.define(
      "content",
      "{% for annotation in zt.annotations %}{% render_annotation annotation %}{% endfor %}",
      "liquid",
    );

    const data = {
      ...noteContext,
      annotations: [
        { pageLabel: "1", imgLink: null, text: "hi", comment: null },
      ],
    };

    const before = facade.render("note", data);
    facade.define("annotation", "CUSTOM {{ zt.text }}", "liquid");
    const after = facade.render("note", data);

    expect(after).not.toBe(before);
    expect(after).toContain("CUSTOM hi");
  });

  it("links each attachment that has a file by its reader link, and no file:// link", () => {
    const facade = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    defineLiquidDefaults(facade);

    const rendered = facade.render("note", {
      title: "T",
      backlink: "zotero://x",
      notes: [],
      annotations: [],
      attachments: [
        {
          fileLink: () => "[paper.pdf](file:///paper.pdf)",
          readerLink: () => "[paper.pdf](obsidian://paper)",
        },
        {
          fileLink: (): string | null => null,
          readerLink: (): string | null => null,
        },
        {
          fileLink: (): string | null => null,
          readerLink: () => "[supp.pdf](obsidian://supp)",
        },
      ],
    });

    expect(rendered).toContain(
      "[Zotero](zotero://x) [paper.pdf](obsidian://paper) [supp.pdf](obsidian://supp)\n",
    );
  });
});

describe("Liquid defaults match Eta defaults byte-for-byte", () => {
  function annotationFacades(): {
    eta: TemplateFacade;
    liquid: TemplateFacade;
  } {
    const eta = new TemplateFacade({ javascript: grantJavaScriptTemplates() });
    eta.define("annotation", annotationEta, "eta");
    const liquid = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    liquid.define("annotation", annotationLiquid, "liquid");
    return { eta, liquid };
  }

  const annotationFixtures = [
    [
      "multi-line text and comment",
      {
        pageLabel: "5",
        backlink: PAGE_FIVE,
        imgLink: null,
        text: "first line\nsecond line",
        comment: "comment A\ncomment B",
      },
    ],
    [
      "with image",
      {
        pageLabel: "5",
        backlink: PAGE_FIVE,
        imgLink: () => "[[ANNOT.png]]",
        text: "with image",
        comment: null,
      },
    ],
    [
      "with a citation",
      {
        pageLabel: "5",
        backlink: PAGE_FIVE,
        imgLink: () => "[[ANNOT.png]]",
        text: "cited",
        comment: "a comment",
        citation: "[@smith2020, {p. 5}]",
      },
    ],
    [
      "no page label",
      {
        pageLabel: null,
        backlink: "zotero://open/groups/7/items/ATTX2345?annotation=ANNX2345",
        imgLink: null,
        text: "unpaged",
        comment: null,
      },
    ],
    [
      "empty page label",
      {
        pageLabel: "",
        backlink: "zotero://open/library/items/ATTX2345?annotation=ANNX2345",
        imgLink: null,
        text: "unlabelled",
        comment: null,
      },
    ],
  ] as const;

  it.each(annotationFixtures)("annotation: %s", (_label, fixture) => {
    const { eta, liquid } = annotationFacades();

    expect(liquid.render("annotation", fixture)).toBe(
      eta.render("annotation", fixture),
    );
  });

  it("note: renders identically to the Eta default across the include chain", () => {
    const eta = new TemplateFacade({ javascript: grantJavaScriptTemplates() });
    eta.define("annotation", annotationEta, "eta");
    eta.define("content", contentEta, "eta");
    eta.define("note", noteEta, "eta");
    const liquid = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    liquid.define("annotation", annotationLiquid, "liquid");
    liquid.define("content", contentLiquid, "liquid");
    liquid.define("note", noteLiquid, "liquid");

    const data = {
      title: "A Study of Templates",
      backlink: "zotero://select/library/items/ABCD1234",
      attachments: [
        { readerLink: () => "[paper.pdf](obsidian://paper)" },
        { readerLink: () => null },
      ],
      notes: [{ noteLink: () => "[[Imported child note]]" }],
      annotations: [
        {
          pageLabel: "42",
          imgLink: null,
          text: "The highlighted text",
          comment: null,
        },
        {
          pageLabel: "57",
          imgLink: () => "[[ANNOT.png]]",
          text: "Second highlight",
          comment: "My thoughts",
        },
      ],
    };

    expect(liquid.render("note", data)).toBe(eta.render("note", data));
  });

  it('eta renders a normalized null field identically to the old "" value', () => {
    const facade = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    facade.define("annotation", annotationEta, "eta");
    const base = { pageLabel: "5", imgLink: null, text: "only text" };

    expect(facade.render("annotation", { ...base, comment: null })).toBe(
      facade.render("annotation", { ...base, comment: "" }),
    );
  });

  const filenameFixtures = [
    [
      "citationKey wins",
      {
        citationKey: "smith2024",
        DOI: "10.1/x",
        title: "Paper",
        key: "ABCD1234",
      },
    ],
    [
      "DOI when no citationKey",
      { citationKey: null, DOI: "10.1/x", title: "Paper", key: "ABCD1234" },
    ],
    [
      "title when no citationKey/DOI",
      { citationKey: null, DOI: null, title: "Paper", key: "ABCD1234" },
    ],
    [
      "key as last resort",
      { citationKey: null, DOI: null, title: null, key: "ABCD1234" },
    ],
  ] as const;

  it.each(filenameFixtures)("filename: %s", (_label, fixture) => {
    const eta = new TemplateFacade({ javascript: grantJavaScriptTemplates() });
    eta.define("filename", filenameEta, "eta");
    const liquid = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    liquid.define("filename", filenameLiquid, "liquid");

    expect(liquid.render("filename", fixture)).toBe(
      eta.render("filename", fixture),
    );
  });
});

describe("Liquid filename default", () => {
  it("prefers citationKey, DOI, then title over the item key", () => {
    const facade = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    facade.define("filename", filenameLiquid, "liquid");

    const rendered = facade.render("filename", {
      citationKey: "smith2024",
      DOI: null,
      title: "Paper",
      key: "ABCD1234",
    });

    expect(rendered.trim()).toBe("smith2024%zt-suffix:6:_:%");
  });

  it("falls back to the item key when citationKey, DOI, and title are all null", () => {
    const facade = new TemplateFacade({
      javascript: grantJavaScriptTemplates(),
    });
    facade.define("filename", filenameLiquid, "liquid");

    const rendered = facade.render("filename", {
      citationKey: null,
      DOI: null,
      title: null,
      key: "ABCD1234",
    });

    expect(rendered.trim()).toBe("ABCD1234%zt-suffix:6:_:%");
  });
});
