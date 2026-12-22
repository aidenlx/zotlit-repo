import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";

import { anyOf, stringMatching } from "@zotlit/shared/__fixtures__/matchers";
import {
  CONTRACT_VERSION,
  templateSlotsForRoot,
} from "@zotlit/shared/template-contract";

import annotationSchema from "./generated/annotation.schema.json";
import citationSchema from "./generated/citation.schema.json";
import filenameSchema from "./generated/filename.schema.json";
import ir from "./generated/ir.json";
import runtimeIr from "./generated/ir.runtime.json";
import noteSchema from "./generated/note.schema.json";

const schemas = {
  note: noteSchema,
  annotation: annotationSchema,
  filename: filenameSchema,
  citation: citationSchema,
};

describe("contract artifacts", () => {
  it("extracts every root and stamps the shared contract version", () => {
    expect(ir.contractVersion).toBe(CONTRACT_VERSION);
    expect(ir.roots).toEqual({
      note: {
        type: "NoteTemplateContext",
        templates: templateSlotsForRoot("note"),
        references: [
          { owner: "TemplateAnnotation", member: "parentItem", path: "zt" },
        ],
      },
      annotation: {
        type: "AnnotationTemplateContext",
        templates: templateSlotsForRoot("annotation"),
        references: [],
      },
      filename: {
        type: "TemplateFilenameItemData",
        templates: templateSlotsForRoot("filename"),
        references: [],
      },
      citation: {
        type: "CitationTemplateData",
        templates: templateSlotsForRoot("citation"),
        references: [],
      },
    });
    for (const [root, schema] of Object.entries(schemas)) {
      expect(schema.$id).toBe(
        `urn:zotlit:template-contract:v${CONTRACT_VERSION}:${root}`,
      );
    }
  });

  it("compiles every root as a draft 2020-12 schema", () => {
    const ajv = new Ajv2020({ strict: true });
    for (const schema of Object.values(schemas)) {
      expect(() => ajv.compile(schema)).not.toThrow();
    }
  });

  it("resolves the JSDoc links of each schema description", () => {
    for (const schema of Object.values(schemas)) {
      expect(JSON.stringify(schema)).not.toContain("{@link");
    }
  });

  it("keeps emitter-only and documentation payloads out of the runtime IR", () => {
    expect(runtimeIr).not.toHaveProperty("itemTypes");
    const text = JSON.stringify(runtimeIr);
    expect(text).not.toMatch(/"(?:description|examples)":/);
  });
});

describe("per-item-type fields", () => {
  const branches = filenameSchema.$defs.TemplateFilenameItemData.oneOf;

  it("emits one closed branch, with its own fields, per regular upstream Zotero item type", () => {
    expect(branches).toHaveLength(Object.keys(ir.itemTypes).length);
    expect(
      filenameSchema.$defs.TemplateFilenameItemData.unevaluatedProperties,
    ).toBe(false);
    expect(
      branches.map(({ properties }) => properties.itemType.const),
    ).not.toContain("annotation");

    const fieldsOf = (itemType: string) =>
      branches.find(({ properties }) => properties.itemType.const === itemType)!
        .properties;
    expect(fieldsOf("journalArticle")).toHaveProperty("journalAbbreviation");
    expect(fieldsOf("bookSection")).not.toHaveProperty("journalAbbreviation");
  });

  it("applies Zotero base-field aliases and zt renames", () => {
    expect(ir.itemTypes.blogPost).not.toContain("blogTitle");
    expect(ir.itemTypes.blogPost).not.toContain("websiteType");
    expect(ir.itemTypes.blogPost).toEqual(
      expect.arrayContaining(["publicationTitle", "containerTitle", "type"]),
    );
  });
});

describe("serialized forms", () => {
  const properties = filenameSchema.$defs.TemplateFilenameItemData.properties;

  it("gives each helper its evaluated form, and the inert branch only to an inert-capable one", () => {
    expect(properties.noteLink.oneOf).toHaveLength(1);
    expect(properties.noteLink.oneOf[0]).toMatchObject({
      type: "object",
      properties: {
        $helper: { const: "noteLink" },
        signature: {
          const: "(alias?: string, subpath?: string) => string | null",
        },
        value: { type: ["string", "null"] },
        error: { type: "string" },
      },
      required: ["$helper", "signature", "value"],
      additionalProperties: false,
    });
    const imgLink =
      annotationSchema.$defs.AnnotationTemplateContext.properties.imgLink
        .anyOf[0]!;
    expect(imgLink.oneOf![0]!.properties.$helper).toEqual({
      const: "imgLink",
    });
    expect(imgLink.oneOf).toHaveLength(2);
    expect(imgLink.oneOf![1]).toEqual({
      type: "object",
      properties: { $inert: { type: "string" } },
      required: ["$inert"],
      additionalProperties: false,
    });
  });

  it("serializes Temporal values as strings and shared cycles as ref-marker unions", () => {
    expect(properties.dateAdded).toMatchObject({ type: "string" });
    const parentItem = noteSchema.$defs.TemplateAnnotation.properties
      .parentItem as { oneOf: unknown[]; description: string };
    expect(parentItem.oneOf).toEqual([
      {
        type: "object",
        properties: { $ref: { const: "zt" } },
        required: ["$ref"],
        additionalProperties: false,
      },
      { type: "null" },
    ]);
    expect(parentItem.description).toMatch(/\S/);
    expect(
      JSON.stringify(
        annotationSchema.$defs.AnnotationTemplateContext.properties.parentItem,
      ),
    ).not.toContain('"$ref":{"const":"zt"}');
  });

  it("drops the non-enumerable toString from every shape", () => {
    expect(JSON.stringify(filenameSchema.$defs)).not.toContain('"toString"');
  });
});

interface JsonSchemaObject {
  properties?: Record<string, unknown>;
  [key: string]: unknown;
}

describe("no orphan $defs", () => {
  it("references every $defs key from elsewhere in the document", () => {
    for (const schema of Object.values(schemas)) {
      const defs = schema.$defs as Record<string, unknown>;
      for (const name of Object.keys(defs)) {
        const { [name]: _own, ...otherDefs } = defs;
        const text = JSON.stringify({ ...schema, $defs: otherDefs });
        const refToken = `"#/$defs/${name}"`;
        const occurrences = text.split(refToken).length - 1;
        expect(occurrences, `${String(schema.$id)}: ${name}`).toBeGreaterThan(
          0,
        );
      }
    }
  });
});

describe("item-fields index-signature prose", () => {
  const owners = [
    "NoteTemplateContext",
    "TemplateParentItemData",
    "TemplateRelatedItem",
    "TemplateFilenameItemData",
  ];

  it("tells of the other Zotero fields in the IR and in the owning $defs entry", () => {
    for (const owner of owners) {
      const type = ir.types[owner as keyof typeof ir.types] as {
        additional?: { description?: string };
      };
      expect(type.additional?.description, owner).toMatch(
        /Item-type-specific Zotero fields beyond the typed ones above/,
      );
    }
    for (const [root, schema] of Object.entries(schemas)) {
      for (const owner of owners) {
        const def = (schema.$defs as Record<string, JsonSchemaObject>)[owner];
        if (!def) continue;
        expect(def.description, `${owner} in ${root}`).toMatch(
          /Item-type-specific Zotero fields beyond the typed ones above/,
        );
      }
    }
  });
});

describe("docs data", () => {
  const nodes = [...walkIR(ir)];

  it("keeps doc-tag text out of descriptions", () => {
    for (const node of nodes) {
      if (typeof node.description !== "string") continue;
      expect(node.description).not.toMatch(/@example|@ztFilter/);
    }
    expect(ir.types.TemplateAnnotation.description).toBeTypeOf("string");
  });

  it("names the Liquid filter of every helper", () => {
    const helpers = nodes.filter((node) => node.kind === "helper");
    expect(helpers.length).toBeGreaterThan(0);
    for (const helper of helpers) {
      expect(helper.filter, `helper ${String(helper.name)}`).toBeTypeOf(
        "string",
      );
    }
    expect([
      ...new Set(
        helpers.map(
          (helper) => `${String(helper.name)}/${String(helper.filter)}`,
        ),
      ),
    ]).toEqual(
      expect.arrayContaining([
        "noteLink/note_link",
        "fileLink/file_link",
        "imgLink/img_link",
      ]),
    );
  });

  it("carries every @example block as a structured example", () => {
    const documented = nodes.filter((node) => node.examples !== undefined);
    expect(documented.length).toBeGreaterThan(0);
    for (const node of documented) {
      expect(node.examples, `member ${String(node.name)}`).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: anyOf(String) }),
        ]),
      );
    }
    expect(
      documented.find((node) => node.name === "dateAdded")?.examples,
    ).toEqual([
      { lang: "liquid", code: '{{ zt.dateAdded | date: "%Y-%m-%d" }}' },
    ]);
  });

  it("keeps docs-only fields out of the JSON Schemas", () => {
    for (const schema of Object.values(schemas)) {
      expect(JSON.stringify(schema)).not.toMatch(/"(?:examples|filter)":/);
    }
  });
});

function* walkIR(value: unknown): Generator<Record<string, unknown>> {
  if (Array.isArray(value)) {
    for (const item of value) yield* walkIR(item);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  yield value as Record<string, unknown>;
  for (const child of Object.values(value)) yield* walkIR(child);
}

describe("citation root schema", () => {
  it("literalizes both Citation Variants, documented and in declaration order", () => {
    const options = citationSchema.$defs.CitationVariant.oneOf;
    expect(options.map(({ const: value }) => value)).toEqual(["main", "alt"]);
    for (const option of options) {
      expect(option.description).toMatch(/\S/);
    }
  });

  it("keeps a cited item open for the Zotero fields beyond the typed ones", () => {
    expect(
      citationSchema.$defs.TemplateCiteItemData.additionalProperties,
    ).toMatchObject({
      description: stringMatching(/Additional Zotero fields/),
    });
  });
});
