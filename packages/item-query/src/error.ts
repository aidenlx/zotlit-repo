import { Predicate, Schema } from "effect";

import type { QueryDataset } from "./dataset.ts";
import type { Diagnostic } from "./diagnose.ts";
import { diagnose } from "./diagnose.ts";
import type { ItemQueryFault, Span } from "./fault.ts";
import type { FormulaDiagnostics, QueryContext } from "./request.ts";

export type ItemQueryErrorCode =
  | "duplicate-library"
  | "invalid-group"
  | "invalid-path"
  | "unknown-field"
  | "unknown-path"
  | "unsortable-field"
  | "invalid-limit"
  | "invalid-search"
  | "relevance-without-search"
  | "matches-without-search"
  | "match-without-search"
  | "invalid-filter"
  | "unfilterable-field"
  | "unknown-function"
  | "unknown-property"
  | "wrong-argument-count"
  | "wrong-argument-type"
  | "wrong-operand-type"
  | "invalid-context"
  | "unbound-context"
  | "invalid-formula-name"
  | "invalid-formula-result"
  | "unknown-formula"
  | "formula-cycle"
  | "reads-faulted-formula"
  | "unsupported-regexp";

export interface ItemQueryErrorLocation {
  readonly argument:
    | "libraries"
    | "filter"
    | "search"
    | "searchKinds"
    | "fields"
    | "sort"
    | "limit"
    | "group"
    | "context"
    | "formulas";
  readonly index?: number;
  readonly path?: string;
  readonly span?: Span;
}

export class ItemQueryError extends Schema.TaggedError<
  ItemQueryError,
  { readonly brand: unique symbol }
>()("ItemQueryError", {
  fault: Schema.declare((input: unknown): input is ItemQueryFault =>
    Predicate.isObject(input),
  ),
  dataset: Schema.declare((input: unknown): input is QueryDataset =>
    Predicate.isObject(input),
  ),
  argumentText: Schema.optionalKey(Schema.String),
  location: Schema.declare((input: unknown): input is ItemQueryErrorLocation =>
    Predicate.isObject(input),
  ),
  context: Schema.optionalKey(
    Schema.UndefinedOr(
      Schema.declare((input: unknown): input is QueryContext =>
        Predicate.isObject(input),
      ),
    ),
  ),
  formulaDiagnostics: Schema.optionalKey(
    Schema.UndefinedOr(
      Schema.declare((input: unknown): input is FormulaDiagnostics =>
        Predicate.isObject(input),
      ),
    ),
  ),
}) {
  #diagnostic: Diagnostic<ItemQueryErrorCode> | undefined;

  get code(): ItemQueryErrorCode {
    return this.diagnostic.code;
  }
  override get message(): string {
    return this.diagnostic.message;
  }
  get hint(): string {
    return this.diagnostic.hint;
  }

  get diagnostic(): Diagnostic<ItemQueryErrorCode> {
    this.#diagnostic ??= diagnose(this.fault, this.argumentText ?? "", {
      ...this.location,
      dataset: this.dataset,
      context: this.context,
    });
    return this.#diagnostic;
  }
}

const matchesItemQueryError = Schema.is(ItemQueryError);

export const isItemQueryError = (input: unknown): input is ItemQueryError =>
  matchesItemQueryError(input);
