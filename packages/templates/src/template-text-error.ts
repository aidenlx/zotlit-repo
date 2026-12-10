import {
  EtaError,
  EtaFileResolutionError,
  EtaNameResolutionError,
  EtaParseError,
  EtaRuntimeError,
} from "eta/core";
import {
  AssertionError,
  LiquidError,
  ParseError,
  RenderError,
  TokenizationError,
  UndefinedVariableError,
} from "liquidjs";

import { CitationInputError } from "./citation-input.ts";
import { MissingTemplateError, TemplateError } from "./facade.ts";
import { ManagedFrontmatterError } from "./frontmatter-json-e.ts";
import { LiteratureNoteTemplateError } from "./literature-note-template.ts";
import { PandocCitationError } from "./pandoc-citation.ts";
import { PlainTemplateDocumentError } from "./plain-template-document.ts";
import { TexCitationError } from "./tex-citation.ts";

import {
  BuiltinError as JsonEBuiltinError,
  InterpreterError as JsonEInterpreterError,
  SyntaxError as JsonESyntaxError,
  TemplateError as JsonETemplateError,
} from "#json-e/error";

/**
 * The message of an error that ZotLit or an engine makes from template text
 * alone, before any template data is in scope. It returns undefined for every
 * other error, because a runtime message can quote the data a template read.
 *
 * Each class here is raised by code that receives the template text and no
 * render data:
 *
 * - Liquid `TokenizationError` and `ParseError`: the Liquid tokenizer and
 *   parser read the source of one template (a partial loaded at render time
 *   too), never the render context. Liquid appends `, file:<name>, line, col`,
 *   and a partial name can come from data, so this returns the message the
 *   parser wrote, without that suffix.
 * - Eta `EtaParseError`: Eta's parser and `compile` read the template string,
 *   and `TemplateEngine` checks the syntax of each expression before it runs.
 * - JSON-e `SyntaxError`: the JSON-e tokenizer and parser read one expression
 *   string of the template.
 * - `LiteratureNoteTemplateError` and `PlainTemplateDocumentError`: ZotLit
 *   parses the template document; the one render-time throw has fixed text.
 */
export function templateTextMessage(error: Error): string | undefined {
  if (error instanceof LiquidError)
    return error instanceof TokenizationError || error instanceof ParseError
      ? liquidParserMessage(error)
      : undefined;
  if (
    error instanceof EtaParseError ||
    error instanceof JsonESyntaxError ||
    error instanceof LiteratureNoteTemplateError ||
    error instanceof PlainTemplateDocumentError
  )
    return error.message;
  return undefined;
}

function liquidParserMessage(error: LiquidError): string | undefined {
  const original: unknown = (error as { originalError?: unknown })
    .originalError;
  if (original instanceof LiquidError) return templateTextMessage(original);
  if (original instanceof Error) return original.message;
  // A TokenizationError keeps only its message with Liquid's suffix.
  const { token } = error;
  const [line, col] = token.getPosition();
  const suffix = `${token.file ? `, file:${token.file}` : ""}, line:${line}, col:${col}`;
  return error.message.endsWith(suffix)
    ? error.message.slice(0, -suffix.length)
    : undefined;
}

type ErrorClass = abstract new (...args: never[]) => Error;

/** Subclasses come before the classes they extend. */
const ERROR_CLASSES: readonly (readonly [ErrorClass, string])[] = [
  [TokenizationError, "Liquid TokenizationError"],
  [ParseError, "Liquid ParseError"],
  [UndefinedVariableError, "Liquid UndefinedVariableError"],
  [RenderError, "Liquid RenderError"],
  [LiquidError, "Liquid error"],
  [AssertionError, "Liquid AssertionError"],
  [EtaParseError, "Eta ParseError"],
  [EtaRuntimeError, "Eta RuntimeError"],
  [EtaFileResolutionError, "Eta FileResolutionError"],
  [EtaNameResolutionError, "Eta NameResolutionError"],
  [EtaError, "Eta error"],
  [JsonESyntaxError, "JSON-e SyntaxError"],
  [JsonEInterpreterError, "JSON-e InterpreterError"],
  [JsonETemplateError, "JSON-e TemplateError"],
  [JsonEBuiltinError, "JSON-e BuiltinError"],
  [MissingTemplateError, "MissingTemplateError"],
  [TemplateError, "TemplateError"],
  [ManagedFrontmatterError, "ManagedFrontmatterError"],
  [LiteratureNoteTemplateError, "LiteratureNoteTemplateError"],
  [PlainTemplateDocumentError, "PlainTemplateDocumentError"],
  [CitationInputError, "CitationInputError"],
  [PandocCitationError, "PandocCitationError"],
  [TexCitationError, "TexCitationError"],
  [TypeError, "TypeError"],
  [ReferenceError, "ReferenceError"],
  [RangeError, "RangeError"],
  [SyntaxError, "SyntaxError"],
  [URIError, "URIError"],
  [EvalError, "EvalError"],
];

/**
 * The name of an error's class from a fixed list. It reads the class, never
 * the `name` property, which template code can set to any text.
 */
export function errorClassName(error: Error): string {
  return ERROR_CLASSES.find(([type]) => error instanceof type)?.[1] ?? "Error";
}
