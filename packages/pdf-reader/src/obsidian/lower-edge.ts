import type { LowerEdge, Observable } from "#/core/index.ts";

import { observeResize } from "@zotlit/obsidian-kit/observe-resize.ts";

type Listener = (edge: LowerEdge, previous: LowerEdge) => void;

interface Probe {
  /** Its size changes with the edge. Null when this window has none. */
  readonly box: HTMLElement | null;
  read(): LowerEdge;
  close(): void;
}

/** A phone and a tablet: the bar of the host at the lower edge, and the keyboard. */
export const mobileLowerEdge = (owner: HTMLElement): Observable<LowerEdge> =>
  watched(owner, () => {
    const box = owner.doc.body.createDiv({ cls: "zpr-lower-edge-probe" });
    return {
      box,
      read: () => ({ covered: box.offsetHeight, keyboard: box.offsetWidth }),
      close: () => box.remove(),
    };
  });

/** A desktop: the status bar, which lies over the lower end of a pane. A pop-out window has none. */
export const desktopLowerEdge = (owner: HTMLElement): Observable<LowerEdge> =>
  watched(owner, () => {
    const box = owner.doc.querySelector<HTMLElement>(".status-bar");
    return {
      box,
      read: () => ({ covered: box?.offsetHeight ?? 0, keyboard: 0 }),
      close: () => {},
    };
  });

function watched(owner: HTMLElement, open: () => Probe): Observable<LowerEdge> {
  const listeners = new Set<Listener>();
  let stop: (() => void) | null = null;

  const watch = () => {
    const probe = open();
    let last = probe.read();
    const resize = observeResize(owner, probe.box ? [probe.box] : [], () => {
      const previous = last;
      last = probe.read();
      if (
        last.covered === previous.covered &&
        last.keyboard === previous.keyboard
      )
        return;
      for (const listener of listeners) listener(last, previous);
    });
    return () => {
      resize[Symbol.dispose]();
      probe.close();
    };
  };

  return {
    get: () => {
      const probe = open();
      const edge = probe.read();
      probe.close();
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
