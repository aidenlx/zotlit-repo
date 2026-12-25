import type { TypedSearch } from "#core/query-view/typed-search.ts";
import { describe, expect, it, vi } from "@effect/vitest";
import { TFile } from "obsidian";

import type { BlockSlot } from "./block-searches.ts";
import {
  blockPlace,
  BlockSearches,
  followBlock,
  queryBlocks,
} from "./block-searches.ts";

import { parseQueryFile } from "#core/query-view/query-file.ts";
import { savedSearch } from "#core/query-view/typed-search.ts";

describe("queryBlocks and blockPlace", () => {
  const block = (name: string, fence = "```") =>
    `${fence}zotquery\nviews: ${name}\n${fence}`;
  const [a, b, c] = [block("A"), block("B", "~~~~"), block("C")];
  const text = `top\n${a}\n\`\`\`js\nx\n\`\`\`\n- one\n${b}\n- two\n${c}\nend`;

  it("reads the source of each Query Block", () => {
    expect(queryBlocks(text)).toEqual([a, b, c]);
  });

  it.each([
    { name: "the first block", lineStart: 1, lineEnd: 3, at: 0 },
    { name: "a block below others", lineStart: 8, lineEnd: 10, at: 1 },
    { name: "a list with two blocks", lineStart: 7, lineEnd: 14, at: null },
  ])("finds $name", ({ lineStart, lineEnd, at }) => {
    expect(blockPlace({ text, lineStart, lineEnd })?.at ?? null).toBe(at);
  });
});

/** Each letter is the source of one block. */
const blocksOf = (letters: string) => letters.split("");

describe("followBlock", () => {
  it.each([
    { name: "the same text", from: "AB", at: 1, to: "AB", is: 1 },
    { name: "a new block above", from: "AB", at: 0, to: "XAB", is: 1 },
    { name: "a block above that went", from: "AB", at: 1, to: "B", is: 0 },
    { name: "a move", from: "AB", at: 0, to: "BA", is: 1 },
    { name: "an edit", from: "AB", at: 1, to: "AX", is: 1 },
    { name: "an edit of each block", from: "AB", at: 1, to: "XY", is: 1 },
    { name: "its removal", from: "AB", at: 0, to: "B", is: "gone" },
    {
      name: "its removal with an edit of the other block",
      from: "AB",
      at: 0,
      to: "X",
      is: "gone",
    },
    {
      name: "its removal with a new block below",
      from: "AB",
      at: 0,
      to: "BX",
      is: "gone",
    },
    { name: "a copy of it", from: "AB", at: 0, to: "AAB", is: "equal" },
    { name: "an edit of its copy", from: "AA", at: 1, to: "XA", is: "equal" },
  ])("$name: $from to $to", ({ from, at, to, is }) => {
    const place = { blocks: blocksOf(from), at };
    const kept = { source: from[at]!, place };
    expect(followBlock(kept, blocksOf(to))).toBe(is);
  });
});

describe("the unsaved searches of the query blocks", () => {
  const paneOf = (isConnected = true) => ({ isConnected }) as HTMLElement;
  const pane = paneOf();
  const note = new TFile();
  const slotOf = (
    blocks: string,
    at: number,
    where: Partial<BlockSlot> = {},
  ): BlockSlot => ({
    pane,
    note,
    place: { blocks: blocksOf(blocks), at },
    ...where,
  });
  const [view] = parseQueryFile("views:\n  - name: Papers").views;
  const typed: TypedSearch = savedSearch({ ...view!, search: "stress" }, null);

  const keptIn = (where?: Partial<BlockSlot>) => {
    const lost: TypedSearch[] = [];
    const searches = new BlockSearches((search) => lost.push(search));
    const block = {
      slot: slotOf("AB", 0, where) as BlockSlot | null,
      dropSearch: vi.fn(),
    };
    searches.keep(block, typed);
    return { searches, block, lost };
  };

  it.each([
    { name: "its place", slot: slotOf("XB", 0), taken: typed },
    { name: "another block", slot: slotOf("AB", 1), taken: null },
    {
      name: "another pane",
      slot: slotOf("AB", 0, { pane: paneOf() }),
      taken: null,
    },
    {
      name: "a new note at the same path",
      slot: slotOf("AB", 0, { note: new TFile() }),
      taken: null,
    },
  ])("of a block that unloaded, asked from $name", ({ slot, taken }) => {
    const { searches, block, lost } = keptIn();
    searches.release(block);
    searches.follow(new TFile(), []);
    expect(searches.take(slot)).toBe(taken);
    expect(lost).toEqual([]);
  });

  it("go to one block only", () => {
    const { searches, block } = keptIn();
    searches.release(block);
    searches.take(slotOf("AB", 0));
    expect(searches.take(slotOf("AB", 0))).toBeNull();
  });

  it("go away when the block saves or drops its text", () => {
    const { searches, block } = keptIn();
    searches.keep(block, null);
    expect(searches.take(slotOf("AB", 0))).toBeNull();
  });

  it("stay with a block that is still in the note, below a new one", () => {
    const { searches, block } = keptIn();
    block.slot = slotOf("CAB", 1);
    expect(searches.take(slotOf("CAB", 0))).toBeNull();
    expect(searches.take(slotOf("CXB", 1))).toBe(typed);
  });

  it("go away, also from the screen, when a removed block now shows for an equal one", () => {
    const { searches, block, lost } = keptIn({
      place: { blocks: blocksOf("AA"), at: 0 },
    });
    block.slot = slotOf("A", 0);
    searches.keep(block, typed);
    searches.follow(note, blocksOf("A"));
    expect(block.dropSearch).toHaveBeenCalledOnce();
    expect(lost).toEqual([typed]);
  });

  it("go away with a removed block, before another one takes its place", () => {
    const { searches, block, lost } = keptIn();
    searches.release(block);
    searches.follow(note, blocksOf("B"), { saved: true });
    expect(searches.take(slotOf("XB", 0))).toBeNull();
    expect(lost).toEqual([typed]);
  });

  it.each([
    { name: "comes back", to: "BA", at: 1, taken: typed },
    { name: "leaves its place to another one", to: "XB", at: 0, taken: null },
  ])(
    "wait for the save of the note when a cut block $name",
    ({ to, at, taken }) => {
      const { searches, block, lost } = keptIn();
      searches.release(block);
      searches.follow(note, blocksOf("B"));
      expect(searches.take(slotOf(to, at))).toBe(taken);
      expect(lost).toEqual([]);
      searches.follow(note, blocksOf(to), { saved: true });
      expect(lost).toEqual(taken ? [] : [typed]);
    },
  );

  it("go away when the element of the block moves to an equal one", () => {
    const { searches, block, lost } = keptIn({
      place: { blocks: blocksOf("AA"), at: 0 },
    });
    searches.dropMoved(pane);
    expect(lost).toEqual([]);
    block.slot = slotOf("AA", 1);
    searches.dropMoved(paneOf());
    expect(lost).toEqual([]);
    searches.dropMoved(pane);
    expect(block.dropSearch).toHaveBeenCalledOnce();
    expect(lost).toEqual([typed]);
  });

  it("go away when the note gets an equal block that the pane does not show yet", () => {
    const { searches, lost } = keptIn();
    searches.follow(note, blocksOf("AAB"));
    expect(lost).toEqual([typed]);
  });

  it("go away in silence when the pane is closed", () => {
    const closed = paneOf(false);
    const { searches, lost } = keptIn({ pane: closed });
    searches.follow(note, blocksOf("B"), { saved: true });
    expect(searches.take(slotOf("XB", 0, { pane: closed }))).toBeNull();
    expect(lost).toEqual([]);
  });

  it("stay with a block in a pane that shows a part of the note", () => {
    const { searches, block, lost } = keptIn();
    searches.follow(note, blocksOf("CXBD"));
    block.slot = null;
    expect(searches.take(slotOf("XB", 0))).toBe(typed);
    expect(lost).toEqual([]);
  });

  it("stay when another pane shows a part of the note", () => {
    const { searches, block, lost } = keptIn();
    searches.release(block);
    searches.take(slotOf("B", 0, { pane: paneOf() }));
    expect(searches.take(slotOf("XB", 0))).toBe(typed);
    expect(lost).toEqual([]);
  });
});
