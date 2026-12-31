/** @jsxImportSource preact */
import type { FindWords, MenuItem } from "#/core/host.ts";
import type { ContentsView } from "#/core/state/contents.ts";
import { useAtomValue } from "@effect/atom-react";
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
  const { host, actions, outline, contents, labels, state, registry } =
    useChrome();
  const shown = useAtomValue(outline);
  const sections = useAtomValue(contents.sections);
  const places = useAtomValue(contents.places);
  const current = useAtomValue(contents.current);
  const view = useAtomValue(contents.view);
  const pageLabels = useAtomValue(labels);
  const { showPageLabels } = useAtomValue(state);
  const { query } = view;
  const words = query.trim();
  const [find, setFind] = useState<FindWords | null>(null);
  const folded = useMemo(
    () => view.folded ?? foldedAtFirst(sections),
    [view.folded, sections],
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
    (next: Partial<ContentsView>) =>
      registry.set(contents.view, { ...registry.get(contents.view), ...next }),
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
        if (registry.get(contents.view).query === "") return false;
        change({ query: "" });
        return true;
      }),
    [actions, change, contents, registry],
  );
  useLayoutEffect(() => {
    if (wanted === null) return;
    setWanted(null);
    focusRow(wanted);
  }, [wanted]);

  if (shown.kind === "loading") return null;
  if (shown.kind === "none")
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
  const go = (index: number) => {
    const { dest, url, action, items } = sections[index]!.node;
    change({ wentTo: index });
    setReached(index);
    if (url) actions.openUrl(url);
    else if (action) actions.runAction(action);
    else if (dest !== null && dest !== "") actions.goToDestination(dest);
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
    if (key === "Enter" || key === " ") go(index);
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
          change({ query: "", folded: unfoldedTo(sections, folded, current!) });
          setWanted(current);
        },
      },
    ];
    const node = current === null ? null : sections[current]!.node;
    await actions.showSectionMenu(node, button, items);
  };
  const tools = (
    <div className="zpr:flex zpr:shrink-0 zpr:items-center zpr:gap-1 zpr:px-2 zpr:pb-1">
      <SearchField
        value={query}
        label={host.t("pdf_reader_search_contents")}
        clearLabel={host.t("pdf_reader_clear_search")}
        part="contents-search"
        inputRef={field}
        onChange={(next) => change({ query: next })}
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
      {at !== "sheet" && tools}
      <div
        ref={list}
        data-zpr-part="outline"
        className="zpr:min-h-0 zpr:flex-1 zpr:overflow-y-auto zpr:p-2 zpr:pb-[calc(--spacing(2)+var(--zpr-lower-room,0px))]"
      >
        {shown.kind === "offered" && (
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
                change({ query: "" });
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
                onPress={() => go(index)}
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
      {at === "sheet" && tools}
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
