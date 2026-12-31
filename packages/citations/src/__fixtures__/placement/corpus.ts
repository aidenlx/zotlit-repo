import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";

/**
 * What Obsidian renders for each note of `packages/scripts/citation-parity/placement-cases.mjs`, as ZotLit receives it.
 * To record it again: `mise run walk start`, `node packages/scripts/citation-parity/placement-record.mjs`, `mise run walk stop`.
 * After you add notes, `--new` records only them.
 */
export interface PlacementCorpus {
  readonly obsidian: string;
  readonly cases: readonly PlacementCase[];
}

export type PlacementSurface =
  | "reading"
  | "embed"
  | "pdf"
  | "live"
  | "editor"
  | "workbench";

export interface PlacementCase {
  /** The inline element beside the citations. */
  readonly kind: string;
  readonly container: string;
  readonly note: string;
  /** The citations that official Pandoc 3.15 reads in the note. The label of each one is `ZZ<id>ZZ`. */
  readonly citations: readonly { id: number; start: number; end: number }[];
  readonly elements: readonly PlacementElement[];
}

export interface PlacementElement {
  /** The surfaces that gave this same element. */
  readonly surfaces: readonly PlacementSurface[];
  readonly html: string;
  /** The ancestors that the element had in its view, from its parent outwards, each as `tag.class.class`. The last one is `body` when the element was in the document. A section of a reading view has none, because ZotLit can receive it before Obsidian puts it in the view. */
  readonly parents: readonly string[];
  /** The first and last line that `getSectionInfo` gave, or null when it gave none. */
  readonly section: readonly [from: number, to: number] | null;
  /** The range in the note of an HTML widget of the editor in Live Preview. The other surfaces have none. */
  readonly range?: readonly [from: number, to: number];
  /** The text of the same element when the note has the label of each citation in its place. */
  readonly expected: string;
}

export const PLACEMENT_PATH = join(
  import.meta.dirname,
  "obsidian-1.16.2.json.br",
);

export const readPlacementCorpus = () =>
  JSON.parse(
    brotliDecompressSync(readFileSync(PLACEMENT_PATH)).toString("utf8"),
  ) as PlacementCorpus;
