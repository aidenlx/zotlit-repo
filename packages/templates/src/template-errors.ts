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
