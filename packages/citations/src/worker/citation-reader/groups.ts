// The citation groups of a note, in document order, with what Pandoc resolves at the end of the document (runF).
import type { Block, CiteItem, Inline, Mode } from "./ast.ts";
import { push, trim } from "./ast.ts";
import type { Locator } from "./locator.ts";
import { parseLocator } from "./locator.ts";
import type { Extensions } from "./parser.ts";
import { Parser } from "./parser.ts";
import { noteSource } from "./source.ts";

export interface GroupItem {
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
  readonly start: number;
  readonly end: number;
  readonly items: GroupItem[];
}

export function scanCitations(note: string, ext: Extensions): Group[] {
  const parser = new Parser(noteSource(note), ext);
  parser.titleBlock();
  return new Resolver(parser, parser.blocks()).groups;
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

class Resolver {
  readonly groups: Group[] = [];
  readonly #parser: Parser;
  readonly #seen = new Set<number>();
  #inNote = false;

  constructor(parser: Parser, blocks: Block[]) {
    this.#parser = parser;
    this.#blocks(blocks);
  }
  #blocks(blocks: Block[]): Block[] {
    return blocks.map((block) => ({
      ...block,
      ...(block.inlines && { inlines: this.#inlines(block.inlines) }),
      ...(block.blocks && { blocks: this.#blocks(block.blocks) }),
    }));
  }
  /** Resolves the inlines, and adds their groups. */
  #inlines(xs: Inline[]): Inline[] {
    const out: Inline[] = [];
    for (const x of xs) this.#inline(x, out);
    return out;
  }
  #group(items: CiteItem[], start: number, end: number): void {
    const { groups } = this;
    const seen = this.#seen;
    const at = groups.length;
    const fresh = !seen.has(start);
    seen.add(start);
    // A group comes before the groups inside its own prefixes and suffixes.
    if (fresh) groups.push(null!);
    const done = items.map((item) => {
      const prefix = trim(this.#inlines(item.prefix));
      const all = this.#inlines(item.suffix);
      const suffix = all[0]?.t === "Space" ? [all[0], ...trim(all)] : trim(all);
      return {
        id: item.id,
        mode: item.mode,
        start: item.at,
        end: item.end,
        prefix,
        suffix,
        locator: parseLocator(suffix).locator,
      };
    });
    if (fresh) groups[at] = { start, end, items: done };
  }
  #inline(x: Inline, out: Inline[]): void {
    switch (x.t) {
      case "Cite":
        this.#group(x.items, x.start, x.end);
        push(out, x);
        return;
      case "TextCite": {
        const { braced } = x;
        if (!braced) {
          const example = this.#parser.example(x.key);
          if (example === undefined) this.#inline(x.plain, out);
          else push(out, { t: "Str", c: String(example) });
        } else if (this.#parser.target(braced.key) === undefined)
          this.#inline(braced.cite, out);
        else {
          this.#inline(x.plain, out);
          if (braced.space) push(out, { t: "Space" });
          push(out, {
            t: "Link",
            c: this.#inlines(braced.label()),
            url: this.#parser.target(braced.key)!,
          });
        }
        return;
      }
      case "NoteRef": {
        const note = this.#inNote ? undefined : this.#parser.noteBlocks(x.ref);
        if (note === undefined) push(out, { t: "Str", c: `[^${x.ref}]` });
        else {
          this.#inNote = true;
          push(out, { t: "Note", c: this.#blocks(note) });
          this.#inNote = false;
        }
        return;
      }
      case "Ref": {
        const url = this.#parser.target(x.key);
        if (url === undefined)
          for (const y of x.fallback()) this.#inline(y, out);
        else
          push(out, {
            t: x.image ? "Image" : "Link",
            c: this.#inlines(x.label),
            url,
          });
        return;
      }
      case "Note":
        push(out, { t: "Note", c: this.#blocks(x.c) });
        return;
      default:
        if ("c" in x && typeof x.c !== "string")
          push(out, {
            ...x,
            c: TRIMMED.has(x.t) ? trim(this.#inlines(x.c)) : this.#inlines(x.c),
          } as Inline);
        else push(out, x);
    }
  }
}
