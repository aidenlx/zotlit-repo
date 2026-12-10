import type {
  DisplayNode,
  SnippetKind,
  TemplateEngine,
} from "#core/data-tree/index.ts";
import { describe, expect, it } from "vitest";

import { TemplateEngine as EtaEngine } from "@zotlit/templates";
import { grantJavaScriptTemplates } from "@zotlit/templates/javascript-consent";
import { createLiquidEngine } from "@zotlit/templates/liquid";

import type { FieldInsertionContext } from "./field-insertion.ts";
import { fieldForm } from "./field-insertion.ts";

import { buildDisplayTree } from "#core/data-tree/index.ts";
import { withText } from "#core/data-tree/test-records.ts";

function shapeNodes(): { authors: DisplayNode; family: DisplayNode } {
  const [authors] = buildDisplayTree(
    {
      authors: [
        withText({ family: "Rivera", given: "Mara" }, "Mara Rivera"),
        withText({ family: "Chen", given: "Li" }, "Li Chen"),
      ],
    },
    { expanded: new Set(["authors"]), lists: "shape" },
  );
  if (authors?.kind !== "value" || !authors.children) throw new Error("shape");
  return { authors, family: authors.children[0]! };
}

const text = (
  node: DisplayNode,
  mode: FieldInsertionContext["mode"],
  {
    engine = "liquid",
    kind,
  }: { engine?: TemplateEngine; kind?: SnippetKind } = {},
) => fieldForm(node, { engine, mode }, kind).snippet;

describe("fieldForm", () => {
  it("inserts a list joined in one line, never by an index", () => {
    const { authors } = shapeNodes();
    expect(text(authors, "template")).toBe('{{ zt.authors | join: ", " }}');
  });

  it("inserts a list property joined in one line", () => {
    const { family } = shapeNodes();
    expect(text(family, "template", { engine: "eta" })).toBe(
      '<%= zt.authors.map((author) => author.family).filter((value) => value != null && value !== false && String(value).trim() !== "").join(", ") %>',
    );
    expect(text(family, "template", { kind: "loop" })).toBe(
      "{% for author in zt.authors %}{% if author.family != blank %}\n- {{ author.family }}{% endif %}{% endfor %}",
    );
  });

  describe.each(["liquid", "eta"] as const)(
    "a list property with an item that has no value, in %s",
    (engine) => {
      const zt = {
        creators: [
          withText({ family: "Personal", literal: null }, "Ada Personal"),
          withText({ family: "", literal: "Research Group" }, "Research Group"),
          withText({ family: "Editor", literal: null }, "Erin Editor"),
          withText(
            { family: null, literal: "ZotLit Research Collective" },
            "ZotLit Research Collective",
          ),
          withText({ family: false, literal: "Lab" }, "Lab"),
        ],
      };
      const family = () => {
        const [creators] = buildDisplayTree(zt, {
          expanded: new Set(["creators"]),
          lists: "shape",
        });
        if (creators?.kind !== "value") throw new Error("shape");
        return creators.children!.find((child) => child.label === "family")!;
      };
      const render = async (snippet: string): Promise<string> => {
        const rendered: unknown =
          engine === "liquid"
            ? await createLiquidEngine().parseAndRender(snippet, { zt })
            : new EtaEngine(grantJavaScriptTemplates()).renderString(
                snippet,
                zt,
              );
        return String(rendered);
      };

      it.each([
        { kind: "joined", note: "Personal, Editor" },
        { kind: "loop", note: "\n- Personal\n- Editor" },
      ] as const)(
        "renders the $kind form without the item, as its result says",
        async ({ kind, note }) => {
          const form = fieldForm(family(), { engine, mode: "template" }, kind);
          const rendered = await render(form.snippet);
          expect(rendered).toBe(note);
          expect(form.result).toBe(rendered.replace(/^\n/, ""));
        },
      );
    },
  );

  it("writes a list property as a list in a frontmatter expression", () => {
    const { family } = shapeNodes();
    expect(text(family, "expression")).toBe('zt.authors | map: "family"');
    expect(JSON.parse(text(family, "json-e"))).toEqual({
      $map: { $eval: "zt.authors" },
      "each(author)": { $eval: "author.family" },
    });
  });
});
