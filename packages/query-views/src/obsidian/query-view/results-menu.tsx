import { Effect } from "effect";
import { useLayoutEffect, useRef, useState } from "react";

import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import { GhostButton } from "@zotlit/obsidian-kit/components/ghost-button.tsx";
import { PinnedPopover } from "@zotlit/obsidian-kit/components/pinned-popover.tsx";
import type { PinnedPopoverHandle } from "@zotlit/obsidian-kit/components/pinned-popover.tsx";
import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import { writeClipboardRichText } from "@zotlit/plugin-kernel/clipboard.ts";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { useUniqueId } from "@zotlit/ui";
import { composing } from "@zotlit/ui/ime.ts";

import {
  defaultsOf,
  matchedOf,
  phaseOf,
  resultsOf,
  shownView,
  useQueryViewState,
} from "./model.ts";
import { resultCountText } from "./results.ts";
import type { FieldBar } from "./search-control.tsx";
import type { ResultTable } from "./table.ts";
import { toCSV, toHTML, toTSV } from "./table.ts";
import type { QueryView } from "./view.tsx";

import { ToolbarButtonContent } from "#obsidian/query-view/toolbar-button.tsx";
import {
  PopoverAction,
  PopoverActions,
  PopoverSection,
} from "#obsidian/query-view/toolbar-popover.tsx";

function everyRowTable(view: QueryView): Promise<ResultTable> {
  const table = Promise.withResolvers<ResultTable>();
  view.run(
    view.everyRowTable().pipe(
      Effect.match({ onSuccess: table.resolve, onFailure: table.reject }),
      Effect.onInterrupt(() =>
        Effect.sync(() => table.reject(new Error("The view closed"))),
      ),
    ),
  );
  return table.promise;
}

export async function copyResults(view: QueryView): Promise<void> {
  const clipboard = (table: ResultTable) => ({
    html: toHTML(table),
    text: toTSV(table),
  });
  try {
    await writeClipboardRichText(
      view.state.getState().results?.overflowed
        ? everyRowTable(view).then(clipboard)
        : clipboard(view.table()),
    );
    new BaseNotice(m.query_view_copied());
  } catch (error) {
    Effect.runSyncWith(logServices)(
      Effect.logWarning("The Query View could not copy its results").pipe(
        Effect.annotateLogs({ error }),
        withLogCategory("views", "query-view", "results"),
      ),
    );
    new BaseNotice(m.query_view_copy_failed());
  }
}

export const saveResults = (name: string, table: ResultTable) =>
  HostFiles.use((files) =>
    files.save({
      name: `${name}.csv`,
      type: "text/csv",
      bytes: new TextEncoder().encode(toCSV(table)),
    }),
  );

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    HostFiles: HostFiles;
  }
}

export function exportResults(view: QueryView): void {
  const name = view.state.getState().saved?.name || m.query_view_results_menu();
  view.runTask(
    Effect.flatMap(view.everyRowTable(), (table) =>
      Effect.asVoid(saveResults(name, table)),
    ),
    () => m.query_view_export_failed(),
  );
}

export function CountText({ view }: { view: QueryView }) {
  const phase = useQueryViewState(view, phaseOf);
  const results = useQueryViewState(view, resultsOf);
  const text = resultCountText(phase, results);
  if (text === null) return null;
  if (!results) return <span data-query-count="">{text}</span>;
  const { count, matched } = results;
  return (
    <span
      className="zt:tabular-nums"
      data-query-count={count}
      data-query-matched={matched}
    >
      {text}
    </span>
  );
}

function LimitField({ view, close }: { view: QueryView; close: () => void }) {
  const limit = useQueryViewState(view, (s) => s.saved?.limit);
  const [text, setText] = useState(limit === undefined ? "" : String(limit));
  const [invalid, setInvalid] = useState(false);
  const id = useUniqueId();
  return (
    <PopoverSection className="zt:px-(--size-4-2) zt:pt-(--size-4-1) zt:pb-(--size-4-2) zt:text-sm">
      <label htmlFor={id} className="zt:px-(--size-2-1) zt:py-(--size-2-2)">
        {m.query_view_limit()}
      </label>
      <input
        id={id}
        type="number"
        min={1}
        step={1}
        value={text}
        placeholder={m.query_view_limit_placeholder()}
        data-query-limit=""
        aria-invalid={invalid || undefined}
        className="zt:w-full zt:aria-invalid:[--background-modifier-border-focus:var(--background-modifier-error)] zt:aria-invalid:[--background-modifier-border-hover:var(--background-modifier-error)] zt:aria-invalid:[--background-modifier-border:var(--background-modifier-error)]"
        onChange={(event) => {
          const next = event.currentTarget.value;
          setText(next);
          if (next === "") {
            setInvalid(false);
            view.document.editView({ limit: undefined }, { typed: true });
            return;
          }
          const value = Number(next);
          const valid = Number.isInteger(value) && value > 0;
          setInvalid(!valid);
          if (valid) view.document.editView({ limit: value }, { typed: true });
        }}
        onKeyDown={(event) => {
          if (composing(event) || event.key !== "Enter") return;
          event.preventDefault();
          close();
        }}
      />
    </PopoverSection>
  );
}

function ShowAll({
  view,
  limited,
  close,
}: {
  view: QueryView;
  limited: boolean;
  close: () => void;
}) {
  const phase = useQueryViewState(view, phaseOf);
  const matched = useQueryViewState(view, matchedOf);
  return (
    <PopoverAction
      icon="rotate-ccw"
      data-query-show-all=""
      disabled={!limited || phase !== "ready"}
      className="zt:disabled:cursor-default zt:disabled:text-faint zt:disabled:hover:bg-transparent zt:disabled:[&_svg]:text-faint"
      onClick={() => {
        view.document.editView({ limit: undefined });
        close();
      }}
    >
      {m.query_view_show_all({ count: matched })}
    </PopoverAction>
  );
}

export function ResultsPanel({
  view,
  find,
  close,
}: {
  view: QueryView;
  find: FieldBar;
  close: () => void;
}) {
  const limited = useQueryViewState(
    view,
    (s) => shownView(s)?.limit !== undefined,
  );
  return (
    <>
      {view.can.limit && <LimitField view={view} close={close} />}
      <PopoverActions>
        {view.can.limit && (
          <ShowAll view={view} limited={limited} close={close} />
        )}
        {view.can.search && (
          <PopoverAction
            icon="text-search"
            data-query-find-open=""
            onClick={() => {
              close();
              find.show();
            }}
          >
            {m.query_view_find()}
          </PopoverAction>
        )}
        <PopoverAction
          icon="copy"
          data-query-copy=""
          onClick={() => {
            close();
            void copyResults(view);
          }}
        >
          {m.query_view_copy()}
        </PopoverAction>
        <PopoverAction
          icon="file-down"
          data-query-export=""
          onClick={() => {
            close();
            exportResults(view);
          }}
        >
          {m.query_view_export_csv()}
        </PopoverAction>
      </PopoverActions>
    </>
  );
}

export function ResultsMenu({
  view,
  find,
}: {
  view: QueryView;
  find: FieldBar;
}) {
  const current = useQueryViewState(view, shownView);
  useQueryViewState(view, defaultsOf);
  const [open, setOpen] = useState(false);
  const button = find.buttonRef;
  const handle = useRef<PinnedPopoverHandle>(null);
  const popup = useRef<HTMLDivElement>(null);
  const close = () => handle.current?.hide();
  useLayoutEffect(() => {
    if (open && !Platform.isMobile)
      popup.current
        ?.querySelector<HTMLInputElement>("[data-query-limit]")
        ?.focus();
  }, [open]);
  if (!current) return null;
  return (
    <>
      <GhostButton
        ref={button}
        onClick={() => handle.current?.toggle()}
        aria-expanded={open}
        data-query-results=""
        active={view.setByResearcher(current).limit !== undefined}
        open={open}
        hook={themeHook.queryToolbarButton}
        className="zt:me-auto zt:shrink"
      >
        <ToolbarButtonContent
          label={<CountText view={view} />}
          keepLabel
          labelClassName={cn("zt:text-xs")}
        />
      </GhostButton>
      <PinnedPopover
        ref={popup}
        anchor={button}
        handle={handle}
        data-query-results-popup=""
        onOpenChange={setOpen}
        variant="chooser-menu"
        className="zt:flex zt:max-h-(--zt-popover-max-height) zt:max-w-80 zt:min-w-60 zt:flex-col"
      >
        {open && <ResultsPanel view={view} find={find} close={close} />}
      </PinnedPopover>
    </>
  );
}
