// The citation groups of a note, in document order, with what Pandoc resolves at the end of the document (runF).
import type { Block, CiteItem, Inline, Mode } from "./ast.ts";
import { push, trim } from "./ast.ts";
import type { Locator } from "./locator.ts";
import { parseLocator } from "./locator.ts";
import type { Extensions } from "./parser.ts";
import { Parser } from "./parser.ts";
import type { Source } from "./source.ts";
import { noteSource } from "./source.ts";

export interface GroupItem {
  readonly noteNum: number;
  readonly id: string;
  readonly mode: Mode;
  /** Offset of the `@`. */
  readonly start: number;
  readonly end: number;
  readonly prefix: Inline[];
  readonly suffix: Inline[];
  readonly locator: Locator | null;
}
export interface Group {
  readonly inFootnote?: true;
  readonly start: number;
  readonly end: number;
  readonly items: GroupItem[];
}

export function scanCitations(note: string, ext: Extensions): Group[] {
  return citationsOf(noteSource(note), ext);
}
export function citationsOf(source: Source, ext: Extensions): Group[] {
  return resolveCitations(source, ext).groups;
}

export function resolveCitations(
  source: Source,
  ext: Extensions,
  placement = false,
) {
  const parser = new Parser(source, ext);
  return new Resolver(parser, placement ? parser.document() : parser.blocks());
}

// Pandoc trims these after it knows what a reference became.
const TRIMMED = new Set([
  "SingleQuoted",
  "DoubleQuoted",
  "Strikeout",
  "Mark",
  "Link",
  "Image",
]);

export function readBlocks(text: string, ext: Extensions) {
  const parser = new Parser(noteSource(text), ext);
  return new Resolver(parser, parser.document()).resolved;
}
class Resolver {
  readonly resolved: Block[];
  readonly groups: Group[] = [];
  readonly footnotes = new Map<number, { to: number; reference: number }>();
  readonly unusedFootnotes = new Map<number, number>();
  readonly #parser: Parser;
  readonly #seen = new Set<number>();
  #number: number | undefined;
  #inNote = false;
  #inlineNoteDepth = 0;

  constructor(parser: Parser, blocks: Block[]) {
    this.#parser = parser;
    for (let note = parser.st.notes; note; note = note.next)
      this.unusedFootnotes.set(note.value.from, note.value.to);
    this.resolved = this.#blocks(blocks);
  }
  #blocks(blocks: Block[]): Block[] {
    return blocks.map((block) => ({
      ...block,
      ...(block.inlines && { inlines: this.#inlines(block.inlines) }),
      ...(block.blocks && { blocks: this.#blocks(block.blocks) }),
    }));
  }
  #inlines(xs: Inline[]): Inline[] {
    const out: Inline[] = [];
    for (const x of xs) this.#inline(x, out);
    return out;
  }
  #group(items: CiteItem[], start: number, end: number): CiteItem[] {
    const done: GroupItem[] = [];
    if (!this.#seen.has(start)) {
      this.#seen.add(start);
      this.groups.push({
        start,
        end,
        items: done,
        ...((this.#inNote || this.#inlineNoteDepth > 0) && {
          inFootnote: true as const,
        }),
      });
    }
    for (const item of items) {
      const prefix = trim(this.#inlines(item.prefix));
      const all = this.#inlines(item.suffix);
      const suffix = all[0]?.t === "Space" ? [all[0], ...trim(all)] : trim(all);
      done.push({
        id: item.id,
        noteNum: this.#number ?? item.noteNum,
        mode: item.mode,
        start: item.at,
        end: item.end,
        prefix,
        suffix,
        locator: parseLocator(suffix).locator,
      });
    }
    return done.map((i) => ({ ...i, at: i.start }));
  }
  #inline(x: Inline, out: Inline[]): void {
    switch (x.t) {
      case "Cite":
        const items = this.#group(x.items, x.start, x.end);
        push(out, { ...x, items });
        return;
      case "TextCite": {
        const { braced } = x;
        if (!braced) {
          this.#inline(x.plain, out);
        } else if (this.#parser.target(braced.key) === undefined)
          this.#inline(braced.cite, out);
        else {
          this.#inline(x.plain, out);
          if (braced.space) push(out, { t: "Space" });
          push(out, {
            t: "Link",
            c: this.#inlines(braced.label()),
            ...this.#parser.target(braced.key)!,
          });
        }
        return;
      }
      case "NoteRef": {
        const note = this.#inNote
          ? undefined
          : this.#parser.noteDefinition(x.ref);
        if (note === undefined) push(out, { t: "Str", c: `[^${x.ref}]` });
        else {
          if (!this.footnotes.has(note.from))
            this.footnotes.set(note.from, { to: note.to, reference: x.start });
          this.unusedFootnotes.delete(note.from);
          this.#number = x.noteNum;
          this.#inNote = true;
          push(out, { t: "Note", c: this.#blocks(note.blocks) });
          this.#inNote = false;
          this.#number = undefined;
        }
        return;
      }
      case "Ref": {
        const target = this.#parser.target(x.key);
        if (target === undefined)
          for (const y of x.fallback()) this.#inline(y, out);
        else
          push(out, {
            t: x.image ? "Image" : "Link",
            c: this.#inlines(x.label),
            ...target,
            ...(x.attr && {
              attr: target.attr
                ? [
                    x.attr[0] || target.attr[0],
                    [...new Set([...x.attr[1], ...target.attr[1]])],
                    [...x.attr[2], ...target.attr[2]],
                  ]
                : x.attr,
            }),
          });
        return;
      }
      case "Note":
        this.#inlineNoteDepth++;
        push(out, { t: "Note", c: this.#blocks(x.c) });
        this.#inlineNoteDepth--;
        return;
      default:
        if ("c" in x && typeof x.c !== "string")
          push(out, {
            ...x,
            c: TRIMMED.has(x.t)
              ? trim(this.#inlines(x.c))
              : "joined" in x && x.joined
                ? x.c.flatMap((y) => this.#inlines([y]))
                : this.#inlines(x.c),
          } as Inline);
        else push(out, x);
    }
  }
}
