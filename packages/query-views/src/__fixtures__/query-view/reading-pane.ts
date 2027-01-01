import type { MarkdownPostProcessorContext } from "obsidian";

import type { ObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { RenderedBlock } from "#obsidian/query-view/block-write.ts";

import { openTextFileView } from "./open-text-view.ts";

const OPENING = "```zotquery";
const CODE = /(?<=^```zotquery\n)[^]*?(?=\n```$)/m;

const FRAMES_TO_DRAW = 3;

const codeIn = (text: string) => CODE.exec(text)![0];

/**
 * As in Obsidian 1.16.2, a write changes the text of the tab at once and the
 * drawn text some frames later. `replaceCode` writes nothing between the two. A
 * draw builds the block again unless `replaceCode` wrote its code.
 */
export function openReadingPane(host: ObsidianHost, path: string) {
  const view = openTextFileView(host, host.file(path));
  let drawn = view.getViewData();
  let code = codeIn(drawn);
  let builds = 1;
  let hidden: "pane" | "window" | "closed" | null = null;
  let framesLeft = FRAMES_TO_DRAW;
  const firstFrame = Promise.withResolvers<void>();

  const draw = () => {
    drawn = view.getViewData();
    framesLeft = FRAMES_TO_DRAW;
    if (codeIn(drawn) === code) return;
    code = codeIn(drawn);
    builds += 1;
  };
  const win = stubService<Window>("Window", {
    requestAnimationFrame: (callback) => {
      firstFrame.resolve();
      return Number(
        setTimeout(() => {
          framesLeft -= 1;
          if (hidden === "window" || hidden === "closed") return;
          if (hidden === null && framesLeft === 0) draw();
          callback(0);
        }),
      );
    },
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout: (callback: () => void, delay?: number) =>
      Number(
        setTimeout(() => {
          if (hidden !== "closed") callback();
        }, delay),
      ),
    clearTimeout: (id) => clearTimeout(id),
  });
  const containerEl = stubService<object>("the pane", {
    cmTile: undefined,
    win,
    doc: stubService<Document>("Document", {
      get hidden() {
        return hidden === "window";
      },
    }),
    querySelector: () => null,
    offsetParent: stubService<Element>("Element", {}),
    get offsetWidth() {
      return hidden === "pane" ? 0 : 700;
    },
  }) as HTMLElement;
  const ctx = stubService<MarkdownPostProcessorContext>("the context", {
    sourcePath: path,
    containerEl,
    getSectionInfo: () => {
      const lineStart = drawn.split("\n").indexOf(OPENING);
      const lineEnd = lineStart + codeIn(drawn).split("\n").length + 1;
      return { text: drawn, lineStart, lineEnd };
    },
    replaceCode: (next) => {
      if (codeIn(drawn) !== code) return;
      view.edit(view.getViewData().replace(CODE, () => next));
      code = next;
    },
  });
  const el = stubService<HTMLElement>("the block", {});
  const block: RenderedBlock = { ctx, el };

  return {
    block,
    view,
    draw,
    firstFrameRequested: firstFrame.promise,
    hide: (what: "pane" | "window" | "closed") => {
      hidden = what;
    },
    get builds() {
      return builds;
    },
  };
}
