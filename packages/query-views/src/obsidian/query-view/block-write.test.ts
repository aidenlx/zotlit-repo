import { describe, expect, it } from "vitest";

import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";

import { blockNow, replaceInNote, startsLine } from "./block-write.ts";

import { openTextFileView } from "#__fixtures__/query-view/open-text-view.ts";

const PATH = "literatures/Paper.md";
const OLD = "views:\n  - type: annotations\n    name: All";
const NEW = "views:\n  - type: annotations\n    name: All\n    sort: []";
const BLOCK = `\`\`\`zotquery\n${OLD}\n\`\`\``;
const NOTE = `---\nzotero-key: ABCD2345\n---\n# Paper\n\n${BLOCK}\n\nAfter the block.\n`;
const EDIT = { previous: OLD, next: NEW };
const at = { sourcePath: PATH, seen: { text: NOTE, lineStart: 5 } };

describe("startsLine", () => {
  it.each([
    { name: "the note", before: "", is: true },
    { name: "a callout", before: "> ", is: false },
  ])("is $is for a block of one line in $name", ({ before, is }) => {
    const text = `# Paper\n${before}\`\`\`zotquery\n${before}views: []\n`;
    expect(startsLine({ text, lineStart: 1 }, "views: []")).toBe(is);
  });
});

describe("blockNow", () => {
  const code = "views: []";
  const block = `\`\`\`zotquery\n${code}\n\`\`\``;
  const here = block.replace(code, "HERE");
  const one = { text: `top\n${block}\nend\n`, lineStart: 1 };
  const lower = {
    text: `top\n${block}\nmid\n${block}\nend\n`,
    lineStart: 5,
  };
  it.each([
    { name: "unchanged", seen: one, now: `top\n${here}\nend\n` },
    {
      name: "moved by a longer line above",
      seen: one,
      now: `top line\n${here}\nend\n`,
    },
    {
      name: "with other text above and below",
      seen: one,
      now: `new\ntop\n\n${here}\nother end\n`,
    },
    {
      name: "indented, with a longer closing fence",
      seen: one,
      now: `- ${here.replace("\n```", "\n  ```` ")}\n`,
    },
    {
      name: "the lower of two equal blocks in an unchanged text",
      seen: lower,
      now: `top\n${block}\nmid\n${here}\nend\n`,
    },
    {
      name: "the lower of two equal blocks, with a new text above all of the old one",
      seen: lower,
      now: `---\na: b\n---\ntop\n${block}\nmid\n${here}\nend\n`,
    },
    {
      name: "one of two equal blocks, with a changed line above",
      seen: lower,
      now: `top line\n${block}\nmid\n${block}\nend\n`,
    },
    { name: "gone", seen: one, now: "top\nend\n" },
    {
      name: "with a line added to its code",
      seen: one,
      now: `top\n${block.replace(code, `${code}\nfilters: []`)}\nend\n`,
    },
    {
      name: "the changed one of two equal blocks",
      seen: lower,
      now: `top\n${block}\nmid\n${block.replace(code, "views: [a]")}\nend\n`,
    },
  ])("finds a block that is $name", ({ seen, now }) => {
    const from = now.indexOf("HERE");
    expect(blockNow(now.replace("HERE", code), seen, code)).toEqual(
      from === -1 ? null : { from, to: from + code.length },
    );
  });
});

describe("replaceInNote", () => {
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
    const seen = { text, lineStart: 5 };
    await replaceInNote(host.app, { ...at, seen }, { previous: "", next: NEW });
    expect(host.text(PATH)).toBe(NOTE.replace(OLD, NEW));
  });

  it("leaves a note alone whose block holds other code now", async () => {
    const changed = NOTE.replace("name: All", "name: Mine");
    const host = createObsidianHost({ [PATH]: changed });
    await expect(replaceInNote(host.app, at, EDIT)).rejects.toThrow();
    expect(host.text(PATH)).toBe(changed);
  });
});
