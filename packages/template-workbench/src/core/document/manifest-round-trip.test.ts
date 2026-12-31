import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import type { WorkbenchSliceId } from "./controller.ts";
import { WorkbenchDocumentController } from "./controller.ts";
import { sliceShownText, SliceSync, workbenchSlice } from "./slice.ts";

import { headlessEditor } from "#core/language/__fixtures__.ts";

const TYPED = [
  "{{ zt.title }}: notes",
  "a: b",
  "*x",
  "&x",
  "!x",
  "- x",
  "'x",
  '"x',
  "#x",
  "x #y",
  "? x",
  "[x]",
  "{x}",
  "%x",
  "@x",
  "`x",
  "|x",
  ">x",
  "x\\y",
  "it's",
  'say "hi"',
  "true",
  "null",
  "123",
  "~",
  " lead",
  "  two",
  "trail ",
  "",
  "é ✓",
  "a\nb",
  "a\n\nb",
];

type Target = "description" | "filename" | "key" | "expr";

const COLUMN: Record<Target, number> = {
  description: 0,
  filename: 0,
  key: 4,
  expr: 4,
};

function spellings(target: Target): Record<string, string> {
  const indent = " ".repeat(COLUMN[target] + 2);
  return {
    plain: "old",
    single: "'old'",
    double: '"old"',
    strip: `|-\n${indent}old`,
    clip: `|\n${indent}old`,
    keep: `|+\n${indent}old`,
    "folded strip": `>-\n${indent}old`,
    folded: `>\n${indent}old`,
    "indent header": `|2-\n${indent}old`,
  };
}

function profile(target: Target, spelling: string): string {
  const fields: Record<Target, string> = {
    description: "old",
    filename: "old",
    key: "old",
    expr: "old",
    [target]: spelling,
  };
  return [
    "---",
    "id: reading",
    "name: Reading notes",
    "version: 1.0.0",
    "contract: 2",
    `description: ${fields.description}`,
    `filename: ${fields.filename}`,
    "language: liquid",
    "frontmatter:",
    `  - key: ${fields.key}`,
    `    expr: ${fields.expr}`,
    "---",
    "# {{ zt.title }}",
    "",
    "--- zotlit:annotation ---",
    "> {{ zt.text }}",
    "",
  ].join("\n");
}

function storedManifest(source: string) {
  const end = source.search(/\r?\n---\r?\n/);
  if (!source.startsWith("---") || end < 0)
    throw new Error(`No manifest in ${source}`);
  const manifest = source.slice(source.indexOf("\n") + 1, end);
  try {
    parse(manifest);
  } catch (error) {
    throw new Error(
      `the stored manifest no longer parses: ${(error as Error).message}\n${manifest}`,
    );
  }
  return parse(manifest) as {
    description: unknown;
    filename: unknown;
    frontmatter: { key: unknown; expr?: unknown; value?: unknown }[];
  };
}

function storedValue(source: string, target: Target): unknown {
  const manifest = storedManifest(source);
  if (target === "key" || target === "expr")
    return manifest.frontmatter[0]![target];
  return manifest[target];
}

function plainHolds(text: string): boolean {
  if (text === "") return false;
  try {
    return (
      (parse(`k: ${text}`, { logLevel: "error" }) as { k: unknown }).k === text
    );
  } catch {
    return false;
  }
}

function typeInto(
  controller: WorkbenchDocumentController,
  id: WorkbenchSliceId,
  text: string,
): void {
  using pane = headlessEditor(
    {
      doc: sliceShownText(controller, id),
      extensions: workbenchSlice(controller, id),
    },
    [(view) => new SliceSync(view, controller, id)],
  );
  pane.view.dispatch({
    changes: { from: 0, to: pane.view.state.doc.length, insert: text },
    selection: { anchor: text.length },
    userEvent: "input.type",
  });
}

interface Writer {
  readonly target: Target;
  /** The pane opens a block value as a block and keeps it one. */
  readonly keepsBlock?: boolean;
  /** The pane takes no line break. */
  readonly singleLine?: boolean;
  readonly write: (
    controller: WorkbenchDocumentController,
    text: string,
  ) => void;
}

const WRITERS: Record<string, Writer> = {
  manifestKeyEdit: {
    target: "description",
    write: (controller, text) =>
      expect(controller.setManifestKey("description", text)).toBe(true),
  },
  manifestValueEdit: {
    target: "description",
    write: (controller, text) =>
      expect(controller.setManifestValue(["description"], text)).toBe(true),
  },
  managedEntryEdit: {
    target: "key",
    write: (controller, text) =>
      expect(
        controller.editManagedEntry({
          action: "set",
          position: 1,
          field: "key",
          value: text,
        }),
      ).toBe(true),
  },
  "note name pane": {
    target: "filename",
    keepsBlock: true,
    singleLine: true,
    write: (controller, text) => typeInto(controller, "filename", text),
  },
  "property rule pane": {
    target: "expr",
    write: (controller, text) => typeInto(controller, "entry:1", text),
  },
};

const CASES = Object.entries(WRITERS).flatMap(([writer, { target }]) =>
  Object.entries(spellings(target)).flatMap(([style, spelling]) =>
    ["\n", "\r\n"].map((lineBreak) => ({
      writer,
      style,
      spelling,
      lineBreak,
      eol: lineBreak === "\n" ? "LF" : "CRLF",
    })),
  ),
);

/** The value a pane's text stands for in a block whose header chomps as `spelling`'s does. */
function blockValue(text: string, spelling: string): string {
  const head = spelling.split("\n", 1)[0]!;
  if (head.includes("-")) return text;
  return text === "" && !head.includes("+") ? text : `${text}\n`;
}

describe("reader text in the profile manifest", () => {
  it.each(CASES)(
    "$writer stores each typed text over a $style value ($eol)",
    ({ writer, spelling, lineBreak }) => {
      const { target, write, keepsBlock, singleLine } = WRITERS[writer]!;
      const block = keepsBlock === true && /^[|>]/.test(spelling);
      const before = profile(target, spelling).replaceAll("\n", lineBreak);
      const stored = spelling.replaceAll("\n", lineBreak);
      const from = before.indexOf(`${target}: ${stored}`) + target.length + 2;
      const after = before.length - from - stored.length;

      for (const text of TYPED) {
        if (singleLine && text.includes("\n")) continue;
        const controller = new WorkbenchDocumentController(before);
        write(controller, text);
        const { source } = controller;
        const written = source.slice(from, source.length - after);

        expect(
          source.slice(0, from) + source.slice(source.length - after),
          `bytes outside the value changed when ${JSON.stringify(text)} was written`,
        ).toBe(before.slice(0, from) + before.slice(before.length - after));
        expect(
          storedValue(source, target),
          `YAML reads ${JSON.stringify(written)} back as other text than ${JSON.stringify(text)}`,
        ).toBe(block ? blockValue(text, spelling) : text);
        const quote =
          stored.startsWith("'") && !text.includes("\n") ? "'" : '"';
        const [spelled, expected, why] = block
          ? [
              /^[|>]/.test(written),
              true,
              `the block note name became ${JSON.stringify(written)} for ${JSON.stringify(text)}`,
            ]
          : stored.startsWith("'") || stored.startsWith('"')
            ? [
                written[0],
                quote,
                `the author's ${stored[0]} quoting was not kept for ${JSON.stringify(text)}`,
              ]
            : plainHolds(text)
              ? [
                  written,
                  text,
                  `plain YAML holds ${JSON.stringify(text)}, yet it was quoted`,
                ]
              : [
                  written[0],
                  text.includes("\n") ? '"' : "'",
                  `single quotes hold ${JSON.stringify(text)}, yet it was spelled ${written}`,
                ];
        expect(spelled, why).toBe(expected);
      }
    },
  );
});
