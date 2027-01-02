/** @jsxImportSource preact */
import type { Sides } from "#/core/shell/free-area.ts";
import type { FollowedLink } from "#/core/shell/state.ts";
import type { ReaderPage, ReaderState } from "#/core/types.ts";
import { useAtomValue } from "@effect/atom-react";
import type { JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { Button } from "./native/button.tsx";

import { pageText, useChrome } from "#/core/chrome/model.ts";
import { beside, inSight, lineAt, overlap } from "#/core/shell/beside.ts";
import { backPlace } from "#/core/shell/state.ts";
import { offsetIn } from "#/core/viewer/anchor.ts";
import { clientFrame } from "#/core/viewer/client-frame.ts";

const showsLabels = (state: ReaderState) => state.showPageLabels;

function useBackText(link: FollowedLink | undefined) {
  const { host, labels, state } = useChrome();
  const printed = useAtomValue(labels);
  const showPageLabels = useAtomValue(state, showsLabels);
  const page = (index: number) => pageText(printed, showPageLabels, index);
  const label = link
    ? host.t("pdf_reader_back_to_page", { page: page(link.source.pageIndex) })
    : "";
  return {
    label,
    announcement: link
      ? host.t("pdf_reader_followed_link", {
          page: page(link.target.pageIndex),
          back: label,
        })
      : "",
  };
}

function BackButton({ label }: { readonly label: string }): JSX.Element {
  const { actions } = useChrome();
  return (
    <Button
      part="link-back"
      icon="lucide-arrow-left"
      label={label}
      onClick={() => {
        actions.focusPaper();
        actions.send({ type: "go-back" });
      }}
    />
  );
}

export function LineBack(): JSX.Element | null {
  const { shell } = useChrome();
  const state = useAtomValue(shell);
  const { label } = useBackText(state.back?.link);
  return backPlace(state) === "line" ? (
    <div className="zpr:ms-2 zpr:flex zpr:items-end">
      <BackButton label={label} />
    </div>
  ) : null;
}

function shift(box: Sides, x: number, y: number): Sides {
  return {
    left: box.left + x,
    right: box.right + x,
    top: box.top + y,
    bottom: box.bottom + y,
  };
}

function readPage(page: ReaderPage, link: FollowedLink) {
  const { localX, localY } = clientFrame(page.div);
  const text = Array.from(
    page.textLayer?.querySelectorAll("span:not(.markedContent)") ?? [],
    (span) => {
      const box = span.getBoundingClientRect();
      return {
        left: localX(box.left),
        right: localX(box.right),
        top: localY(box.top),
        bottom: localY(box.bottom),
      };
    },
  );
  const point = offsetIn(link.target, {
    viewport: page.viewport,
    loaded: true,
  });
  return {
    div: page.div,
    scale: page.viewport.scale,
    rotation: page.viewport.rotation,
    text,
    target: lineAt(point, text),
  };
}

const COVER = [
  "bar",
  "rail",
  "sidebar",
  "search-panel",
  "passage-bar",
  "tool-bar",
  "annotation-popup",
]
  .map((part) => `[data-zpr-part='${part}']`)
  .join(",");

function place(
  element: HTMLElement,
  { div, target, text }: ReturnType<typeof readPage>,
  visible: Sides,
) {
  const scroller = element.parentElement!;
  const root = scroller.closest("[data-zpr-part='root']")!;
  const { localX, localY } = clientFrame(scroller);
  const local = (box: Sides) => ({
    left: localX(box.left),
    right: localX(box.right),
    top: localY(box.top),
    bottom: localY(box.bottom),
  });
  const frame = clientFrame(div);
  const x = localX(frame.clientX(0)),
    y = localY(frame.clientY(0));
  const room = local(visible);
  const avoid = Array.from(
    [
      ...root.querySelectorAll(COVER),
      ...element.ownerDocument.querySelectorAll(
        "[data-zpr-part='display-panel'],[data-zpr-part='page-panel']",
      ),
    ],
    (node) => local(node.getBoundingClientRect()),
  );
  const line = shift(target, x, y);
  const box = beside({
    room,
    avoid,
    target: line,
    text: text.map((span) => shift(span, x, y)),
    button: {
      width: element.offsetWidth,
      height: element.offsetHeight,
    },
  });

  const { scrollTop, scrollLeft } = scroller;
  if (box) {
    element.dataset.placed = "";
    element.style.left = `${box.left + scrollLeft}px`;
    element.style.top = `${box.top + scrollTop}px`;
  } else delete element.dataset.placed;
  return () => {
    const dx = scrollLeft - scroller.scrollLeft;
    const dy = scrollTop - scroller.scrollTop;
    const target = shift(line, dx, dy);
    if (!box) return overlap(room, target) > 0 ? "retry" : false;
    return inSight({ box: shift(box, dx, dy), target, room, avoid });
  };
}

export function BackChip(): JSX.Element {
  const { shell, actions, host, registry, kind } = useChrome();
  const { back, front, panel, sidebar, surface, tool, passage } =
    useAtomValue(shell);
  const link = back?.link;
  const { label, announcement } = useBackText(link);
  const chip = useRef<HTMLDivElement>(null);
  const layout = useRef<() => void>(null);
  useLayoutEffect(() => {
    if (!link || !front) return;
    const element = chip.current!;
    const scroller = element.parentElement!;
    const doc = element.ownerDocument;
    const win = doc.defaultView!;
    const lifetime = new DisposableStack();
    if (scroller.contains(doc.activeElement))
      scroller.focus({ preventScroll: true });
    const selected = () => {
      const selection = doc.getSelection();
      if (
        selection &&
        !selection.isCollapsed &&
        scroller.contains(selection.anchorNode)
      )
        actions.send({ type: "tap-paper", touch: false });
    };
    if (!host.ownTextSelection) {
      doc.addEventListener("selectionchange", selected);
      lifetime.defer(() =>
        doc.removeEventListener("selectionchange", selected),
      );
    }
    const observer = new win.ResizeObserver(() => layout.current?.());
    observer.observe(scroller);
    observer.observe(element);
    lifetime.defer(() => observer.disconnect());
    let check: ReturnType<typeof place> | undefined;
    let wasInView = false;
    let shown: boolean | undefined;
    const tell = (visible: boolean) => {
      if (visible === shown) return;
      shown = visible;
      const current = registry.get(shell).back;
      if (current?.link !== link || (visible && current.at === "near")) return;
      if (visible) actions.send({ type: "target-returns" });
      else {
        const line =
          host.platform.touchScreen &&
          kind !== "hover" &&
          !host.history?.arrowVisible();
        if (current.at !== (line ? "far" : "host"))
          actions.send({ type: "target-leaves", line });
      }
    };
    let measured: ReturnType<typeof readPage> | undefined;
    const scroll = () => {
      const visible = check?.();
      if (visible === "retry") {
        if (!wasInView) layout.current?.();
      } else if (visible !== undefined) tell(visible);
      wasInView = visible !== false;
    };
    const pages = new win.IntersectionObserver(
      (entries) => {
        if (entries.at(-1)!.isIntersecting) {
          scroller.addEventListener("scroll", scroll, { passive: true });
          scroll();
        } else {
          scroller.removeEventListener("scroll", scroll);
          wasInView = false;
          tell(false);
        }
      },
      { root: scroller },
    );
    lifetime.defer(() => {
      pages.disconnect();
      scroller.removeEventListener("scroll", scroll);
    });
    lifetime.defer(
      actions.watchPage(link.target.pageIndex, (page) => {
        const { scale, rotation } = page.viewport;
        if (
          measured?.div !== page.div ||
          measured.scale !== scale ||
          measured.rotation !== rotation
        )
          measured = readPage(page, link);
        const lines = measured;
        pages.observe(page.div);
        observer.observe(page.div);
        layout.current = () => {
          check = place(element, lines, actions.paperInView());
          shown = undefined;
          const value = check();
          wasInView = value !== false;
          tell(value === true);
        };
        layout.current();
      }),
    );
    return () => {
      delete element.dataset.placed;
      layout.current = null;
      lifetime.dispose();
    };
  }, [actions, front, host, kind, link, registry, shell]);
  useLayoutEffect(
    () => layout.current?.(),
    [panel, sidebar, surface, tool, passage],
  );
  return (
    <>
      <span role="status" className="zpr:sr-only">
        {announcement}
      </span>
      {link && (
        <div
          ref={chip}
          className="zpr:absolute zpr:top-0 zpr:left-0 zpr:z-5 zpr:w-max zpr:pointer-fine:*:min-h-8 zpr:not-data-placed:invisible"
          style={{ visibility: back?.at === "near" ? "" : "hidden" }}
        >
          <BackButton label={label} />
        </div>
      )}
    </>
  );
}
