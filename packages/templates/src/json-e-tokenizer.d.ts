/** The expression tokenizer of JSON-e, which its main module does not export. */
export interface JsonEToken {
  readonly kind: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

export interface JsonETokenizerOptions {
  readonly ignore?: string;
  readonly patterns?: Readonly<Record<string, string>>;
  readonly tokens?: readonly string[];
}

export default class Tokenizer {
  constructor(options: JsonETokenizerOptions);
  next(source: string, offset?: number): JsonEToken | null;
}
