import { Predicate, Schema } from "effect";

import { regex } from "@zotlit/config/regex";
import { RemovedTemplateFieldError } from "@zotlit/db/template-data";
import { MissingTemplateError } from "@zotlit/templates/facade";

import { renderFailureCause, renderFailureSpan } from "./render-failure.ts";
import { errorChain } from "./render-report.ts";

export class InertTemplateError extends Schema.TaggedError<
  InertTemplateError,
  { readonly brand: unique symbol }
>()("InertTemplateError", {
  message: Schema.String,
  templateName: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export const isInertTemplateError = (
  error: unknown,
): error is InertTemplateError =>
  Predicate.isTagged(error, "InertTemplateError");

export const removedTemplateField = (
  error: unknown,
): RemovedTemplateFieldError | undefined =>
  errorChain(error).find(
    (link): link is RemovedTemplateFieldError =>
      link instanceof RemovedTemplateFieldError,
  );

export class PartialNameError extends Schema.TaggedError<
  PartialNameError,
  { readonly brand: unique symbol }
>()("PartialNameError", {
  partialName: Schema.String,
  refusal: Schema.Literals(["empty", "characters", "reserved", "duplicate"]),
}) {
  override get message(): string {
    return `Refused the Shared Partial name '${this.partialName}': ${this.refusal}`;
  }
}

export class MissingPartialError extends MissingTemplateError {
  readonly documentPath: string;

  constructor(documentPath: string, templateName: string, cause: unknown) {
    super(templateName, { cause });
    this.documentPath = documentPath;
  }
}

export interface EngineFaultSpan {
  readonly source: string;
  readonly template?: string;
  readonly from: number;
  readonly to: number;
}

const ENGINE_POSITION = regex(
  "(?:at line (?<etaLine>\\d+) col (?<etaColumn>\\d+)|line:(?<liquidLine>\\d+), col:(?<liquidColumn>\\d+))",
);

export function engineFaultSpan(
  error: unknown,
  source?: string,
): EngineFaultSpan | undefined {
  const site = renderFailureSpan(error);
  if (site?.kind === "span") {
    const template = renderFailureCause(error)?.at?.template;
    return {
      source: site.source,
      ...(template === undefined ? {} : { template }),
      from: site.from,
      to: site.to,
    };
  }
  if (source === undefined || !(error instanceof Error)) return undefined;
  return reportedFaultSpan(error.message, source);
}

export function reportedFaultSpan(
  message: string,
  source: string,
): EngineFaultSpan | undefined {
  const groups = ENGINE_POSITION.exec(message)?.groups;
  if (!groups) return undefined;
  const line = Number(groups.etaLine ?? groups.liquidLine);
  const column = Number(groups.etaColumn ?? groups.liquidColumn);
  const lines = source.split("\n");
  if (line < 1 || line > lines.length) return undefined;
  const lineStart = lines
    .slice(0, line - 1)
    .reduce((offset, text) => offset + text.length + 1, 0);
  const from = lineStart + Math.min(column - 1, lines[line - 1]!.length);
  return { source, from, to: Math.min(from + 1, source.length) };
}

export class TemplateOperationError extends Schema.TaggedError<
  TemplateOperationError,
  { readonly brand: unique symbol }
>()("TemplateOperationError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export class TemplateRenderError extends Schema.TaggedError<
  TemplateRenderError,
  { readonly brand: unique symbol }
>()("TemplateRenderError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export function plainTemplateError(error: unknown): unknown {
  return Schema.is(TemplateOperationError)(error) ||
    Schema.is(TemplateRenderError)(error)
    ? error.cause
    : error;
}
