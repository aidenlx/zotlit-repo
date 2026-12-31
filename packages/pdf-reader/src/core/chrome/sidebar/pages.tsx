/** @jsxImportSource preact */
import type { ThumbnailPage } from "#/core/chrome/model.ts";
import type { ThumbnailMark } from "#/core/extensions/contribution.ts";
import { useAtomValue } from "@effect/atom-react";
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import { keepInSight } from "./in-sight.ts";

import { pageText, useChrome } from "#/core/chrome/model.ts";
import { IconButton } from "#/core/chrome/native/icon-button.tsx";
import { gridMove } from "#/core/shell/list-keys.ts";

/** The pictures of the rows that come next are ready before they show. */
const AHEAD = "50%";
const LETTER_RATIO = 612 / 792;

function Thumbnail(props: {
  readonly pageIndex: number;
  readonly label: string;
  readonly current: boolean;
  readonly reached: boolean;
  readonly marks: readonly ThumbnailMark[];
  readonly root: HTMLElement;
}): JSX.Element {
  const { host, actions, pageTheme } = useChrome();
  const { pageIndex, label, current, root } = props;
  const theme = useAtomValue(pageTheme);
  const cell = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [page, setPage] = useState<ThumbnailPage | null>(null);
  useLayoutEffect(() => {
    const element = cell.current!;
    const View = element.ownerDocument.defaultView!.IntersectionObserver;
    const observer = new View(
      (entries) => setNear(entries.at(-1)!.isIntersecting),
      { root, rootMargin: AHEAD },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  useLayoutEffect(() => {
    const target = canvas.current;
    if (!near || !target) return;
    const lifetime = new AbortController();
    actions
      .renderThumbnail(pageIndex, target, { signal: lifetime.signal, theme })
      .then(
        (drawn) => {
          if (!lifetime.signal.aborted) setPage(drawn);
        },
        () => {},
      );
    return () => {
      lifetime.abort();
      target.width = 0;
      target.height = 0;
      setPage(null);
    };
  }, [actions, near, pageIndex, theme]);
  useLayoutEffect(() => {
    if (current && !root.querySelector(":active"))
      keepInSight(root, cell.current!);
  }, [current, root]);
  const name = host.t("pdf_reader_page", { page: label });
  const menu = (at: MouseEvent | HTMLElement) =>
    actions.showMenu({ kind: "thumbnail", pageIndex }, at);
  return (
    <div ref={cell} className="zpr:flex zpr:flex-col zpr:items-center">
      <a
        href={`#page=${pageIndex + 1}`}
        tabIndex={props.reached ? 0 : -1}
        data-index={pageIndex}
        data-zpr-control=""
        data-zpr-part="thumbnail"
        data-page-number={pageIndex + 1}
        data-active={current ? "" : undefined}
        aria-label={name}
        aria-current={current ? "page" : undefined}
        className="zpr:group zpr:relative zpr:w-full zpr:no-underline zpr:focus-visible:outline-2 zpr:focus-visible:outline-offset-2 zpr:focus-visible:outline-accent"
        onClick={(event) => {
          event.preventDefault();
          actions.goToPage(pageIndex);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          menu(event);
        }}
      >
        <canvas
          ref={canvas}
          data-painted={page ? "" : undefined}
          className="zpr:block zpr:w-full zpr:rounded-sm zpr:border zpr:border-dashed zpr:border-border zpr:bg-paper zpr:data-painted:border-solid zpr:data-painted:shadow-thumbnail zpr:group-hover:border-accent zpr:group-data-active:border-2 zpr:group-data-active:border-accent"
          style={{ aspectRatio: page?.ratio ?? LETTER_RATIO }}
        />
        {page &&
          props.marks.flatMap(({ color, rects }, mark) =>
            rects.map((rect, part) => (
              <span
                key={`${mark}:${part}`}
                aria-hidden="true"
                data-zpr-part="thumbnail-mark"
                style={{ ...page.toBox(rect), backgroundColor: color }}
                className="zpr:pointer-events-none zpr:absolute zpr:opacity-40"
              />
            )),
          )}
      </a>
      <div
        data-active={current ? "" : undefined}
        className="zpr:flex zpr:min-h-8 zpr:items-center zpr:justify-center zpr:text-xs zpr:text-muted zpr:finger:min-h-11 zpr:data-active:text-foreground"
      >
        <span>{label}</span>
        {current && (
          <IconButton
            icon="lucide-ellipsis"
            part="page-more"
            popup="menu"
            label={`${host.t("pdf_reader_more_options")}, ${name}`}
            onClick={menu}
          />
        )}
      </div>
    </div>
  );
}

export function Pages(props: { readonly nameId: string }): JSX.Element {
  const { state, labels, document, contributed, actions } = useChrome();
  const { pageCount, pageIndex, showPageLabels } = useAtomValue(state);
  const pageLabels = useAtomValue(labels);
  const current = useAtomValue(document);
  const marks = useAtomValue(contributed)["sidebar-tab"].flatMap(
    ({ value }) => value.thumbnailMarks,
  );
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [reached, setReached] = useState<number | null>(null);
  useEffect(() => setReached(null), [pageIndex]);
  const onKeyDown = (event: KeyboardEvent) => {
    const { target, key, ctrlKey, metaKey, altKey } = event;
    const link = (target as Element).closest<HTMLElement>("a[data-index]");
    if (!link || ctrlKey || metaKey || altKey) return;
    const at = Number(link.dataset.index);
    const grid = event.currentTarget as HTMLElement;
    const { direction, gridTemplateColumns } = getComputedStyle(grid);
    const to = gridMove(pageCount, {
      at,
      columns: gridTemplateColumns.split(" ").length,
      key,
      rtl: direction === "rtl",
    });
    if (key === " ") actions.goToPage(at);
    else if (to !== null) {
      setReached(to);
      const next = grid.querySelector<HTMLElement>(`a[data-index="${to}"]`)!;
      next.focus({ preventScroll: true });
      keepInSight(root!, next);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div
      ref={setRoot}
      data-zpr-part="thumbnails"
      className="zpr:min-h-0 zpr:flex-1 zpr:overflow-y-auto zpr:p-3 zpr:pb-[calc(--spacing(3)+var(--zpr-lower-room,0px))]"
    >
      {root && current && (
        <div
          role="group"
          aria-labelledby={props.nameId}
          onKeyDown={onKeyDown}
          className="zpr:grid zpr:grid-cols-[repeat(auto-fill,minmax(var(--zpr-thumbnail-width),1fr))] zpr:gap-x-3 zpr:gap-y-1"
        >
          {Array.from({ length: pageCount }, (_, index) => (
            <Thumbnail
              key={`${current.key}:${index}`}
              pageIndex={index}
              label={pageText(pageLabels, showPageLabels, index)}
              current={index === pageIndex}
              reached={index === (reached ?? pageIndex)}
              marks={marks.filter((mark) => mark.pageIndex === index)}
              root={root}
            />
          ))}
        </div>
      )}
    </div>
  );
}
