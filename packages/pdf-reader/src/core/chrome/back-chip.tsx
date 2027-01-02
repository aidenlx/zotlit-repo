/** @jsxImportSource preact */
import type { Sides } from "#/core/shell/free-area.ts";
import type { FollowedLink } from "#/core/shell/state.ts";
import type { ReaderPage } from "#/core/types.ts";
import { useAtomValue } from "@effect/atom-react";
import type { JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { Button } from "./native/button.tsx";

import { pageText, useChrome } from "#/core/chrome/model.ts";
import { beside, inSight, lineAt } from "#/core/shell/beside.ts";
import { backPlace } from "#/core/shell/state.ts";
import { offsetIn } from "#/core/viewer/anchor.ts";
import { clientFrame } from "#/core/viewer/client-frame.ts";

function useBackText(link: FollowedLink | undefined) {
  const { host, labels, state } = useChrome();
  const printed = useAtomValue(labels);
  const { showPageLabels } = useAtomValue(state);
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
    <div className="zpr:ms-2 zpr:flex zpr:items-center">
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
  return { text, target: lineAt(point, text) };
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
    const root = scroller.closest("[data-zpr-part='root']")!;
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
    let check = () => {};
    const tell = (visible: boolean) => {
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
    lifetime.defer(
      actions.watchPage(link.target.pageIndex, (page) => {
        const { target, text } = readPage(page, link);
        observer.observe(page.div);
        layout.current = () => {
          const { localX, localY } = clientFrame(scroller);
          const local = (box: Sides) => ({
            left: localX(box.left),
            right: localX(box.right),
            top: localY(box.top),
            bottom: localY(box.bottom),
          });
          const frame = clientFrame(page.div);
          const x = localX(frame.clientX(0)),
            y = localY(frame.clientY(0));
          const room = local(actions.paperInView());
          const avoid = Array.from(root.querySelectorAll(COVER), (node) =>
            local(node.getBoundingClientRect()),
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
          if (!box) {
            tell(false);
            const { scrollTop, scrollLeft } = scroller;
            check = () => {
              const now = shift(
                line,
                scrollLeft - scroller.scrollLeft,
                scrollTop - scroller.scrollTop,
              );
              if (
                now.bottom > room.top &&
                now.top < room.bottom &&
                now.left < room.right &&
                now.right > room.left
              )
                layout.current?.();
            };
            return;
          }
          const { scrollTop, scrollLeft } = scroller;
          element.dataset.placed = "";
          element.style.left = `${box.left + scrollLeft}px`;
          element.style.top = `${box.top + scrollTop}px`;
          check = () => {
            const dx = scrollLeft - scroller.scrollLeft;
            const dy = scrollTop - scroller.scrollTop;
            tell(
              inSight({
                box: shift(box, dx, dy),
                target: shift(line, dx, dy),
                room,
                avoid,
              }),
            );
          };
          check();
        };
        layout.current();
      }),
    );
    const scroll = () => check();
    scroller.addEventListener("scroll", scroll, { passive: true });
    lifetime.defer(() => scroller.removeEventListener("scroll", scroll));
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
          className="zpr:absolute zpr:top-0 zpr:left-0 zpr:z-5 zpr:w-max zpr:not-data-placed:invisible"
          style={{ visibility: back?.at === "near" ? "" : "hidden" }}
        >
          <BackButton label={label} />
        </div>
      )}
    </>
  );
}
