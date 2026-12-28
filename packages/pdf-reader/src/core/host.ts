import type { ReaderStringKey } from "#/generated/strings.ts";

import type { WordCutter } from "@zotlit/pdf-structure";

export interface MenuItem {
  readonly id: string;
  readonly title: string;
  readonly icon?: string;
  readonly section?: "copy" | "link" | "action" | "view" | "system";
  readonly checked?: boolean;
  readonly disabled?: boolean;
  run(): void;
}

export interface ReaderLogRecord {
  readonly level: "debug" | "info" | "warn" | "error";
  readonly area: string;
  readonly message: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface ReaderHost {
  t(
    key: ReaderStringKey,
    vars?: Readonly<Record<string, string | number>>,
  ): string;
  dateTime(iso: string): string;
  icon(element: HTMLElement, name: string): void;
  menu(at: MouseEvent | HTMLElement, items: readonly MenuItem[]): void;
  copy(text: string): Promise<void>;
  link(subpath: string, alias: string): string | null;
  /** The links also open in Obsidian's own PDF view, which knows no passage: they get its `selection` or `annotation` too. */
  readonly linksPosition?: boolean;
  openExternal(url: string): void;
  readonly storage: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
  readonly ownTextSelection?: boolean;
  /** Width in CSS pixels, at each side of the window, where the system takes a sideways drag for itself. */
  readonly systemEdge?: number;
  hanCutter?(): WordCutter | undefined;
  lookUp?(text: string): void;
  watchTheme?(onChange: () => void): () => void;
  report(
    error: unknown,
    where: { readonly extension?: string; readonly phase: string },
  ): void;
  log?(record: ReaderLogRecord): void;
}
