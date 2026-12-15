import type {
  QueryFile,
  QueryFileDataset,
  QueryFileView,
} from "#core/query-view/query-file.ts";
import { setIcon } from "obsidian";

import { foldFilterTree } from "@zotlit/filter-expression";
import type { FilterTree } from "@zotlit/filter-expression";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { layoutOf } from "./layouts.ts";
import { problemText } from "./view.tsx";

import { PROBLEM_STOPS } from "#core/query-view/query-file.ts";

const IN_PREVIEW = "[data-zotlit-draft]";

export function inPreview(el: HTMLElement): boolean {
  return el.closest(IN_PREVIEW) !== null;
}

const DATASET_NAME: Record<QueryFileDataset, () => string> = {
  annotations: m.query_view_dataset_annotations,
  attachments: m.query_view_dataset_attachments,
  items: m.query_view_dataset_items,
};

const READS_NOTE_ITEM = /\bthis\.item\b/;

function readsNoteItem(tree: FilterTree | undefined): boolean {
  if (tree === undefined) return false;
  return foldFilterTree(tree, {
    leaf: (expression) => READS_NOTE_ITEM.test(expression),
    group: (_, entries) => entries.some(Boolean),
  });
}

function viewSummary(file: QueryFile, view: QueryFileView): string {
  const parts: string[] = [];
  const layout = layoutOf(view)?.name();
  if (layout !== undefined) parts.push(layout);
  const rows = DATASET_NAME[view.from ?? "annotations"]();
  if (rows !== layout) parts.push(rows);
  if (readsNoteItem(file.filters) || readsNoteItem(view.filters))
    parts.push(m.query_view_placeholder_note_item());
  return parts.join(" · ");
}

export interface PreviewPlaceholderModel {
  readonly name: string;
  readonly description: string;
  readonly views: readonly {
    name: string;
    icon: string;
    summary: string;
  }[];
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
}

export function previewPlaceholderModel({
  name,
  file = null,
  viewName = null,
}: {
  name: string | null;
  file?: QueryFile | null;
  viewName?: string | null;
}): PreviewPlaceholderModel {
  const views =
    file === null
      ? []
      : viewName === null
        ? file.views
        : file.views.filter((view) => view.name === viewName);
  const found =
    file === null
      ? []
      : [...file.problems, ...views.flatMap((view) => view.problems)];
  const problems = [
    ...found.filter((problem) => PROBLEM_STOPS[problem.code]).map(problemText),
    ...(file !== null && viewName !== null && views.length === 0
      ? [m.query_view_placeholder_no_view({ name: viewName })]
      : []),
  ];
  return {
    name: name ?? m.query_view_placeholder(),
    description: m.query_view_placeholder_desc(),
    views: views.map((view) => ({
      name: view.name,
      icon: layoutOf(view)?.icon ?? "list",
      summary: viewSummary(file!, view),
    })),
    problems,
    warnings: found
      .filter((problem) => !PROBLEM_STOPS[problem.code])
      .map(problemText),
  };
}

export function renderPreviewPlaceholder(
  el: HTMLElement,
  {
    name,
    file = null,
    viewName = null,
  }: {
    name: string | null;
    file?: QueryFile | null;
    viewName?: string | null;
  },
): void {
  const placeholder = previewPlaceholderModel({ name, file, viewName });
  el.empty();
  const box = el.createDiv({
    cls: cn(
      "zt:flex zt:flex-col zt:gap-1.5 zt:rounded-md zt:border-(length:--border-width) zt:border-solid zt:border-(--background-modifier-border) zt:px-3 zt:py-2 zt:text-sm zt:text-muted-foreground",
    ),
    attr: { "data-query-placeholder": "" },
  });
  const header = box.createDiv({
    cls: cn("zt:flex zt:flex-wrap zt:items-center zt:gap-x-2"),
  });
  setIcon(
    header.createSpan({ cls: cn("zt:flex zt:shrink-0 zt:text-faint") }),
    "list-filter",
  );
  header.createSpan({
    cls: cn("zt:font-medium zt:text-foreground"),
    text: placeholder.name,
  });
  header.createSpan({ text: placeholder.description });
  if (file === null) return;

  const list = box.createDiv({ cls: cn("zt:flex zt:flex-col zt:gap-1") });
  for (const view of placeholder.views) {
    const row = list.createDiv({
      cls: cn("zt:flex zt:flex-wrap zt:items-center zt:gap-x-2"),
      attr: { "data-query-placeholder-view": view.name },
    });
    setIcon(
      row.createSpan({ cls: cn("zt:flex zt:shrink-0 zt:text-faint") }),
      view.icon,
    );
    row.createSpan({ cls: cn("zt:text-foreground"), text: view.name });
    row.createSpan({ text: view.summary });
  }

  for (const problem of placeholder.problems) {
    const row = box.createDiv({
      cls: cn("zt:flex zt:items-start zt:gap-2 zt:text-destructive"),
      attr: { "data-query-placeholder-problem": "" },
    });
    setIcon(
      row.createSpan({ cls: cn("zt:flex zt:shrink-0 zt:pt-0.5") }),
      "alert-triangle",
    );
    row.createSpan({ text: problem });
  }
  for (const warning of placeholder.warnings) {
    const row = box.createDiv({
      cls: cn("zt:flex zt:items-start zt:gap-2 zt:text-(--text-warning)"),
      attr: { "data-query-placeholder-warning": "" },
    });
    setIcon(
      row.createSpan({ cls: cn("zt:flex zt:shrink-0 zt:pt-0.5") }),
      "triangle-alert",
    );
    row.createSpan({ text: warning });
  }
}
