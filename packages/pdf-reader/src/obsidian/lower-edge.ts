import type { LowerEdge, Observable } from "#/core/index.ts";

import { observeResize } from "@zotlit/obsidian-kit/observe-resize.ts";

type Listener = (edge: LowerEdge, previous: LowerEdge) => void;

/** A desktop has no bar over a pane and no keyboard on the screen. */
export const NOTHING_COVERED: Observable<LowerEdge> = {
  get: () => ({ covered: 0, keyboard: 0 }),
  subscribe: () => () => {},
};

/** The lower edge of the window that `owner` is in. */
export function watchedLowerEdge(owner: HTMLElement): Observable<LowerEdge> {
  const listeners = new Set<Listener>();
  let stop: (() => void) | null = null;

  const open = () => owner.doc.body.createDiv({ cls: "zpr-lower-edge" });
  const read = (box: HTMLElement): LowerEdge => ({
    covered: box.offsetHeight,
    keyboard: box.offsetWidth,
  });

  const watch = () => {
    const box = open();
    let last = read(box);
    const resize = observeResize(box, [box], () => {
      const previous = last;
      last = read(box);
      if (
        last.covered === previous.covered &&
        last.keyboard === previous.keyboard
      )
        return;
      for (const listener of listeners) listener(last, previous);
    });
    return () => {
      resize[Symbol.dispose]();
      box.remove();
    };
  };

  return {
    get: () => {
      const box = open();
      const edge = read(box);
      box.remove();
      return edge;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      stop ??= watch();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        stop = null;
      };
    },
  };
}
