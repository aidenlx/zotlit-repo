import type { SuggestModal } from "obsidian";
import { Scope } from "obsidian";

import { composing } from "@zotlit/ui/ime.ts";

export function takeEnter(modal: SuggestModal<unknown>): void {
  modal.scope = new Scope(modal.scope);
  modal.scope.register([], "Enter", (evt) => {
    if (composing(evt)) return;
    modal.selectActiveSuggestion(evt);
    return false;
  });
}

export class CurrentAnswer<T> {
  readonly #rowsEl: HTMLElement;
  readonly #keyOf: ((row: T) => string) | undefined;
  #latest: Promise<readonly T[] | null> = Promise.resolve(null);
  #pending = false;
  #choices = 0;

  constructor(
    rowsEl: HTMLElement,
    { keyOf }: { readonly keyOf?: (row: T) => string } = {},
  ) {
    this.#rowsEl = rowsEl;
    this.#keyOf = keyOf;
  }

  track<A extends readonly T[] | null>(answer: A | Promise<A>): A | Promise<A> {
    if (!(answer instanceof Promise)) {
      this.#latest = Promise.resolve(answer);
      this.#setPending(false);
      return answer;
    }
    const shown: Promise<A> = answer.finally(() => {
      if (this.#latest === shown) this.#setPending(false);
    });
    this.#latest = shown;
    this.#setPending(true);
    return shown;
  }

  get answersTypedQuery(): boolean {
    return !this.#pending;
  }

  choose(
    value: T,
    evt: MouseEvent | KeyboardEvent,
    select: (value: T) => void,
  ): void {
    const keyOf = this.#keyOf;
    if (this.answersTypedQuery) select(value);
    else if (evt.type === "keydown") this.chooseFirst(select);
    else if (keyOf) {
      const key = keyOf(value);
      void this.#chooseOnAnswer(
        (rows) => rows.find((row) => keyOf(row) === key),
        select,
      );
    }
  }

  chooseFirst(select: (value: T) => void): void {
    void this.#chooseOnAnswer((rows) => rows[0], select);
  }

  close(): void {
    this.#choices++;
    this.#latest = Promise.resolve(null);
    this.#setPending(false);
  }

  async #chooseOnAnswer(
    pick: (rows: readonly T[]) => T | undefined,
    select: (value: T) => void,
  ): Promise<void> {
    const choice = ++this.#choices;
    let rows: readonly T[] | null;
    for (let answer = this.#latest; ; answer = this.#latest) {
      try {
        rows = await answer;
      } catch {
        rows = null;
      }
      if (choice !== this.#choices) return;
      if (answer === this.#latest) break;
    }
    const row = rows === null ? undefined : pick(rows);
    if (row !== undefined) select(row);
  }

  #setPending(pending: boolean): void {
    this.#pending = pending;
    if (pending) this.#rowsEl.setAttribute("aria-busy", "true");
    else this.#rowsEl.removeAttribute("aria-busy");
  }
}
