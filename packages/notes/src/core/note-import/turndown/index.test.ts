// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import TurndownService from "turndown";
import { describe, expect, it } from "vitest";

import { getPackageRoot } from "@zotlit/scripts/package-roots";

import { createNoteTurndown } from "./index.ts";

const packageRoot = getPackageRoot(import.meta.filename);

function convert(html: string): string {
  return createNoteTurndown(TurndownService).turndown(html).trim();
}

function convertColoredHighlight(html: string): string {
  return createNoteTurndown(TurndownService, {
    useColoredHighlightSyntax: true,
  })
    .turndown(html)
    .trim();
}

describe("Obsidian formatting syntax", () => {
  it("strikethrough (~~) from <del> and <s>", () => {
    expect(convert("<del>Striked out text</del>")).toBe("~~Striked out text~~");
    expect(convert("Need to strike <s>some text</s>?")).toBe(
      "Need to strike ~~some text~~?",
    );
  });

  it("highlight (==) from <mark>", () => {
    expect(convert("<mark>Highlighted text</mark>")).toBe(
      "==Highlighted text==",
    );
  });

  it("ordered list honoring the start attribute", () => {
    expect(convert('<ol start="3"><li>Third</li><li>Fourth</li></ol>')).toBe(
      "3. Third\n4. Fourth",
    );
  });

  it("task lists (- [ ] / - [x])", () => {
    expect(
      convert(
        "<ul>" +
          '<li><input type="checkbox">This is an incomplete task.</li>' +
          '<li><input type="checkbox" checked>This is a completed task.</li>' +
          "</ul>",
      ),
    ).toBe(
      "- [ ] This is an incomplete task.\n- [x] This is a completed task.",
    );
  });

  it("syntax-highlighted code block", () => {
    expect(
      convert(
        '<div class="highlight-source-js"><pre>function f() {}</pre></div>',
      ),
    ).toBe("```js\nfunction f() {}\n```");
  });

  it("escapes spaces in link URLs", () => {
    expect(
      convert('<a href="obsidian://open?vault=V&file=My Note.md">My Note</a>'),
    ).toBe("[My Note](obsidian://open?vault=V&file=My%20Note.md)");
  });

  it("external images", () => {
    expect(
      convert('<img alt="Engelbart" src="https://example.com/Engelbart.jpg">'),
    ).toBe("![Engelbart](https://example.com/Engelbart.jpg)");
  });

  it("table with column alignment", () => {
    expect(
      convert(
        "<table><thead><tr>" +
          '<th align="left">L</th><th align="center">C</th><th align="right">R</th>' +
          "</tr></thead><tbody><tr><td>a</td><td>b</td><td>c</td></tr></tbody></table>",
      ),
    ).toBe("|L|C|R|\n|:--|:-:|--:|\n|a|b|c|");
  });
});

describe("Zotero note formats", () => {
  it("bare <pre> becomes a fenced block with literal contents", () => {
    expect(
      convert("<pre>const x = arr[0]; // <em>not</em> a comment</pre>"),
    ).toBe("```\nconst x = arr[0]; // not a comment\n```");
  });

  it("text color outside the palette keeps its inline color", () => {
    const md = convert('<span style="color: rgb(1, 2, 3);">text</span>');
    expect(md).toBe(
      '<span class="zotlit-color" style="color: rgb(1, 2, 3);">text</span>',
    );
  });

  it.each([["rgba(255, 102, 102, 0.5)", "🔴"]])(
    "uses emoji-based syntax for a supported %s highlight",
    (color, emoji) => {
      const md = convertColoredHighlight(
        `<span style="background-color: ${color};">Highlight</span>`,
      );

      expect(md).toBe(`==${emoji}Highlight==`);
    },
  );

  it("keeps HTML for a highlight color outside the supported six", () => {
    const md = convertColoredHighlight(
      '<span style="background-color: rgba(229, 110, 238, 0.5);">Highlight</span>',
    );

    expect(md).toBe(
      '<mark class="zotlit-hl" data-color="magenta" ' +
        'style="background-color: var(--zotlit-hl-magenta, rgba(229, 110, 238, 0.5));">' +
        "Highlight</mark>",
    );
  });

  it("keeps HTML when highlight content contains the == delimiter", () => {
    const md = convertColoredHighlight(
      '<span style="background-color: rgba(255, 212, 0, 0.5);">value == target</span>',
    );

    expect(md).toContain('<mark class="zotlit-hl" data-color="yellow"');
    expect(md).not.toContain("==🟡");
  });

  it("applies per-color mappings to note-editor highlights only while enabled", () => {
    const highlightMappings = {
      red: { output: "mark", customEmoji: "" },
      blue: { output: "🟠", customEmoji: "" },
      magenta: { output: "custom", customEmoji: "👩‍🔬" },
    } as const;
    const html =
      '<p><span style="background-color: #ff666680">Red</span> ' +
      '<span style="background-color: #2ea8e580">Blue</span> ' +
      '<span style="background-color: #e56eee80">Magenta</span></p>';
    const convertWith = (enabled: boolean) =>
      createNoteTurndown(TurndownService, {
        useColoredHighlightSyntax: enabled,
        highlightMappings,
      }).turndown(html);

    const md = convertWith(true);
    expect(md).toContain('<mark class="zotlit-hl" data-color="red"');
    expect(md).toContain("==🟠Blue== ==👩‍🔬Magenta==");
    expect(convertWith(false)).toBe(convert(html));
    expect(convertWith(true)).toBe(md);
  });

  it("image annotation passes through as HTML for later resolution", () => {
    const md = convert(
      '<img data-attachment-key="XMPLATC3" ' +
        'data-annotation="%7B%22annotationKey%22%3A%22XMPLANN7%22%7D">',
    );
    expect(md.startsWith("<img")).toBe(true);
    expect(md).toContain('data-attachment-key="XMPLATC3"');
    expect(md).toContain(
      'data-annotation="%7B%22annotationKey%22%3A%22XMPLANN7%22%7D"',
    );
  });
});

describe("ZT_NOTE_EXAMPLE.html", () => {
  it("converts the full stress-test note", async () => {
    const html = readFileSync(
      join(
        packageRoot,
        "src/__fixtures__/note-import/turndown/zt-note-example.html",
      ),
      "utf8",
    );
    await expect(convert(html)).toMatchFileSnapshot(
      "./__snapshots__/zt-note-example.md",
    );
  });
});

describe("ZT_EXCERPT_NOTE.html", () => {
  it("converts an annotation excerpt note", async () => {
    const html = readFileSync(
      join(
        packageRoot,
        "src/__fixtures__/note-import/turndown/zt-excerpt-note.html",
      ),
      "utf8",
    );
    await expect(convert(html)).toMatchFileSnapshot(
      "./__snapshots__/zt-excerpt-note.md",
    );
  });
});
