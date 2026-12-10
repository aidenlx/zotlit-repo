/** The error classes of JSON-e, which its main module does not export. */
export class JSONTemplateError extends Error {
  location: string[];
}
/** JSON-e's error for an expression that does not parse. */
export class SyntaxError extends JSONTemplateError {}
export class InterpreterError extends JSONTemplateError {}
export class TemplateError extends JSONTemplateError {}
export class BuiltinError extends JSONTemplateError {}
