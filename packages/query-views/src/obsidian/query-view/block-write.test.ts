import type { MarkdownPostProcessorContext } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";

import { startsLine, writeBlockCode } from "./block-write.ts";

import { openTextFileView } from "#__fixtures__/query-view/open-text-view.ts";

const PATH = "literatures/Paper.md";
const OLD = "views:\n  - type: annotations\n    name: All";
const NEW = "views:\n  - type: annotations\n    name: All\n    sort: []";
const NOTE = `---\nzotero-key: ABCD2345\n---\n# Paper\n\n\`\`\`zotquery\n${OLD}\n\`\`\`\n\nAfter the block.\n`;

function context(
  text: string | null,
  extra: Partial<MarkdownPostProcessorContext> = {},
): MarkdownPostProcessorContext {
  return {
    docId: "doc",
    sourcePath: PATH,
    frontmatter: {},
    addChild: vi.fn(),
    getSectionInfo: () =>
      text === null ? null : { text, lineStart: 5, lineEnd: 9 },
    ...extra,
  };
}

const el = {} as HTMLElement;
const EDIT = { previous: OLD, next: NEW };

describe("startsLine", () => {
  it.each([
    { name: "the note", before: "", is: true },
    { name: "a callout", before: "> ", is: false },
  ])("is $is for a block of one line in $name", ({ before, is }) => {
    const text = `# Paper\n${before}\`\`\`zotquery\n${before}views: []\n`;
    expect(startsLine({ text, lineStart: 1 }, "views: []")).toBe(is);
  });
});

describe("writeBlockCode", () => {
  it("hands the new code to the context's own replaceCode", async () => {
    const host = createObsidianHost({ [PATH]: NOTE });
    const replaceCode = vi.fn();
    await writeBlockCode(
      host.app,
      { ctx: context(NOTE, { replaceCode }), el },
      EDIT,
    );
    expect(replaceCode).toHaveBeenCalledWith(NEW);
    expect(host.text(PATH)).toBe(NOTE);
  });

  it("saves the open note after replaceCode has changed its editor", async () => {
    const host = createObsidianHost({ [PATH]: NOTE });
    const view = openTextFileView(host, host.file(PATH));
    const next = NOTE.replace(OLD, NEW);
    const replaceCode = () => view.edit(next);
    await writeBlockCode(
      host.app,
      { ctx: context(NOTE, { replaceCode }), el },
      EDIT,
    );
    expect(host.text(PATH)).toBe(next);
  });

  it("without replaceCode, rewrites only the block text in the note", async () => {
    const host = createObsidianHost({ [PATH]: NOTE });
    await writeBlockCode(host.app, { ctx: context(NOTE), el }, EDIT);
    expect(host.text(PATH)).toBe(NOTE.replace(OLD, NEW));
  });

  it("uses the opening fence's marker and length to find the closing fence", async () => {
    const previous = "example\n```\n~~~";
    const note = NOTE.replace("```zotquery", "~~~~zotquery")
      .replace("\n```\n", "\n   ~~~~~ \t\n")
      .replace(OLD, previous);
    const host = createObsidianHost({ [PATH]: note });
    const block = { ctx: context(note), el };
    await writeBlockCode(host.app, block, { previous, next: NEW });
    expect(host.text(PATH)).toBe(note.replace(previous, NEW));
  });

  it("inserts new code between adjacent fences in an empty Query Block", async () => {
    const empty = NOTE.replace(`${OLD}\n`, "");
    const host = createObsidianHost({ [PATH]: empty });
    const ctx = context(empty, {
      getSectionInfo: () => ({ text: empty, lineStart: 5, lineEnd: 6 }),
    });
    await writeBlockCode(host.app, { ctx, el }, { previous: "", next: NEW });
    expect(host.text(PATH)).toBe(NOTE.replace(OLD, NEW));
  });

  it("without replaceCode, rewrites the open note's unsaved text", async () => {
    const host = createObsidianHost({ [PATH]: NOTE });
    const view = openTextFileView(host, host.file(PATH));
    const typed = `${NOTE}Typed below.\n`;
    view.edit(typed);
    await writeBlockCode(host.app, { ctx: context(typed), el }, EDIT);
    expect(view.getViewData()).toBe(typed.replace(OLD, NEW));
    expect(host.text(PATH)).toBe(typed.replace(OLD, NEW));
  });

  it("without replaceCode, refuses when the block text changed since it rendered", async () => {
    const host = createObsidianHost({
      [PATH]: NOTE.replace("name: All", "name: Mine"),
    });
    await expect(
      writeBlockCode(host.app, { ctx: context(NOTE), el }, EDIT),
    ).rejects.toThrow();
    expect(host.text(PATH)).toBe(NOTE.replace("name: All", "name: Mine"));
  });

  it("refuses when a line was added inside the Query Block after it rendered", async () => {
    const grown = NOTE.replace(OLD, `${OLD}\n    sort: [title]`);
    const host = createObsidianHost({ [PATH]: grown });
    await expect(
      writeBlockCode(host.app, { ctx: context(NOTE), el }, EDIT),
    ).rejects.toThrow();
    expect(host.text(PATH)).toBe(grown);
  });

  it("without replaceCode, refuses when lines above the block moved it", async () => {
    const moved = NOTE.replace("# Paper\n", "# Paper\nA new line.\n");
    const host = createObsidianHost({ [PATH]: moved });
    await expect(
      writeBlockCode(host.app, { ctx: context(NOTE), el }, EDIT),
    ).rejects.toThrow();
    expect(host.text(PATH)).toBe(moved);
  });

  it("refuses where the block has no place in a note", async () => {
    const host = createObsidianHost({ [PATH]: NOTE });
    const replaceCode = vi.fn();
    await expect(
      writeBlockCode(
        host.app,
        { ctx: context(null, { replaceCode }), el },
        EDIT,
      ),
    ).rejects.toThrow();
    expect(replaceCode).not.toHaveBeenCalled();
    expect(host.text(PATH)).toBe(NOTE);
  });
});
