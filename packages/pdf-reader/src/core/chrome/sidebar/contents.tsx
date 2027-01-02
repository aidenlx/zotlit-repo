/** @jsxImportSource preact */
import type { FindWords, MenuItem } from "#/core/host.ts";
import type { ShownContents } from "#/core/state/contents.ts";
import { useAtomValue } from "@effect/atom-react";
import { cx } from "class-variance-authority";
import type { JSX } from "preact";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";

import { followInSight, keepInSight } from "./in-sight.ts";
import type { ListAt } from "./list.tsx";

import { pageText, useChrome } from "#/core/chrome/model.ts";
import { Button } from "#/core/chrome/native/button.tsx";
import { IconButton } from "#/core/chrome/native/icon-button.tsx";
import { SearchField } from "#/core/chrome/native/search-field.tsx";
import { TreeRow } from "#/core/chrome/native/tree-row.tsx";
import {
  contentsRows,
  foldable,
  foldedAtFirst,
  rowOf,
  unfoldedTo,
} from "#/core/shell/contents-rows.ts";
import { treeMove } from "#/core/shell/list-keys.ts";

export function Contents(props: {
  readonly at: ListAt;
  readonly nameId: string;
}): JSX.Element | null {
  const { at, nameId } = props;
  const inSheet = at === "sheet";
  const { host, actions, outline, contents, labels, state, registry } =
    useChrome();
  const { kind } = useAtomValue(outline);
  const shown = useAtomValue(contents.shown);
  const { sections, places } = shown;
  const current = useAtomValue(contents.current);
  const query = useAtomValue(contents.query);
  const pageLabels = useAtomValue(labels);
  const { showPageLabels } = useAtomValue(state);
  const words = query.trim();
  const [find, setFind] = useState<FindWords | null>(null);
  const folded = useMemo(
    () => shown.folded ?? foldedAtFirst(sections),
    [shown.folded, sections],
  );
  const rows = useMemo(
    () => contentsRows(sections, { folded, words, find }),
    [sections, folded, words, find],
  );
  const here = current === null ? null : rowOf(sections, rows, current);
  const [reached, setReached] = useState<number | null>(null);
  const [wanted, setWanted] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null!);
  const change = useCallback(
    (next: Partial<Pick<ShownContents, "folded" | "wentTo">>) =>
      registry.set(contents.shown, {
        ...registry.get(contents.shown),
        sections,
        ...next,
      }),
    [contents, registry, sections],
  );
  const search = useCallback(
    (next: string) => registry.set(contents.query, next),
    [contents, registry],
  );
  const rowElement = (index: number) =>
    list.current?.querySelector<HTMLElement>(`[data-index="${index}"]`);

  const focusRow = (index: number) => {
    setReached(index);
    const row = rowElement(index);
    if (!row) return;
    row.focus({ preventScroll: true });
    keepInSight(list.current!, row);
  };

  useEffect(() => actions.placeSections(), [actions, sections]);
  useEffect(() => {
    void host.findWords().then((found) => setFind(() => found));
  }, [host]);
  useLayoutEffect(() => {
    const row = here === null ? null : rowElement(here);
    if (row && list.current) followInSight(list.current, row);
  }, [here]);
  const searches = words !== "";
  useEffect(
    () =>
      actions.onEscape(() => {
        const focused = list.current?.ownerDocument.activeElement;
        if (!focused || focused !== field.current) return false;
        if (registry.get(contents.query) === "") return false;
        search("");
        return true;
      }),
    [actions, contents, registry, search],
  );
  useLayoutEffect(() => {
    if (wanted === null) return;
    setWanted(null);
    focusRow(wanted);
  }, [wanted]);

  if (kind === "loading") return null;
  if (kind === "none")
    return (
      <Nothing
        text={host.t("pdf_reader_no_contents")}
        action={{
          label: host.t("pdf_reader_pages"),
          run: () => actions.set({ sidebar: { panel: "thumbnails" } }),
        }}
      />
    );

  const fold = (index: number, open: boolean) => {
    const next = new Set(folded);
    if (open) next.delete(index);
    else next.add(index);
    change({ folded: next });
  };
  const go = (index: number, key: boolean) => {
    const { dest, url, action, items } = sections[index]!.node;
    change({ wentTo: index });
    setReached(index);
    if (url) actions.openUrl(url);
    else if (action) actions.runAction(action);
    else if (dest !== null && dest !== "") actions.goToDestination(dest, key);
    else if (items.length > 0 && !searches) fold(index, folded.has(index));
  };
  const reachable = rows.some(({ index }) => index === reached)
    ? reached
    : (here ?? rows[0]?.index);
  const onKeyDown = (event: KeyboardEvent) => {
    const { target, key, ctrlKey, metaKey, altKey } = event;
    const element = (target as Element).closest<HTMLElement>("[data-index]");
    if (!element || ctrlKey || metaKey || altKey) return;
    const index = Number(element.dataset.index);
    if (key === "Enter" || key === " ") go(index, true);
    else {
      const move = treeMove(
        rows.map((row) => ({
          fold: row.fold,
          level: sections[row.index]!.level,
        })),
        {
          at: rows.findIndex((row) => row.index === index),
          key,
          rtl: getComputedStyle(element).direction === "rtl",
        },
      );
      if (!move) return;
      if (move.kind === "go") focusRow(rows[move.row]!.index);
      else if (!searches) fold(index, move.kind === "unfold");
    }
    event.preventDefault();
    event.stopPropagation();
  };
  const menu = async (button: HTMLButtonElement) => {
    const parents = foldable(sections);
    const items: MenuItem[] = [
      {
        id: "expand-all",
        icon: "lucide-chevrons-up-down",
        title: host.t("pdf_reader_expand_all"),
        disabled: searches || parents.every((index) => !folded.has(index)),
        run: () => change({ folded: new Set() }),
      },
      {
        id: "collapse-all",
        icon: "lucide-chevrons-down-up",
        title: host.t("pdf_reader_collapse_all"),
        disabled: searches || parents.every((index) => folded.has(index)),
        run: () => change({ folded: new Set(parents) }),
      },
      {
        id: "show-section",
        icon: "lucide-locate",
        title: host.t("pdf_reader_show_section"),
        disabled: current === null,
        run: () => {
          search("");
          change({ folded: unfoldedTo(sections, folded, current!) });
          setWanted(current);
        },
      },
    ];
    const node = current === null ? null : sections[current]!.node;
    await actions.showSectionMenu(node, button, items);
  };
  const tools = (
    <div
      className={cx(
        "zpr:flex zpr:shrink-0 zpr:items-center zpr:gap-1 zpr:px-2",
        inSheet
          ? "zpr:order-last zpr:pb-[calc(--spacing(1)+var(--zpr-lower-room,0px))]"
          : "zpr:pb-1",
      )}
    >
      <SearchField
        value={query}
        label={host.t("pdf_reader_search_contents")}
        clearLabel={host.t("pdf_reader_clear_search")}
        part="contents-search"
        inputRef={field}
        onChange={search}
        onKeyDown={(event) => {
          const [first] = rows;
          if (event.key !== "ArrowDown" || !first) return;
          event.preventDefault();
          focusRow(first.index);
        }}
      />
      <IconButton
        icon="lucide-ellipsis"
        part="contents-more"
        popup="menu"
        label={host.t("pdf_reader_more_options")}
        onClick={(button) => void menu(button)}
      />
    </div>
  );
  return (
    <>
      {tools}
      <div
        ref={list}
        data-zpr-part="outline"
        className={cx(
          "zpr:min-h-0 zpr:flex-1 zpr:overflow-y-auto zpr:p-2",
          !inSheet && "zpr:pb-[calc(--spacing(2)+var(--zpr-lower-room,0px))]",
        )}
      >
        {kind === "offered" && (
          <p className="zpr:px-1 zpr:pb-2 zpr:text-xs zpr:text-muted">
            {host.t("pdf_reader_outline_from_text")}
          </p>
        )}
        {rows.length === 0 && (
          <Nothing
            text={host.t("pdf_reader_nothing_in_contents", {
              query: words,
            })}
            action={{
              label: host.t("pdf_reader_clear_search"),
              run: () => {
                search("");
                field.current.focus();
              },
            }}
          />
        )}
        <div role="tree" aria-labelledby={nameId} onKeyDown={onKeyDown}>
          {rows.map(({ index, fold: folding, hits }) => {
            const { node, level } = sections[index]!;
            const place = places?.[index];
            return (
              <TreeRow
                key={index}
                index={index}
                part="outline-item"
                title={node.title}
                bold={node.bold}
                italic={node.italic}
                hits={hits}
                level={level}
                fold={folding}
                current={index === here}
                tabStop={index === reachable}
                end={
                  place
                    ? pageText(pageLabels, showPageLabels, place.pageIndex)
                    : null
                }
                onPress={() => go(index, false)}
                onFold={
                  folding === "none" || searches
                    ? undefined
                    : () => fold(index, folding === "folded")
                }
                onContextMenu={(event) => {
                  event.preventDefault();
                  void actions.showSectionMenu(node, event, []);
                }}
              />
            );
          })}
        </div>
      </div>
    </>
  );
}

function Nothing(props: {
  readonly text: string;
  readonly action: { readonly label: string; readonly run: () => void };
}): JSX.Element {
  return (
    <div
      data-zpr-part="list-empty"
      className="zpr:flex zpr:flex-col zpr:items-center zpr:gap-3 zpr:px-4 zpr:py-6 zpr:text-center zpr:text-sm zpr:text-muted"
    >
      <span>{props.text}</span>
      <Button
        label={props.action.label}
        part="list-empty-action"
        onClick={props.action.run}
      />
    </div>
  );
}
