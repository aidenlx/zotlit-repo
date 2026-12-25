import { cn } from "@zotlit/obsidian-kit/utils.ts";

import type { BatchRow } from "./dom.ts";
import {
  listGroup,
  ROW_ICON,
  ROW_ICON_CLASS,
  RowStatusBoard,
  section,
  profileChoiceControl,
  profileListGroup,
} from "./dom.ts";
import type {
  BatchCounts,
  BatchManifest,
  BatchListControls,
  BatchProfileChoice,
} from "./types.ts";

export interface FlatTask extends BatchRow {
  id: number;
  kind: string;
}

export interface FlatGroupDef {
  kind: string;
  header: (args: { count: number }) => string;
  profileChoice?: BatchProfileChoice;
}

export interface FlatManifestOptions {
  tasks: readonly FlatTask[];
  notFound: readonly { label: string }[];
  groups: readonly FlatGroupDef[];
  profileChoices?: readonly BatchProfileChoice[];
  upToDate?: readonly BatchRow[];
  upToDateHeader?: (args: { count: number }) => string;
  kept?: readonly BatchRow[];
  keptHeader?: (args: { count: number }) => string;
  notFoundHeader: (args: { count: number }) => string;
  skippedHeader?: (args: { count: number }) => string;
  abortedHeader: (args: { count: number }) => string;
}

export class FlatManifest implements BatchManifest {
  readonly options: FlatManifestOptions;
  readonly #rows = new RowStatusBoard();

  constructor(options: FlatManifestOptions) {
    this.options = options;
  }

  get counts(): BatchCounts {
    return {
      actionable: this.options.tasks.length,
      notFound: this.options.notFound.length,
    };
  }

  renderList(parent: HTMLElement, controls?: BatchListControls): void {
    this.#rows.unmount();
    if (
      this.options.profileChoices !== undefined &&
      this.options.profileChoices.length > 0
    ) {
      const choices = parent.createDiv({
        cls: cn("zt:mb-6 zt:flex zt:flex-col zt:gap-4"),
      });
      for (const choice of this.options.profileChoices)
        profileChoiceControl(choices, choice, controls);
    }
    const byKind = Object.groupBy(this.options.tasks, (task) => task.kind);
    for (const group of this.options.groups) {
      const tasks = byKind[group.kind] ?? [];
      if (tasks.length === 0) continue;
      const summary = section(parent, group.header({ count: tasks.length }), {
        items: tasks,
        renderRow: (ul, task) => this.#rows.mount(ul, task),
      });
      if (group.profileChoice)
        profileChoiceControl(summary, group.profileChoice, controls);
    }
    this.#renderStatic(parent);
    listGroup(parent, {
      header: this.options.notFoundHeader({
        count: this.options.notFound.length,
      }),
      items: this.options.notFound,
      icon: "minus",
      colorCls: cn("zt:text-(--text-muted)"),
    });
  }

  #renderStatic(parent: HTMLElement): void {
    if (
      this.options.kept !== undefined &&
      this.options.kept.length > 0 &&
      this.options.keptHeader
    ) {
      listGroup(parent, {
        header: this.options.keptHeader({ count: this.options.kept.length }),
        items: this.options.kept,
        icon: "minus",
        colorCls: cn("zt:text-(--text-muted)"),
      });
    }
    const items = this.options.upToDate;
    if (
      items === undefined ||
      items.length === 0 ||
      !this.options.upToDateHeader
    )
      return;
    listGroup(parent, {
      header: this.options.upToDateHeader({ count: items.length }),
      items,
      icon: "check",
      colorCls: cn("zt:text-(--text-muted)"),
    });
  }

  setRowStatus(id: number, status: "done" | "skipped" | "failed"): void {
    this.#rows.set(id, status);
  }

  renderSummary(
    parent: HTMLElement,
    finalStatus: ReadonlyMap<number, "done" | "skipped" | "failed">,
  ): void {
    this.#rows.unmount();
    const done = this.options.tasks.filter(
      (task) => finalStatus.get(task.id) === "done",
    );
    const byKind = Object.groupBy(done, (task) => task.kind);
    for (const group of this.options.groups) {
      profileListGroup(parent, {
        profileHeader: group.header,
        header: group.header({ count: (byKind[group.kind] ?? []).length }),
        items: byKind[group.kind] ?? [],
        icon: ROW_ICON.done,
        colorCls: ROW_ICON_CLASS().done,
      });
    }
    this.#renderStatic(parent);
    listGroup(parent, {
      header: this.options.notFoundHeader({
        count: this.options.notFound.length,
      }),
      items: this.options.notFound,
      icon: "minus",
      colorCls: cn("zt:text-(--text-muted)"),
    });
    if (this.options.skippedHeader) {
      const skipped = this.options.tasks.filter(
        (task) => finalStatus.get(task.id) === "skipped",
      );
      listGroup(parent, {
        header: this.options.skippedHeader({ count: skipped.length }),
        items: skipped,
        icon: ROW_ICON.skipped,
        colorCls: ROW_ICON_CLASS().skipped,
      });
    }
    const aborted = this.options.tasks.filter(
      (task) => !finalStatus.has(task.id),
    );
    listGroup(parent, {
      header: this.options.abortedHeader({ count: aborted.length }),
      items: aborted,
      icon: ROW_ICON.pending,
      colorCls: ROW_ICON_CLASS().pending,
    });
  }
}
