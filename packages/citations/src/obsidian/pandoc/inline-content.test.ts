// @vitest-environment happy-dom
import type { Attr, Inline, Inlines } from "#worker/citation-engine/ast.ts";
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
import { noteContent, renderInlineContent } from "./inline-content.tsx";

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
    ["Strikeout", "del"],
  ] as const)("renders %s as <%s>", (constructor, tag) => {
    const container = attached({
      nodes: [{ t: constructor, c: [str("title")] }],
    });

    expect([...container.children].map((element) => element.localName)).toEqual(
      [tag],
    );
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
});

describe("InlineContent degradation", () => {
  it("shows code as code", () => {
    const container = attached({
      nodes: [{ t: "Code", c: [NO_ATTR, "grep"] }],
    });

    expect([...container.children].map((element) => element.localName)).toEqual(
      ["code"],
    );
  });

  it("shows an image as its alternative text", () => {
    const container = attached({
      nodes: [
        {
          t: "Image",
          c: [
            NO_ATTR,
            [str("Cover"), { t: "Space" }, str("art")],
            ["c.png", "Cover"],
          ],
        },
      ],
    });

    expect(container.children).toHaveLength(0);
  });

  it("drops raw markup and records what it dropped", () => {
    const container = attached({
      nodes: [
        str("before"),
        { t: "RawInline", c: ["html", "<script>x</script>"] },
      ],
    });

    expect(container.children).toHaveLength(0);
    expect(logRecords).toEqual([
      {
        level: "debug",
        message: "Dropped an inline the renderer cannot show",
        fields: { inline: "RawInline", format: "html" },
      },
    ]);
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
    },
  );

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
