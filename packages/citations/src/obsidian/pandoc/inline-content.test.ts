// @vitest-environment happy-dom
import type { Attr, Inline, Inlines } from "#core/pandoc/ast.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logRecords: { level: string; message: string; fields: unknown }[] = [];
const keepRecord = (record: LogRecord) =>
  logRecords.push({
    level: record.level === "warning" ? "warn" : record.level,
    message: record.rawMessage,
    fields: record.properties,
  });

let forwarding: Disposable;
beforeEach(() => {
  forwarding = forwardLogRecords(keepRecord);
});
afterEach(() => forwarding[Symbol.dispose]());

import { forwardLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import type { LogRecord } from "@zotlit/plugin-kernel/effect-log.ts";

import type { InlineContentProps } from "./inline-content.tsx";
import {
  inlineText,
  noteContent,
  renderInlineContent,
} from "./inline-content.tsx";

const NO_ATTR: Attr = ["", [], []];

function str(text: string): Inline {
  return { t: "Str", c: text };
}

function emph(text: string): Inline {
  return { t: "Emph", c: [str(text)] };
}

function span(classes: readonly string[], content: Inlines): Inline {
  return { t: "Span", c: [["", classes, []], content] };
}

function attached(props: InlineContentProps): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  renderInlineContent(container, props);
  return container;
}

beforeEach(() => {
  logRecords.length = 0;
  document.body.replaceChildren();
});

describe("InlineContent element vocabulary", () => {
  it.each([
    ["Emph", "em"],
    ["Strong", "strong"],
    ["Underline", "u"],
    ["Strikeout", "del"],
    ["Superscript", "sup"],
    ["Subscript", "sub"],
  ] as const)("renders %s as <%s>", (constructor, tag) => {
    const container = attached({
      nodes: [{ t: constructor, c: [str("title")] }],
    });

    expect(container.firstElementChild?.localName).toBe(tag);
    expect(inlineText([{ t: constructor, c: [str("title")] }])).toBe("title");
  });

  it("preserves the text of a small-caps inline", () => {
    const container = attached({
      nodes: [{ t: "SmallCaps", c: [str("ii")] }],
    });

    const rendered = container.querySelector("span")!;
    expect(rendered).not.toBeNull();
    expect(inlineText([{ t: "SmallCaps", c: [str("ii")] }])).toBe("ii");
  });

  it("renders a quotation as its quote characters, in no element", () => {
    const nodes: Inlines = [
      { t: "Quoted", c: [{ t: "DoubleQuote" }, [str("Outer")]] },
      { t: "Space" },
      { t: "Quoted", c: [{ t: "SingleQuote" }, [str("inner")]] },
    ];
    const container = attached({ nodes });

    expect(inlineText(nodes)).toBe("“Outer” ‘inner’");
    expect(container.children).toHaveLength(0);
  });

  it("renders the separators of a flow", () => {
    const nodes: Inlines = [
      str("one"),
      { t: "Space" },
      str("two"),
      { t: "SoftBreak" },
      str("three"),
      { t: "LineBreak" },
      str("four"),
    ];
    const container = attached({ nodes });

    expect(inlineText(nodes)).toBe("one two threefour");
    expect(container.querySelectorAll("br")).toHaveLength(1);
  });

  it("keeps AST attributes off the DOM", () => {
    const attr: Attr = ["ref-zeta", ["nocase"], [["data-x", "y"]]];
    const container = attached({
      nodes: [
        { t: "Span", c: [attr, [str("Zeta")]] },
        { t: "Code", c: [attr, "code"] },
        { t: "Link", c: [attr, [str("link")], ["https://example.com", ""]] },
      ],
    });

    expect(
      [...container.querySelectorAll("*")].map((element) => [
        element.localName,
        element.getAttributeNames(),
      ]),
    ).toEqual([
      ["code", []],
      ["a", ["href"]],
    ]);
  });

  it("renders a citation's own content transparently", () => {
    const nodes: Inlines = [
      {
        t: "Cite",
        c: [
          [
            {
              citationId: "zeta20",
              citationPrefix: [],
              citationSuffix: [],
              citationMode: { t: "NormalCitation" },
              citationNoteNum: 1,
              citationHash: 0,
            },
          ],
          [str("(Zeta"), { t: "Space" }, str("2020)")],
        ],
      },
    ];
    const container = attached({ nodes });

    expect(inlineText(nodes)).toBe("(Zeta 2020)");
    expect(container.children).toHaveLength(0);
  });
});

describe("InlineContent degradation", () => {
  it("shows the source of a formula as text", () => {
    const container = attached({
      nodes: [{ t: "Math", c: [{ t: "InlineMath" }, "e^{i\\pi}"] }],
    });

    expect(container.children).toHaveLength(0);
    expect(
      inlineText([{ t: "Math", c: [{ t: "InlineMath" }, "e^{i\\pi}"] }]),
    ).toBe("e^{i\\pi}");
  });

  it("shows code as code", () => {
    const container = attached({
      nodes: [{ t: "Code", c: [NO_ATTR, "grep"] }],
    });

    expect(container.querySelector("code")).not.toBeNull();
    expect(inlineText([{ t: "Code", c: [NO_ATTR, "grep"] }])).toBe("grep");
  });

  it("shows an image as its alternative text", () => {
    const nodes: Inlines = [
      {
        t: "Image",
        c: [
          NO_ATTR,
          [str("Cover"), { t: "Space" }, str("art")],
          ["c.png", "Cover"],
        ],
      },
    ];
    const container = attached({ nodes });

    expect(inlineText(nodes)).toBe("Cover art");
    expect(container.querySelector("img")).toBeNull();
  });

  it("drops raw markup and records what it dropped", () => {
    const container = attached({
      nodes: [
        str("before"),
        { t: "RawInline", c: ["html", "<script>x</script>"] },
      ],
    });

    expect(container.querySelector("script")).toBeNull();
    expect(logRecords).toEqual([
      {
        level: "debug",
        message: "Dropped an inline the renderer cannot show",
        fields: { inline: "RawInline", format: "html" },
      },
    ]);
  });
});

describe("InlineContent span dispatch", () => {
  it("joins the parts of a laid-out entry with one space apiece", () => {
    const nodes: Inlines = [
      span(["csl-left-margin"], [str("1.")]),
      span(["csl-right-inline"], [str("Zeta,"), { t: "Space" }, str("Ann.")]),
      span(["csl-block"], [str("A"), { t: "Space" }, str("study.")]),
      span(["csl-indent"], [str("Nowhere:"), { t: "Space" }, str("Press.")]),
    ];
    const container = attached({ nodes });

    expect(inlineText(nodes)).toBe("1. Zeta, Ann. A study. Nowhere: Press.");
    expect(container.children).toHaveLength(0);
  });

  it("leaves one space at a boundary the flow already spaces", () => {
    const nodes: Inlines = [
      str("Ann."),
      { t: "Space" },
      span(["csl-block"], [str("A"), { t: "Space" }, str("study.")]),
      { t: "Space" },
      str("Press."),
    ];
    const container = attached({ nodes });

    expect(inlineText(nodes)).toBe("Ann. A study. Press.");
    expect(container.children).toHaveLength(0);
  });

  it("renders a semantic span's children and nothing of its own", () => {
    for (const classes of [
      ["nocase"],
      ["nodecoration"],
      [],
      ["csl-something-new"],
    ]) {
      const container = attached({
        nodes: [span(classes, [str("Zeta"), { t: "Space" }, str("2020")])],
      });

      expect(container.children).toHaveLength(0);
      expect(
        inlineText([span(classes, [str("Zeta"), { t: "Space" }, str("2020")])]),
      ).toBe("Zeta 2020");
    }
  });
});

describe("InlineContent links", () => {
  it.each(["https://example.com/a", "http://example.com/a", "mailto:a@b.com"])(
    "renders %s as a bare anchor",
    (url) => {
      const container = attached({
        nodes: [{ t: "Link", c: [NO_ATTR, [str("source")], [url, "Open it"]] }],
      });

      const anchor = container.querySelector("a")!;
      expect(anchor.getAttribute("href")).toBe(url);
      expect(anchor.getAttribute("aria-label")).toBe("Open it");
      expect(anchor.getAttributeNames().toSorted()).toEqual([
        "aria-label",
        "href",
      ]);
      expect(anchor.childNodes).toHaveLength(1);
    },
  );

  it("leaves a link with no title unlabelled", () => {
    const container = attached({
      nodes: [
        {
          t: "Link",
          c: [NO_ATTR, [str("source")], ["https://example.com", ""]],
        },
      ],
    });

    expect(container.querySelector("a")?.getAttributeNames()).toEqual(["href"]);
    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      "https://example.com",
    );
  });

  it.each([
    "#ref-zeta",
    "/vault/note.md",
    "javascript:alert(1)",
    "obsidian://open",
  ])("renders the content alone for the target %s", (url) => {
    const container = attached({
      nodes: [{ t: "Link", c: [NO_ATTR, [str("source")], [url, "Open it"]] }],
    });

    expect(container.querySelector("a")).toBeNull();
    expect(
      inlineText([
        { t: "Link", c: [NO_ATTR, [str("source")], [url, "Open it"]] },
      ]),
    ).toBe("source");
  });

  it("renders the content as plain text where a surface suppresses links", () => {
    const container = attached({
      links: "suppress",
      nodes: [
        {
          t: "Link",
          c: [
            NO_ATTR,
            [{ t: "Emph", c: [str("A study")] }, { t: "Space" }, str("(2020)")],
            ["https://example.com", "Open it"],
          ],
        },
      ],
    });

    expect(container.children).toHaveLength(0);
  });
});

describe("InlineContent entry serials", () => {
  const noted: Inlines = [
    str("Zeta"),
    { t: "Space" },
    str("(2020)"),
    {
      t: "Note",
      c: [{ t: "Para", c: [str("Ann Zeta, A study of nothing.")] }],
    },
  ];

  it("shows one serial per cited work, as plain comma-separated digits", () => {
    const container = attached({ nodes: noted, serials: [1, 2] });

    const serial = container.querySelector("sup")!;
    expect(serial).not.toBeNull();
    expect(inlineText(noted, { serials: [1, 2] })).toBe("Zeta (2020)1,2");
  });

  it("marks the slot of a work the bibliography rendered no entry for", () => {
    const container = attached({ nodes: noted, serials: [undefined, 2] });

    expect(container.querySelector("sup")).not.toBeNull();
    expect(inlineText(noted, { serials: [undefined, 2] })).toBe(
      "Zeta (2020)⚠,2",
    );
  });

  it("drops a note that stands for no serial, and records it", () => {
    const container = attached({ nodes: noted });

    expect(container.querySelector("sup")).toBeNull();

    expect(logRecords).toEqual([
      {
        level: "debug",
        message: "Dropped a note with no serial to stand for it",
        fields: { inline: "Note" },
      },
    ]);
  });

  it("keeps the note's own text out of the flow", () => {
    const container = attached({ nodes: noted, serials: [1] });

    expect(container.querySelector("sup")).not.toBeNull();
    expect(inlineText(noted, { serials: [1] })).toBe("Zeta (2020)1");
  });

  it("shows the cluster's serials for a note the reader wrote in a prefix", () => {
    const container = attached({
      nodes: [
        { t: "Note", c: [{ t: "Para", c: [str("An aside of my own.")] }] },
        { t: "Space" },
        ...noted,
      ],
      serials: [1, 2],
    });

    expect(container.querySelectorAll("sup")).toHaveLength(2);
    expect(
      inlineText(
        [
          { t: "Note", c: [{ t: "Para", c: [str("An aside of my own.")] }] },
          { t: "Space" },
          ...noted,
        ],
        { serials: [1, 2] },
      ),
    ).toBe("1,2 Zeta (2020)1,2");
  });
});

describe("noteContent", () => {
  it("reads a note's paragraph as the flow it holds", () => {
    expect(
      noteContent([
        str("Zeta (2020)"),
        {
          t: "Note",
          c: [
            {
              t: "Para",
              c: [str("Ann Zeta,"), { t: "Space" }, emph("A study")],
            },
          ],
        },
      ]),
    ).toEqual([str("Ann Zeta,"), { t: "Space" }, emph("A study")]);
  });

  it("starts each further paragraph after a space", () => {
    expect(
      noteContent([
        {
          t: "Note",
          c: [
            { t: "Para", c: [str("Ann Zeta.")] },
            { t: "Plain", c: [str("Ibid.")] },
          ],
        },
      ]),
    ).toEqual([str("Ann Zeta."), { t: "Space" }, str("Ibid.")]);
  });

  it("reaches a note the style wrapped in an element of its own", () => {
    expect(
      noteContent([
        {
          t: "Superscript",
          c: [{ t: "Note", c: [{ t: "Para", c: [str("Ann Zeta.")] }] }],
        },
      ]),
    ).toEqual([str("Ann Zeta.")]);
  });

  it("reads nothing off a citation the style wrote inline", () => {
    expect(noteContent([str("(Zeta 2020)")])).toEqual([]);
  });

  it("drops a note block that reads as no inline flow, and records it", () => {
    expect(
      noteContent([
        {
          t: "Note",
          c: [{ t: "CodeBlock", c: [NO_ATTR, "cite"] }],
        },
      ]),
    ).toEqual([]);
    expect(logRecords).toEqual([
      {
        level: "debug",
        message: "Dropped a note block that reads as no inline flow",
        fields: { block: "CodeBlock" },
      },
    ]);
  });
});

describe("renderInlineContent", () => {
  const nodes: Inlines = [
    span(["csl-left-margin"], [str("1.")]),
    span(
      ["csl-right-inline"],
      [
        { t: "Emph", c: [str("A study")] },
        { t: "Space" },
        { t: "Link", c: [NO_ATTR, [str("doi")], ["https://doi.org/10", ""]] },
      ],
    ),
  ];

  it("populates the container before it returns", () => {
    const container = document.createElement("div");

    renderInlineContent(container, { nodes });

    expect(container.querySelector("em")).not.toBeNull();
    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      "https://doi.org/10",
    );
    expect(inlineText(nodes)).toBe("1. A study doi");
  });

  it("reports a render that left the container empty", async () => {
    vi.resetModules();
    vi.doMock("react-dom/client", () => ({
      createRoot: () => ({ render: () => {}, unmount: () => {} }),
    }));
    try {
      const deferred = await import("./inline-content.tsx");
      const freshLogs =
        await import("@zotlit/plugin-kernel/__fixtures__/log-capture.ts");
      using _forwarding = freshLogs.forwardLogRecords(keepRecord);
      const container = document.createElement("div");

      deferred.renderInlineContent(container, { nodes });

      expect(logRecords).toEqual([
        {
          level: "error",
          message: "Detached render left the container empty",
          fields: { inlines: nodes.length },
        },
      ]);
    } finally {
      vi.doUnmock("react-dom/client");
      vi.resetModules();
    }
  });

  it("clears the container through the root that drew it, as react-dom requires", async () => {
    vi.resetModules();
    const drawnBy = new WeakMap<Element, object>();
    vi.doMock("react-dom/client", () => ({
      createRoot: (container: Element) => {
        const root = {
          render: () => {
            drawnBy.set(container, root);
            container.replaceChildren("drawn");
          },
          unmount: () => {
            if (drawnBy.get(container) === root) container.replaceChildren();
          },
        };
        return root;
      },
    }));
    try {
      const deferred = await import("./inline-content.tsx");
      const container = document.createElement("div");

      deferred.renderInlineContent(container, { nodes });
      deferred.renderInlineContent(container, { nodes });
      deferred.unmountInlineContent(container);

      expect(container.hasChildNodes()).toBe(false);
    } finally {
      vi.doUnmock("react-dom/client");
      vi.resetModules();
    }
  });
});
