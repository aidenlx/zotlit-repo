import type { WidgetType } from "@codemirror/view";
import { EditorView } from "@codemirror/view";
import type {
  CachedMetadata,
  CanvasView,
  HeadingSubpathResult,
  HoverParent,
  MarkdownPostProcessorContext,
  MarkdownSectionInformation,
  Vault,
} from "obsidian";
import {
  editorInfoField,
  parseLinktext,
  resolveSubpath,
  TextFileView,
} from "obsidian";

import { regex } from "@zotlit/config/regex";
import {
  loadedTextFileView,
  processLiveText,
} from "@zotlit/obsidian-kit/live-text.ts";
import type { LiveTextApp } from "@zotlit/obsidian-kit/live-text.ts";

export type BlockWriteApp = LiveTextApp & {
  vault: Pick<Vault, "getFileByPath" | "read">;
};

export interface RenderedBlock {
  readonly ctx: MarkdownPostProcessorContext;
  readonly el: HTMLElement;
}

export interface BlockEdit {
  readonly previous: string;
  readonly next: string;
}

/** A text at one moment, and the line in it that opens the block. */
export type BlockSnapshot = Pick<
  MarkdownSectionInformation,
  "text" | "lineStart"
> & { indent?: string };

/** The note that an embed takes its part from, as Obsidian last indexed it. */
export interface IndexedNote {
  readonly text: string;
  readonly cache: CachedMetadata | null;
}

export interface PartSource {
  readonly app: BlockWriteApp;
  /** The panes that can show a page preview now. */
  readonly previews: Iterable<HoverParent>;
}

export interface CodeRange {
  readonly from: number;
  readonly to: number;
}

const OPENING_LINE = regex("^.*?(`{3,}|~{3,})[ \t]*zotquery\\b.*$", "gm");
const CLOSING_FENCE = regex(
  "^(?<before>\\s*)(?<fence>`{3,}|~{3,})[ \t]*(?=\r?\n|$)",
);

function lineOffset(text: string, line: number): number {
  let offset = 0;
  for (let index = 0; index < line; index += 1) {
    const next = text.indexOf("\n", offset);
    if (next === -1) return -1;
    offset = next + 1;
  }
  return offset;
}

/** False for a block of a callout or a list in Reading view, where other characters start each line. `replaceCode` of Obsidian writes only a source that starts the line. */
export const codeStartsLine = (
  { text, lineStart }: BlockSnapshot,
  source: string,
): boolean => text.startsWith(source, lineOffset(text, lineStart + 1));

/** The range of the code in each Query Block that holds `code` and after it at most blank lines, by the offset of its opening line. */
function codeRanges(text: string, code: string): Map<number, CodeRange> {
  const ranges = new Map<number, CodeRange>();
  for (const opening of text.matchAll(OPENING_LINE)) {
    const from = opening.index + opening[0].length + 1;
    const to = from + code.length;
    if (!text.startsWith(code, from)) continue;
    const closing = CLOSING_FENCE.exec(text.slice(to));
    if (!closing?.groups.fence.startsWith(opening[1]!)) continue;
    if (code === "" || closing.groups.before.includes("\n"))
      ranges.set(opening.index, { from, to });
  }
  return ranges;
}

function onlyIndexOf(text: string, part: string): number {
  const at = text.indexOf(part);
  return at === text.lastIndexOf(part) ? at : -1;
}

/** The range in `text` of the code that the block shows. `text` is a later state of the snapshot text, so give the whole note for both or the same part for both. Null when the block is gone or changed, and when an equal block can be taken for it. */
export function findCodeRange(
  text: string,
  snapshot: BlockSnapshot,
  code: string,
): CodeRange | null {
  const ranges = codeRanges(text, code);
  const drawn = lineOffset(snapshot.text, snapshot.lineStart);
  if (text === snapshot.text) return ranges.get(drawn) ?? null;

  const before = codeRanges(snapshot.text, code);
  const original = before.get(drawn);
  if (!original || ranges.size !== before.size) return null;
  const opening = snapshot.text.slice(drawn, original.from);
  const at = lineOffset(text, snapshot.lineStart);
  if (at >= 0 && !ranges.has(at) && text.startsWith(opening, at)) return null;

  const shift = onlyIndexOf(text, snapshot.text);
  if (shift !== -1) return ranges.get(shift + drawn) ?? null;
  const [only, other] = ranges.values();
  return only && !other ? only : null;
}

/** The same block in the text of the whole `note`. Null when the part is not at `offset`. */
export function inWholeNote(
  part: BlockSnapshot,
  note: string,
  offset: number,
): BlockSnapshot | null {
  if (offset === -1 || !note.startsWith(part.text, offset)) return null;
  const linesAbove = note.slice(0, offset).split("\n").length - 1;
  return { text: note, lineStart: linesAbove + part.lineStart };
}

/** Writes `code` with the indentation of `previous`, because each line of a block in a list has the indentation of the list. */
export function indentAs(previous: string, code: string): string {
  const indent = /^[ \t]*(?=\S)/m.exec(previous)?.[0] ?? "";
  return code.replaceAll(/^(?=.)/gm, indent);
}

/** The widget of a code block in Live Preview. Both members are private to Obsidian. */
interface CodeBlockWidget extends WidgetType {
  readonly containerEl?: HTMLElement | null;
  setPos?: (from: number, to: number) => void;
}

/** Null in Reading view, and when Obsidian does not give `containerEl`, which it does not document. */
function editorOf({ containerEl }: MarkdownPostProcessorContext) {
  const editor = containerEl && EditorView.findFromDOM(containerEl);
  return editor?.scrollDOM === containerEl ? editor : null;
}

/** Obsidian 1.16.2 moves the decoration of a code block with each change of the text, also when it does not draw the block again. So the place of the decoration is never old. */
function findWidget(editor: EditorView, el: HTMLElement) {
  const { doc } = editor.state;
  for (const set of editor.state.facet(EditorView.decorations)) {
    if (typeof set === "function") continue;
    for (const at = set.iter(); at.value; at.next()) {
      const { widget } = at.value.spec as { widget?: CodeBlockWidget };
      if (!widget?.containerEl?.contains(el)) continue;
      const lineStart = doc.lineAt(at.from).number - 1;
      return { widget, snapshot: { text: doc.toString(), lineStart } };
    }
  }
  return null;
}

/** The embed that shows only a part of its note, such as one heading. Obsidian 1.16.2 writes the kind of the part on it, and puts the editor of a canvas card in a frame. */
export function partialEmbedOf({
  containerEl,
}: MarkdownPostProcessorContext): HTMLElement | null {
  const selector = ".markdown-embed";
  const embed =
    containerEl?.closest<HTMLElement>(selector) ??
    containerEl?.win.frameElement?.closest<HTMLElement>(selector);
  return embed?.dataset.type ? embed : null;
}

/** The heading or block of a canvas card or a page preview, which have no link in a note. Empty when Obsidian does not give it: it documents neither place. */
function subpathOutsideNote(
  { app, previews }: PartSource,
  embed: HTMLElement,
): string {
  let shown: { readonly subpath?: string } | undefined;
  for (const { hoverPopover } of previews)
    if (hoverPopover?.embed?.containerEl === embed) shown = hoverPopover.embed;
  app.workspace.iterateAllLeaves(({ view }) => {
    const { canvas } = view as Partial<CanvasView>;
    for (const card of canvas?.nodes?.values() ?? [])
      if (card.contentEl === embed) shown = card;
  });
  return shown?.subpath ?? "";
}

/** The offset of the text below the line of a heading. */
export function belowHeading(
  text: string,
  { current }: Pick<HeadingSubpathResult, "current">,
): number {
  const end = current.position.end.offset;
  return end + (text.startsWith("\r\n", end) ? 2 : 1);
}

/** The offset in `note` of the part that `embed` shows. -1 when the note has no such part. */
function partOffset(
  source: PartSource,
  embed: HTMLElement,
  { text, cache }: IndexedNote,
): number {
  const link = embed.getAttribute("src");
  const subpath =
    link === null
      ? subpathOutsideNote(source, embed)
      : parseLinktext(link).subpath;
  const part = cache && resolveSubpath(cache, subpath);
  if (!part) return -1;
  // Obsidian 1.16.2 lets a person edit the text of a card or a page preview, and leaves the line of the heading out of that text.
  return link === null && part.type === "heading"
    ? belowHeading(text, part)
    : part.start.offset;
}

/** Null where the block has no place in a note, such as in a callout of Live Preview. "unsure" in an embed that draws a part that is in none of `notes`. An editor of a part then gives the part, because the text that a person types there comes to the index later. */
export function snapshotOf(
  source: PartSource,
  { ctx, el }: RenderedBlock,
  notes: readonly IndexedNote[],
): BlockSnapshot | "unsure" | null {
  const section = ctx.getSectionInfo(el);
  if (!section) return null;
  const editor = editorOf(ctx);
  const shown = (editor && findWidget(editor, el)?.snapshot) ?? section;
  const embed = partialEmbedOf(ctx);
  if (!embed) return shown;
  for (const note of notes) {
    const offset = partOffset(source, embed, note);
    if (embed.dataset.type === "footnote" && offset >= 0) {
      const definition = note.text.slice(offset);
      const label = parseLinktext(
        embed.getAttribute("src") ?? "",
      ).subpath.slice(1);
      const indent = definition.match(/\n(?: {4}|\t)/)?.[0].slice(1);
      if (
        indent &&
        definition.startsWith(
          `${label}: ${shown.text.trimEnd().replaceAll("\n", `\n${indent}`)}`,
        )
      ) {
        const lineStart =
          note.text.slice(0, offset).split("\n").length - 1 + shown.lineStart;
        return { text: note.text, lineStart, indent };
      }
      continue;
    }
    const whole = inWholeNote(shown, note.text, offset);
    if (whole) return whole;
  }
  return editor ? shown : "unsure";
}

/** Also true for an embed that draws only a part of a note that is open in a tab. In Reading view, `replaceCode` of Obsidian 1.16.2 cuts the new text at the offsets of the last draw. In an embed of a part, it also writes back the old text around that part. False when no tab holds the note, because an embed then draws the text of the file. */
function tabHoldsOtherText(
  app: BlockWriteApp,
  sourcePath: string,
  drawn: string,
): boolean {
  let holds = false;
  app.workspace.iterateAllLeaves(({ view }) => {
    if (view instanceof TextFileView && view.file?.path === sourcePath)
      holds ||= view.getViewData() !== drawn;
  });
  return holds;
}

/**
 * Writes with `replaceCode`. False when nothing is written: `replaceInNote`
 * then writes, or refuses a block that has no sure place.
 *
 * In Live Preview, `replaceCode` of Obsidian 1.16.2 writes at the offsets that
 * the widget got at its last draw, and checks nothing. Obsidian does not draw
 * the block again while a mouse button is down, but the same press can save a
 * property that the user typed, and this moves the block. So the widget gets
 * the range first, through its private `setPos`.
 */
function replaceInPane(
  app: BlockWriteApp,
  { ctx, el }: RenderedBlock,
  { previous, next }: BlockEdit,
): boolean {
  // When the two fences are on adjacent lines, `replaceCode` of Obsidian 1.16.2 puts no line break between the new code and the closing fence.
  if (typeof ctx.replaceCode !== "function" || previous === "") return false;
  const editor = editorOf(ctx);
  if (editor) {
    const shown = findWidget(editor, el);
    if (!shown?.widget.setPos) return false;
    const range = findCodeRange(shown.snapshot.text, shown.snapshot, previous);
    if (!range) return false;
    shown.widget.setPos(range.from, range.to);
  } else {
    const section = ctx.getSectionInfo(el);
    if (
      !section ||
      tabHoldsOtherText(app, ctx.sourcePath, section.text) ||
      !findCodeRange(section.text, section, previous)
    )
      return false;
  }
  ctx.replaceCode(next);
  return true;
}

/** The timer is for a hidden window, which draws no frame. A closed window runs no timer either. */
async function nextFrame(win: Window, left: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const done = () => resolve();
  const frame = win.requestAnimationFrame(done);
  const timer = win.setTimeout(done, 100);
  left.addEventListener("abort", done);
  await promise;
  win.cancelAnimationFrame(frame);
  win.clearTimeout(timer);
  left.removeEventListener("abort", done);
}

export class BlockPane {
  readonly #app: BlockWriteApp;
  readonly #block: RenderedBlock;
  #wroteInReadingView = false;

  constructor(app: BlockWriteApp, block: RenderedBlock) {
    this.#app = app;
    this.#block = block;
  }

  get editor(): TextFileView | undefined {
    const owner = editorOf(this.#block.ctx)?.state.field(
      editorInfoField,
      false,
    );
    return owner instanceof TextFileView ? owner : undefined;
  }

  /** Reading view of Obsidian 1.16.2 draws a write in a later frame, and its `replaceCode` writes nothing before that. */
  async tryWrite(edit: BlockEdit, left: AbortSignal): Promise<boolean> {
    while (!left.aborted && this.#awaitsDrawOf(edit.previous))
      await nextFrame(this.#block.ctx.containerEl!.win, left);
    if (left.aborted) return false;
    const written = replaceInPane(this.#app, this.#block, edit);
    this.#wroteInReadingView = written && !editorOf(this.#block.ctx);
    return written;
  }

  /** False in a pane with no width, such as one behind another tab, because Obsidian does not draw it. */
  #awaitsDrawOf(code: string): boolean {
    if (!this.#wroteInReadingView) return false;
    const { ctx, el } = this.#block;
    const pane = ctx.containerEl;
    if (!pane || pane.offsetWidth === 0 || pane.doc.hidden) return false;
    const drawn = ctx.getSectionInfo(el);
    return drawn !== null && !findCodeRange(drawn.text, drawn, code);
  }
}

export async function saveNote(
  app: BlockWriteApp,
  sourcePath: string,
  editor?: TextFileView,
): Promise<void> {
  const file = app.vault.getFileByPath(sourcePath);
  if (!file) return;
  const owner = editor?.file === file ? editor : loadedTextFileView(app, file);
  await owner?.save();
}

export async function replaceInNote(
  app: BlockWriteApp,
  {
    sourcePath,
    snapshot,
  }: { sourcePath: string; snapshot: BlockSnapshot | "unsure" | null },
  edit: BlockEdit,
): Promise<void> {
  const file = app.vault.getFileByPath(sourcePath);
  if (file === null) throw new Error(`No note at ${sourcePath}`);
  if (snapshot === null || snapshot === "unsure")
    throw new Error("Unknown Query Block position");
  const view = loadedTextFileView(app, file);
  if (view && (await app.vault.read(file)) !== view.lastSavedData)
    throw new Error("The editor has not received the change on disk");
  await processLiveText(app, file, (text) =>
    withBlockEdit(text, snapshot, edit),
  );
}

export function withBlockEdit(
  text: string,
  snapshot: BlockSnapshot,
  { previous, next }: BlockEdit,
) {
  const raw = (code: string) =>
    snapshot.indent
      ? snapshot.indent + code.replaceAll("\n", `\n${snapshot.indent}`)
      : code;
  const range = findCodeRange(text, snapshot, raw(previous));
  if (!range) throw new Error("The Query Block has changed");
  const rest = text.slice(range.to);
  const newline = /^\r?\n/.test(rest) ? "" : "\n";
  return text.slice(0, range.from) + raw(next) + newline + rest;
}
