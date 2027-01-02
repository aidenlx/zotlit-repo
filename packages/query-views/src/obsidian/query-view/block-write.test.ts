import { describe, expect, it } from "vitest";

import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";

import {
  belowHeading,
  BlockPane,
  codeStartsLine,
  findCodeRange,
  indentAs,
  inWholeNote,
  replaceInNote,
  saveNote,
} from "./block-write.ts";
import { QueryFileText } from "./query-file-text.ts";

import { openTextFileView } from "#__fixtures__/query-view/open-text-view.ts";
import { openReadingPane } from "#__fixtures__/query-view/reading-pane.ts";

const PATH = "literatures/Paper.md";
const OLD = "views:\n  - type: annotations\n    name: All";
const NEW = "views:\n  - type: annotations\n    name: All\n    sort: []";
const BLOCK = `\`\`\`zotquery\n${OLD}\n\`\`\``;
const NOTE = `---\nzotero-key: ABCD2345\n---\n# Paper\n\n${BLOCK}\n\nAfter the block.\n`;
const EDIT = { previous: OLD, next: NEW };
const at = { sourcePath: PATH, snapshot: { text: NOTE, lineStart: 5 } };

describe("codeStartsLine", () => {
  it.each([
    { name: "the note", before: "", is: true },
    { name: "a callout", before: "> ", is: false },
  ])("is $is for a block of one line in $name", ({ before, is }) => {
    const text = `# Paper\n${before}\`\`\`zotquery\n${before}views: []\n`;
    expect(codeStartsLine({ text, lineStart: 1 }, "views: []")).toBe(is);
  });
});

describe("findCodeRange", () => {
  const code = "views: []";
  const block = `\`\`\`zotquery\n${code}\n\`\`\``;
  const here = block.replace(code, "HERE");
  const one = { text: `top\n${block}\nend\n`, lineStart: 1 };
  const lower = {
    text: `top\n${block}\nmid\n${block}\nend\n`,
    lineStart: 5,
  };
  it.each([
    { name: "unchanged", snapshot: one, now: `top\n${here}\nend\n` },
    {
      name: "moved by a longer line above",
      snapshot: one,
      now: `top line\n${here}\nend\n`,
    },
    {
      name: "with other text above and below",
      snapshot: one,
      now: `new\ntop\n\n${here}\nother end\n`,
    },
    {
      name: "indented, with a longer closing fence",
      snapshot: one,
      now: `- ${here.replace("\n```", "\n  ```` ")}\n`,
    },
    {
      name: "the lower of two equal blocks in an unchanged text",
      snapshot: lower,
      now: `top\n${block}\nmid\n${here}\nend\n`,
    },
    {
      name: "the lower of two equal blocks, with a new text above all of the old one",
      snapshot: lower,
      now: `---\na: b\n---\ntop\n${block}\nmid\n${here}\nend\n`,
    },
    {
      name: "one of two equal blocks, with a changed line above",
      snapshot: lower,
      now: `top line\n${block}\nmid\n${block}\nend\n`,
    },
    {
      name: "one of two equal blocks, because a copy came below it",
      snapshot: one,
      now: `top line\n${block}\n${block}\nend\n`,
    },
    {
      name: "copied below the entire original note",
      snapshot: one,
      now: `${one.text}${block}\n`,
    },
    {
      name: "in a text that the note holds twice now",
      snapshot: one,
      now: `${one.text}${one.text}`,
    },
    { name: "gone", snapshot: one, now: "top\nend\n" },
    {
      name: "with a longer opening fence, so that its code goes on",
      snapshot: one,
      now: `top line\n\`${block}\n\`\`\`\`\nend\n`,
    },
    {
      name: "with a fence added to the last line of its code",
      snapshot: one,
      now: `top line\n${block.replace(code, `${code} \`\`\``)}\nend\n`,
    },
    {
      name: "with a line added to its code",
      snapshot: one,
      now: `top\n${block.replace(code, `${code}\nfilters: []`)}\nend\n`,
    },
    {
      name: "the changed one of two equal blocks",
      snapshot: lower,
      now: `top\n${block}\nmid\n${block.replace(code, "views: [a]")}\nend\n`,
    },
  ])("finds a block that is $name", ({ snapshot, now }) => {
    const from = now.indexOf("HERE");
    expect(findCodeRange(now.replace("HERE", code), snapshot, code)).toEqual(
      from === -1 ? null : { from, to: from + code.length },
    );
  });
});

describe("inWholeNote", () => {
  const block = "```zotquery\nviews: []\n```\n";
  const upper = `# Head\n\n${block}\n`;
  const note = `top\n\n${upper}# Next\n\n${block}`;

  it("does not take the equal block outside of the part for a block that changed", () => {
    const shown = { text: upper, lineStart: 2 };
    const changed = note.replace("views: []", "views: [a]");
    const whole = inWholeNote(shown, note, note.indexOf(upper))!;
    expect(findCodeRange(changed, whole, "views: []")).toBeNull();
  });

  it.each([
    {
      name: "at its offset",
      text: `\n${block}`,
      offset: note.lastIndexOf(`\n${block}`),
      lineStart: 10,
    },
    {
      name: "with no place in the note",
      text: block,
      offset: -1,
      lineStart: null,
    },
    {
      name: "that is not at its offset",
      text: upper,
      offset: 0,
      lineStart: null,
    },
  ])("gives the line of a part $name", ({ text, offset, lineStart }) => {
    expect(inWholeNote({ text, lineStart: 1 }, note, offset)).toEqual(
      lineStart === null ? null : { text: note, lineStart },
    );
  });
});

describe("belowHeading", () => {
  it.each(["\n", "\r\n"])(
    "gives the line after a heading that ends with %j",
    (newline) => {
      const above = `top${newline}`;
      const heading = "# Head";
      const place = (offset: number) => ({ line: 1, col: 0, offset });
      const position = {
        start: place(above.length),
        end: place(above.length + heading.length),
      };
      const text = `${above}${heading}${newline}body`;
      const current = { heading: "Head", level: 1, position };
      expect(text.slice(belowHeading(text, { current }))).toBe("body");
    },
  );
});

describe("indentAs", () => {
  it.each([
    {
      name: "a list",
      previous: "\n  views:\n    - type: table",
      code: "  a:\n\n    - b",
    },
    {
      name: "the note",
      previous: "views:\n  - type: table",
      code: "a:\n\n  - b",
    },
  ])("gives the code the indentation of $name", ({ previous, code }) => {
    expect(indentAs(previous, "a:\n\n  - b")).toBe(code);
  });
});

describe("replaceInNote", () => {
  it("leaves a sync edit on disk while the open editor still shows the old query", async () => {
    const host = createObsidianHost({ [PATH]: NOTE });
    const view = host.openInEditor(host.file(PATH));
    const changed = NOTE.replace("name: All", "name: Replaced");
    host.vault.contents.set(PATH, changed);
    await expect(replaceInNote(host.app, at, EDIT)).rejects.toThrow();
    expect(view.getViewData()).toBe(NOTE);
    expect(host.text(PATH)).toBe(changed);
  });

  it("changes only the code of the block in the unsaved text of an open note", async () => {
    const host = createObsidianHost({ [PATH]: NOTE });
    const view = openTextFileView(host, host.file(PATH));
    const typed = NOTE.replace("# Paper", "# Paper with a longer title");
    view.edit(typed);
    await replaceInNote(host.app, at, EDIT);
    expect(view.getViewData()).toBe(typed.replace(OLD, NEW));
    expect(host.text(PATH)).toBe(typed.replace(OLD, NEW));
  });

  it("starts a line for the closing fence of an empty block", async () => {
    const text = NOTE.replace(`${OLD}\n`, "");
    const host = createObsidianHost({ [PATH]: text });
    const snapshot = { text, lineStart: 5 };
    await replaceInNote(
      host.app,
      { ...at, snapshot },
      { previous: "", next: NEW },
    );
    expect(host.text(PATH)).toBe(NOTE.replace(OLD, NEW));
  });

  it("leaves a note alone whose block holds other code now", async () => {
    const changed = NOTE.replace("name: All", "name: Mine");
    const host = createObsidianHost({ [PATH]: changed });
    await expect(replaceInNote(host.app, at, EDIT)).rejects.toThrow();
    expect(host.text(PATH)).toBe(changed);
  });
});

it("saves a filter from the second Live Preview editor while the first still has the previous text", async () => {
  const host = createObsidianHost({ [PATH]: NOTE });
  const file = host.file(PATH);
  host.openInEditor(file);
  const right = host.openInEditor(file);
  const edited = NOTE.replace(
    OLD,
    `${OLD}\n    filters: 'comment.icontains("de")'`,
  );
  right.edit(edited);
  await saveNote(host.app, PATH, right);
  expect(host.text(PATH)).toBe(edited);
});

describe("BlockPane in Reading view", () => {
  const code = (year: string) => `filters: date.year == ${year}`;
  const note = (year: string) => NOTE.replace(OLD, code(year));
  const edit = (from: string, to: string) => ({
    previous: code(from),
    next: code(to),
  });
  const stays = new AbortController().signal;

  it("keeps the block during quick edits, and saves those that come while one waits for the draw as one", async () => {
    const host = createObsidianHost({ [PATH]: note("2") });
    const reading = openReadingPane(host, PATH);
    const pane = new BlockPane(host.app, reading.block);
    const saved: (string | undefined)[] = [];
    host.vault.on("modify", () => saved.push(host.text(PATH)));
    let previous = code("2");
    const text = new QueryFileText({
      write: async (next) => {
        const change = { previous, next };
        previous = next;
        if (await pane.tryWrite(change, stays)) await saveNote(host.app, PATH);
        else await replaceInNote(host.app, at, change);
      },
    });
    text.give(previous);
    for (const year of ["20", "202"]) text.edit(code(year), null);
    await Promise.race([reading.firstFrameRequested, text.flush()]);
    for (const year of ["2023", "2024"]) text.edit(code(year), null);
    await text.flush();
    reading.draw();
    expect(reading.builds).toBe(1);
    expect(saved).toEqual([note("20"), note("202"), note("2024")]);
  });

  it.each([
    { what: "pane", state: "has no width" },
    { what: "window", state: "is hidden" },
  ] as const)(
    "leaves a quick edit to the note when its $what $state before the draw",
    async ({ what }) => {
      const host = createObsidianHost({ [PATH]: note("2") });
      const reading = openReadingPane(host, PATH);
      const pane = new BlockPane(host.app, reading.block);
      await pane.tryWrite(edit("2", "20"), stays);
      const quick = pane.tryWrite(edit("20", "202"), stays);
      reading.hide(what);
      expect(await quick).toBe(false);
    },
  );

  it("leaves a quick edit to the note when its window closes before the draw", async () => {
    const host = createObsidianHost({ [PATH]: note("2") });
    const reading = openReadingPane(host, PATH);
    const pane = new BlockPane(host.app, reading.block);
    const left = new AbortController();
    await pane.tryWrite(edit("2", "20"), left.signal);
    const quick = pane.tryWrite(edit("20", "202"), left.signal);
    reading.hide("closed");
    left.abort();
    expect(await quick).toBe(false);
    expect(reading.view.getViewData()).toBe(note("20"));
  });
});
