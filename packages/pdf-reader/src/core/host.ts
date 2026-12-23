import type { ReaderStringKey } from "#/generated/strings.ts";
import type * as Redacted from "effect/Redacted";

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

export interface LegacyTextRequest {
  readonly password: Redacted.Redacted<string> | undefined;
  bytes(): Promise<Uint8Array | null>;
}

export interface LegacyText extends Disposable {
  items(pageIndex: number): Promise<readonly string[] | null>;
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
  icon(element: HTMLElement, name: string): void;
  menu(at: MouseEvent | HTMLElement, items: readonly MenuItem[]): void;
  copy(text: string): Promise<void>;
  link(subpath: string, alias?: string): string | null;
  openExternal(url: string): void;
  readonly storage: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
  readonly ownTextSelection?: boolean;
  /** Cuts Han text into words with a dictionary that the platform may lack. */
  hanCutter?(): WordCutter | undefined;
  lookUp?(text: string): void;
  watchTheme?(onChange: () => void): () => void;
  legacyText?(request: LegacyTextRequest): LegacyText;
  report(
    error: unknown,
    where: { readonly extension?: string; readonly phase: string },
  ): void;
  log?(record: ReaderLogRecord): void;
}
