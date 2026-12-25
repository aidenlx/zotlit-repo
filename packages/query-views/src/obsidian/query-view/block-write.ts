import type { WidgetType } from "@codemirror/view";
import { EditorView } from "@codemirror/view";
import type {
  MarkdownPostProcessorContext,
  MarkdownSectionInformation,
  Vault,
} from "obsidian";
import { TextFileView } from "obsidian";

import { regex } from "@zotlit/config/regex";
import {
  loadedTextFileView,
  processLiveText,
} from "@zotlit/obsidian-kit/live-text.ts";
import type { LiveTextApp } from "@zotlit/obsidian-kit/live-text.ts";

export type BlockWriteApp = LiveTextApp & {
  vault: Pick<Vault, "getFileByPath">;
};

export interface RenderedBlock {
  readonly ctx: MarkdownPostProcessorContext;
  readonly el: HTMLElement;
}

export interface BlockEdit {
  readonly previous: string;
  readonly next: string;
}

/** The text that a pane shows, and the line in it that opens the block. */
export type SeenBlock = Pick<MarkdownSectionInformation, "text" | "lineStart">;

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
export const startsLine = (
  { text, lineStart }: SeenBlock,
  source: string,
): boolean => text.startsWith(source, lineOffset(text, lineStart + 1));

/** The place of each Query Block that holds `code` and after it at most blank lines, by the offset of its opening line. */
function placesOf(text: string, code: string): Map<number, CodeRange> {
  const places = new Map<number, CodeRange>();
  for (const opening of text.matchAll(OPENING_LINE)) {
    const from = opening.index + opening[0].length + 1;
    const to = from + code.length;
    if (!text.startsWith(code, from)) continue;
    const closing = CLOSING_FENCE.exec(text.slice(to));
    if (!closing?.groups.fence.startsWith(opening[1]!)) continue;
    if (code === "" || closing.groups.before.includes("\n"))
      places.set(opening.index, { from, to });
  }
  return places;
}

/** The place of the code that the block shows, in the text of its note now. Null when the block is gone or changed, and when an equal block can be taken for it. */
export function blockNow(
  now: string,
  seen: SeenBlock,
  code: string,
): CodeRange | null {
  const places = placesOf(now, code);
  const shift = now.indexOf(seen.text);
  if (shift !== -1 && shift === now.lastIndexOf(seen.text))
    return places.get(shift + lineOffset(seen.text, seen.lineStart)) ?? null;
  const [only, other] = places.values();
  return only && !other && placesOf(seen.text, code).size < 2 ? only : null;
}

const notFound = () =>
  new Error("The Query Block has no sure place in the text of its note");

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
function shownInEditor(editor: EditorView, el: HTMLElement) {
  const { doc } = editor.state;
  for (const set of editor.state.facet(EditorView.decorations)) {
    if (typeof set === "function") continue;
    for (const at = set.iter(); at.value; at.next()) {
      const { widget } = at.value.spec as { widget?: CodeBlockWidget };
      if (!widget?.containerEl?.contains(el)) continue;
      const lineStart = doc.lineAt(at.from).number - 1;
      return { widget, seen: { text: doc.toString(), lineStart } };
    }
  }
  return null;
}

/** Null where the block has no place in a note, such as in a callout of Live Preview. */
export function seenBlock({ ctx, el }: RenderedBlock): SeenBlock | null {
  const section = ctx.getSectionInfo(el);
  const editor = editorOf(ctx);
  return section && editor
    ? (shownInEditor(editor, el)?.seen ?? section)
    : section;
}

/** False while a tab of the note holds another text than `drawn`, also for an embed that draws only a part of the note. In Reading view, `replaceCode` of Obsidian 1.16.2 cuts the new text at the offsets of the last draw. In an embed of a part, it also writes back the old text around that part. */
function drewLatest(
  app: BlockWriteApp,
  sourcePath: string,
  drawn: string,
): boolean {
  let latest = true;
  app.workspace.iterateAllLeaves(({ view }) => {
    if (view instanceof TextFileView && view.file?.path === sourcePath)
      latest &&= view.getViewData() === drawn;
  });
  return latest;
}

/** Writes with `replaceCode`, which keeps the view of the block on the screen. False, with nothing written, where only the text of the note can be changed. */
export function replaceInPane(
  app: BlockWriteApp,
  { ctx, el }: RenderedBlock,
  { previous, next }: BlockEdit,
): boolean {
  // When the two fences are on adjacent lines, `replaceCode` of Obsidian 1.16.2 puts no line break between the new code and the closing fence.
  if (typeof ctx.replaceCode !== "function" || previous === "") return false;
  const editor = editorOf(ctx);
  if (editor) {
    const shown = shownInEditor(editor, el);
    if (!shown?.widget.setPos) return false;
    const place = blockNow(shown.seen.text, shown.seen, previous);
    if (!place) throw notFound();
    // `replaceCode` of Obsidian 1.16.2 writes at the offsets that the widget got at its last draw, and checks nothing. Obsidian does not draw the block again while a mouse button is down, but the same press can save a property that the user typed, and this moves the block.
    shown.widget.setPos(place.from, place.to);
  } else {
    const section = ctx.getSectionInfo(el);
    if (!section || !drewLatest(app, ctx.sourcePath, section.text))
      return false;
    if (!blockNow(section.text, section, previous)) throw notFound();
  }
  ctx.replaceCode(next);
  return true;
}

export async function saveNote(
  app: BlockWriteApp,
  sourcePath: string,
): Promise<void> {
  const file = app.vault.getFileByPath(sourcePath);
  if (file) await loadedTextFileView(app, file)?.save();
}

export async function replaceInNote(
  app: BlockWriteApp,
  { sourcePath, seen }: { sourcePath: string; seen: SeenBlock | null },
  { previous, next }: BlockEdit,
): Promise<void> {
  const file = app.vault.getFileByPath(sourcePath);
  if (file === null) throw new Error(`No note at ${sourcePath}`);
  await processLiveText(app, file, (text) => {
    const place = seen && blockNow(text, seen, previous);
    if (!place) throw notFound();
    const rest = text.slice(place.to);
    const newline = /^\r?\n/.test(rest) ? "" : "\n";
    return text.slice(0, place.from) + next + newline + rest;
  });
}
