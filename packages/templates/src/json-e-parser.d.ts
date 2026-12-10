import type Tokenizer from "./json-e-tokenizer.d.ts";
import type { JsonEToken } from "./json-e-tokenizer.d.ts";

/** The expression parser of JSON-e, which its main module does not export. */
export class Parser {
  constructor(tokenizer: Tokenizer, source: string, offset?: number);
  current_token: JsonEToken | null;
  parse(level?: number): unknown;
}
