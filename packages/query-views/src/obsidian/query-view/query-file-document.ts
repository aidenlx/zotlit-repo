import type {
  FilterSection,
  QueryFile,
  QueryFileDataset,
  QueryFileView,
  QueryFileViewEdit,
} from "#core/query-view/query-file.ts";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type { MatchTree } from "@zotlit/templates/facade";

import * as edits from "./view-edits.ts";
import { viewProperties } from "./view-properties.ts";
import type { QueryViewHost } from "./view.tsx";

import {
  editView,
  formulaProperty,
  parseQueryFile,
  removeFormula,
  serializeQueryFile,
  withDisplayName,
  withFilters,
  withFormula,
  withGroupName,
} from "#core/query-view/query-file.ts";

export type DocumentHost = Pick<
  QueryViewHost,
  "text" | "textInNote" | "onSelectView"
>;

export interface ShownChange {
  renamed?: boolean;
  fromOutside?: boolean;
}

export interface DocumentEvents {
  show: (change?: ShownChange) => void;
  saveFailed: (failed: boolean) => void;
  win: () => Window;
}

export interface EditTiming {
  typed?: boolean;
}

export type ViewId = number;

export class QueryFileDocument {
  readonly #host: DocumentHost;
  readonly #events: DocumentEvents;
  #text: string | null = null;
  #file: QueryFile | null = null;
  #ids: readonly ViewId[] = [];
  #nextId: ViewId = 0;
  #wanted: string | null = null;
  #shown = -1;
  #cleared = false;

  constructor(host: DocumentHost, events: DocumentEvents) {
    this.#host = host;
    this.#events = events;
  }

  get text(): string | null {
    return this.#text;
  }

  get file(): QueryFile | null {
    return this.#file;
  }

  get view(): QueryFileView | null {
    return this.#file?.views[this.#shown] ?? null;
  }

  get viewId(): ViewId | null {
    return this.view && this.#ids[this.#shown]!;
  }

  get wanted(): string | null {
    return this.#wanted;
  }

  follow(): () => void {
    this.#take();
    return this.#host.text.follow({
      textChanged: () => this.#take(),
      saveFailed: (failed) => this.#events.saveFailed(failed),
    });
  }

  setText(text: string): boolean {
    const changed = text !== this.#text;
    this.#cleared = false;
    this.#host.text.give(text);
    this.#take();
    return changed;
  }

  takeLatest(): Pick<QueryFileDocument, "file" | "view"> {
    this.#take();
    return { file: this.file, view: this.view };
  }

  #take(): void {
    const { text } = this.#host.text;
    if (this.#cleared || text === null || text === this.#text) return;
    this.#text = text;
    const file = parseQueryFile(text);
    this.#ids = this.#idsOf(file);
    this.#file = file;
    this.#choose({ fromOutside: true });
  }

  #idsOf(next: QueryFile): ViewId[] {
    const views = this.#file?.views ?? [];
    const gone = new Set(this.#ids);
    const byName = next.views.map(({ name }) => {
      const id = this.#ids.find(
        (id, at) => gone.has(id) && views[at]!.name === name,
      );
      if (id !== undefined) gone.delete(id);
      return id;
    });
    return byName.map((id, at) => {
      if (id !== undefined) return id;
      const renamed = this.#ids[at];
      return renamed !== undefined && gone.has(renamed)
        ? renamed
        : this.#nextId++;
    });
  }

  selectView(name: string | null): void {
    if (name === this.#wanted && this.view?.name === name) return;
    this.#wanted = name;
    this.#choose();
  }

  clear(): void {
    this.#cleared = true;
    this.#text = null;
    this.#file = null;
    this.#ids = [];
  }

  get viewName(): string | null {
    return this.view?.name ?? this.#wanted;
  }

  pickView(name: string): void {
    this.selectView(name);
    this.#host.onSelectView?.(name);
  }

  get canSave(): boolean {
    return this.#host.text.canWrite;
  }

  editView(edit: QueryFileViewEdit, timing: EditTiming = {}): void {
    const { file, view } = this.takeLatest();
    if (!file || !view) return;
    this.#commit(editView(file, view, edit), this.#shown, timing);
  }

  /** Saves nothing when the file stays the same, but still shows it, because the screen can hold a typed search. */
  replaceFile(next: QueryFile): void {
    const { file } = this.takeLatest();
    if (!file) return;
    if (serializeQueryFile(next) === serializeQueryFile(file))
      this.#events.show();
    else this.#commit(next, this.#shown);
  }

  setFilters(section: FilterSection, filters: MatchTree | undefined): boolean {
    const { file, view } = this.takeLatest();
    if (!file || !view) return false;
    const index = section === "all" ? null : this.#shown;
    this.#commit(withFilters(file, index, filters), this.#shown, {
      draft: this.#host.textInNote === true,
    });
    return true;
  }

  nameGroup(group: string, name: string): boolean {
    const { file } = this.takeLatest();
    if (!file || !this.view) return false;
    this.#commit(
      withGroupName(file, this.#shown, { group, name }),
      this.#shown,
    );
    return true;
  }

  renameProperty(property: string, name: string): boolean {
    const { file, view } = this.takeLatest();
    if (!file || !view) return false;
    this.#commit(
      withDisplayName(file, property, name.trim() || undefined),
      this.#shown,
    );
    return true;
  }

  saveFormula(name: string, text: string, label?: string): boolean {
    const { file, view } = this.takeLatest();
    if (!file || !view) return false;
    let next = withFormula(file, name, text);
    const property = formulaProperty(name);
    if (label !== undefined)
      next = withDisplayName(next, property, label.trim() || undefined);
    if (!Object.hasOwn(file.formulas ?? {}, name)) {
      const properties = viewProperties(file, view);
      const shown = properties.visible.map((entry) => entry.path);
      if (!shown.includes(property))
        next = editView(next, view, {
          order: properties.orderOf([...shown, property]),
        });
    }
    this.#commit(next, this.#shown);
    return true;
  }

  removeFormula(name: string): boolean {
    const { file, view } = this.takeLatest();
    if (!file || !view) return false;
    this.#commit(removeFormula(file, name), this.#shown);
    return true;
  }

  addView(base: string = m.query_view_new_view_name()): string {
    const { file } = this.takeLatest();
    if (!file) return base;
    const edit = edits.addView(file, base, this.view?.from ?? "annotations");
    this.#commit(edit.file, file.views.length, {
      ids: [...this.#ids, this.#nextId++],
    });
    return edit.name;
  }

  renameView(index: number, name: string): void {
    const { file } = this.takeLatest();
    if (!file) return;
    this.#commit(edits.renameView(file, index, name), this.#shown, {
      renamed: true,
    });
  }

  duplicateView(index: number): void {
    const { file } = this.takeLatest();
    if (!file) return;
    this.#commit(edits.duplicateView(file, index).file, index + 1, {
      ids: this.#ids.toSpliced(index + 1, 0, this.#nextId++),
    });
  }

  deleteView(index: number): void {
    const { file } = this.takeLatest();
    if (!file || file.views.length <= 1) return;
    const shown = this.#shown;
    this.#commit(
      edits.deleteView(file, index).file,
      shown === index
        ? Math.max(0, index - 1)
        : shown > index
          ? shown - 1
          : shown,
      { ids: this.#ids.toSpliced(index, 1) },
    );
  }

  moveView(from: number, to: number): void {
    const { file } = this.takeLatest();
    if (!file || from === to) return;
    const shown = this.#shown;
    this.#commit(
      edits.moveView(file, from, to),
      shown === from
        ? to
        : from < shown && to >= shown
          ? shown - 1
          : from > shown && to <= shown
            ? shown + 1
            : shown,
      { ids: this.#ids.toSpliced(from, 1).toSpliced(to, 0, this.#ids[from]!) },
    );
  }

  setViewOption(index: number, key: string, value: unknown): void {
    const { file } = this.takeLatest();
    if (!file) return;
    this.#commit(edits.setViewOption(file, index, { key, value }), this.#shown);
  }

  setViewLayout(index: number, type: string): void {
    const { file } = this.takeLatest();
    if (!file) return;
    this.#commit(edits.setViewLayout(file, index, type), this.#shown);
  }

  setViewDataset(index: number, dataset: QueryFileDataset): void {
    const { file } = this.takeLatest();
    if (!file) return;
    this.#commit(edits.setViewDataset(file, index, dataset), this.#shown);
  }

  flush(): Promise<void> {
    return this.#host.text.flush();
  }

  #commit(
    next: QueryFile,
    place: number,
    {
      typed,
      draft,
      renamed = false,
      ids = this.#ids,
    }: EditTiming & {
      draft?: boolean;
      renamed?: boolean;
      ids?: readonly ViewId[];
    } = {},
  ): void {
    const text = serializeQueryFile(next);
    const before = this.view?.name ?? null;
    const file = parseQueryFile(text);
    this.#text = text;
    this.#file = file;
    this.#ids = ids;
    const view = file.views[place];
    if (view) {
      if (placeOf(file, this.#wanted, place) !== place)
        this.#wanted = view.name;
      this.#shown = place;
      this.#events.show({ renamed });
      if (view.name !== before) this.#host.onSelectView?.(view.name);
    } else this.#choose();
    this.#host.text.edit(
      text,
      draft ? "draft" : typed ? this.#events.win() : null,
    );
  }

  #choose(change?: ShownChange): void {
    if (!this.#file) return;
    this.#shown = placeOf(this.#file, this.#wanted, this.#shown);
    this.#events.show(change);
  }
}

function placeOf(
  file: QueryFile,
  wanted: string | null,
  prefer: number,
): number {
  if (wanted === null) return file.views.length > 0 ? 0 : -1;
  if (file.views[prefer]?.name === wanted) return prefer;
  return file.views.findIndex((view) => view.name === wanted);
}
