// Adapted from json-e/json-e `js/src/index.js` (json-e 4.8.4).
// Original implementation by Mozilla and its contributors, Mozilla Public License 2.0. See NOTICE.

import { SyntaxError as JsonESyntaxError } from "#json-e/error";
import { Parser } from "#json-e/parser";
import Tokenizer from "#json-e/tokenizer";

/**
 * The tokenizer that json-e 4.8.4 builds in its `index.js`, which json-e does
 * not export. Keep it equal to that one at each upgrade of json-e.
 */
const tokenizer = new Tokenizer({
  ignore: "\\s+",
  patterns: {
    number: "[0-9]+(?:\\.[0-9]+)?",
    identifier: "[a-zA-Z_][a-zA-Z_0-9]*",
    string: "'[^']*'|\"[^\"]*\"",
    true: "true(?![a-zA-Z_0-9])",
    false: "false(?![a-zA-Z_0-9])",
    in: "in(?![a-zA-Z_0-9])",
    null: "null(?![a-zA-Z_0-9])",
  },
  tokens: [
    "**",
    ..."+-*/[].(){}:,".split(""),
    ">=",
    "<=",
    "<",
    ">",
    "==",
    "!=",
    "!",
    "&&",
    "||",
    "true",
    "false",
    "in",
    "null",
    "number",
    "identifier",
    "string",
  ],
});

const RULE_TOKENS = "!=, &&, (, *, **, +, -, ., /, <, <=, ==, >, >=, [, in, ||";

/** Parses a whole expression as json-e's `parse` does, and interprets nothing. */
function parseExpression(source: string): void {
  const parser = new Parser(tokenizer, source);
  parser.parse();
  const next = parser.current_token;
  if (next !== null)
    throw new JsonESyntaxError(
      `Found: ${next.value} token, expected one of: ${RULE_TOKENS}`,
    );
}

/** Parses the `${..}` parts of a string as json-e's `interpolate` does, and interprets nothing. */
function parseInterpolations(text: string): void {
  let remaining = text;
  for (
    let offset = remaining.search(/\$?\$\{/u);
    offset !== -1;
    offset = remaining.search(/\$?\$\{/u)
  ) {
    if (remaining[offset + 1] === "$") {
      remaining = remaining.slice(offset + 3);
      continue;
    }
    const source = remaining.slice(offset + 2);
    const parser = new Parser(tokenizer, source);
    parser.parse();
    const next = parser.current_token;
    if (next === null)
      throw new JsonESyntaxError("unterminated ${..} expression");
    if (next.kind !== "}")
      throw new JsonESyntaxError(
        `Found: ${next.value} token, expected one of: ${RULE_TOKENS}`,
      );
    remaining = remaining.slice(offset + next.start + 3);
  }
}

/** One parse that json-e makes of a template text: the text, and the parse alone. */
export interface JsonEParse {
  readonly source: string;
  readonly parse: () => void;
}

const OPERATOR = /^\$[a-zA-Z][a-zA-Z0-9]*$/u;
const EACH = /^each\([a-zA-Z_][a-zA-Z0-9_]*(?:,\s*[a-zA-Z_][a-zA-Z0-9_]*)?\)$/u;
const BY = /^by\([a-zA-Z_][a-zA-Z0-9_]*\)$/u;

/**
 * The parses that json-e makes of the expressions written in a template:
 * `$eval`, `$if`, the keys of `$switch` and `$match`, the `each(x)` of
 * `$find`, the `by(x)` of `$sort`, and the `${..}` parts of strings and
 * keys. The list can miss a construct of a later json-e: a caller publishes a
 * message only when one of these parses gives the same message that json-e
 * threw, so a missed construct loses the message and never shows another one.
 */
export function jsonEParses(template: unknown): readonly JsonEParse[] {
  const found: JsonEParse[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      if (value.includes("${"))
        found.push({ source: value, parse: () => parseInterpolations(value) });
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const entries: [string, unknown][] = Object.entries(value);
    const keys = entries.map(([key]) => key);
    const parsedKey = keys.includes("$find")
      ? EACH
      : keys.includes("$sort")
        ? BY
        : undefined;
    for (const [key, item] of entries) {
      if (parsedKey?.test(key) && typeof item === "string")
        found.push({ source: item, parse: () => parseExpression(item) });
      if ((key === "$eval" || key === "$if") && typeof item === "string") {
        found.push({ source: item, parse: () => parseExpression(item) });
        continue;
      }
      if (
        (key === "$switch" || key === "$match") &&
        item !== null &&
        typeof item === "object" &&
        !Array.isArray(item)
      ) {
        const branches: [string, unknown][] = Object.entries(item);
        for (const [condition, branch] of branches) {
          if (condition !== "$default")
            found.push({
              source: condition,
              parse: () => parseExpression(condition),
            });
          visit(branch);
        }
        continue;
      }
      if (!key.startsWith("$$") && !OPERATOR.test(key) && key.includes("${"))
        found.push({ source: key, parse: () => parseInterpolations(key) });
      visit(item);
    }
  };
  visit(template);
  return found;
}

/**
 * The parses of a template that fail with the same json-e syntax error, by
 * its message, that json-e threw when it rendered the template.
 */
export function sameJsonESyntaxError(
  template: unknown,
  thrown: JsonESyntaxError,
): readonly JsonEParse[] {
  return jsonEParses(template).filter(({ parse }) => {
    try {
      parse();
      return false;
    } catch (error) {
      return (
        error instanceof JsonESyntaxError && error.message === thrown.message
      );
    }
  });
}
