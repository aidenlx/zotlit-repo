import type { ReaderHost } from "#/core/host.ts";
import type { ReaderLayer } from "#/obsidian/layer.ts";
import type { App, ItemView } from "obsidian";

type Navbar = Pick<
  NonNullable<App["mobileNavbar"]>,
  "hideNavigation" | "restoreNavigation"
>;

const owners = new WeakMap<Navbar, object>();

export function phoneBars(nav: Navbar | null | undefined, foldable: boolean) {
  if (foldable || !nav?.hideNavigation || !nav.restoreNavigation) return null;
  const hide = nav.hideNavigation.bind(nav);
  const restore = nav.restoreNavigation.bind(nav);
  return () => {
    const release = () => {
      if (owners.get(nav) !== bars) return;
      owners.delete(nav);
      restore();
    };
    const bars = {
      sync(front: boolean, hidden: boolean) {
        if (!front) return release();
        owners.set(nav, bars);
        if (!hidden) hide();
      },
      [Symbol.dispose]: release,
    };
    return bars;
  };
}

export function hostBars(
  { app, platform }: ReaderLayer,
  view: ItemView | null | undefined,
  edge: ReaderHost["lowerEdge"],
): Pick<ReaderHost, "hideBars"> {
  if (!view) return {};
  const { contentEl } = view;
  const { doc } = contentEl;
  const { screen } = contentEl.win;
  if (Math.min(screen.width, screen.height) >= 600) return {};
  const take = phoneBars(app.mobileNavbar, platform.isFoldable === true);
  if (!take) return {};
  const { workspace } = app;
  return {
    hideBars() {
      using stack = new DisposableStack();
      const bars = stack.use(take());
      let { keyboard } = edge.get();
      const sync = () =>
        bars.sync(
          keyboard === 0 &&
            workspace.leftSplit.collapsed &&
            workspace.rightSplit.collapsed &&
            contentEl.offsetWidth > 0 &&
            !doc.hidden,
          doc.body.hasClass("is-hidden-nav"),
        );
      const observer = new MutationObserver(sync);
      stack.defer(() => observer.disconnect());
      for (const element of [doc.body, workspace.containerEl])
        observer.observe(element, { attributeFilter: ["class"] });
      stack.defer(
        edge.subscribe((next) => {
          keyboard = next.keyboard;
          sync();
        }),
      );
      doc.addEventListener("visibilitychange", sync);
      stack.defer(() => doc.removeEventListener("visibilitychange", sync));
      sync();
      return stack.move();
    },
  };
}
