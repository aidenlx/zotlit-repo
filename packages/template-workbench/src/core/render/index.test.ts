import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";

import annotationSchema from "@zotlit/db/contract/annotation.schema.json";
import filenameSchema from "@zotlit/db/contract/filename.schema.json";
import noteSchema from "@zotlit/db/contract/note.schema.json";

import {
  restoreTemplateData,
  SAMPLE_ANNOTATIONS,
  SAMPLE_ITEMS,
} from "./index.ts";

describe("Sample Items", () => {
  it("validates every root against the current contract artifacts", () => {
    const ajv = new Ajv2020({ strict: true });
    const note = ajv.compile(noteSchema);
    const filename = ajv.compile(filenameSchema);
    const annotation = ajv.compile(annotationSchema);

    for (const sample of SAMPLE_ITEMS) {
      expect(note(sample.roots.note)).toBe(true);
      expect(filename(sample.roots.filename)).toBe(true);
      for (const root of sample.roots.annotations) {
        expect(annotation(root)).toBe(true);
      }
    }
    expect(SAMPLE_ANNOTATIONS.map(({ root }) => root.type)).toEqual([
      "highlight",
      "underline",
      "note",
      "text",
      "image",
      "ink",
    ]);
    for (const example of SAMPLE_ANNOTATIONS) {
      expect(annotation(example.root)).toBe(true);
      expect(() =>
        restoreTemplateData(example.root, example.descriptors),
      ).not.toThrow();
    }
  });

  it("restores dates, graph references, string values, and link arguments", () => {
    const root = restoreTemplateData(
      {
        dateAdded: "2026-01-02T03:04:05Z",
        author: { fullName: "Mara Rivera" },
        noteLink: {
          $helper: "noteLink",
          signature: "(alias?: string, subpath?: string) => string | null",
          value: "[[Notes/Paper#page=7|Paper]]",
        },
        parentItem: { $ref: "zt" },
      },
      {
        stringCoercions: [{ path: ["author"], value: "Mara Rivera" }],
        temporalValues: [{ path: ["dateAdded"], type: "Temporal.Instant" }],
        graphReferences: [{ path: ["parentItem"], target: [] }],
        removedFields: [],
      },
    );

    expect(root.dateAdded).toBeInstanceOf(Temporal.Instant);
    expect(String(root.author)).toBe("Mara Rivera");
    expect(root.parentItem).toBe(root);
    expect((root.noteLink as () => unknown)()).toBe(
      "[[Notes/Paper#page=7|Paper]]",
    );
    expect(
      (root.noteLink as (alias?: string, subpath?: string) => unknown)(
        "Source",
        "Summary",
      ),
    ).toBe("[[Notes/Paper#Summary|Source]]");
  });

  it("restores nested references and coercion at every serialized path", () => {
    const root = restoreTemplateData(
      {
        attachments: [{ filename: "paper.pdf" }],
        annotation: {
          parentAttachment: { $ref: "zt.attachments[0]" },
        },
      },
      {
        stringCoercions: [
          { path: ["attachments", 0], value: "paper.pdf" },
          {
            path: ["annotation", "parentAttachment"],
            value: "paper.pdf",
          },
        ],
        temporalValues: [],
        graphReferences: [
          {
            path: ["annotation", "parentAttachment"],
            target: ["attachments", 0],
          },
        ],
        removedFields: [],
      },
    );

    const attachment = (root.attachments as Record<string, unknown>[])[0]!;
    const annotation = root.annotation as Record<string, unknown>;
    expect(annotation.parentAttachment).toBe(attachment);
    expect((attachment as { toString(): string }).toString()).toBe("paper.pdf");
    expect(
      (annotation.parentAttachment as { toString(): string }).toString(),
    ).toBe("paper.pdf");
  });
});
