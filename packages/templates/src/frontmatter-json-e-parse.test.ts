import { afterEach, describe, expect, it, vi } from "vitest";

import { renderJsonEFrontmatterValue } from "./frontmatter.ts";
import { templateParseFailure } from "./template-parse.ts";

import { Parser } from "#json-e/parser";
import jsonE from "#json-e/render";

const OPERATION_TIMESTAMP = Temporal.Instant.from("2026-08-28T01:02:03Z");

function thrown(value: unknown): unknown {
  try {
    renderJsonEFrontmatterValue(value, {
      key: "probe",
      zt: { title: "Methods" },
      operationTimestamp: OPERATION_TIMESTAMP,
    });
  } catch (error) {
    return error;
  }
  throw new Error("The value rendered without an error.");
}

const SORT_FAILURE =
  "Found: ) token, expected one of: !=, &&, (, *, **, +, -, ., /, <, <=, ==, >, >=, [, in, ||";

describe("the parse of JSON-e expressions after a syntax error", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("records the message of a syntax error in $sort by(x)", () => {
    expect(
      templateParseFailure(thrown({ $sort: [2, 1], "by(x)": "x )" }))?.message,
    ).toBe(SORT_FAILURE);
  });

  it("records the expression that json-e failed on, not a broken branch it did not reach", () => {
    // JSON keeps a `then` key out of a literal object.
    const error = thrown(
      JSON.parse(
        '{"a":{"$if":"false","then":{"$eval":"zt.x."}},"b":{"$sort":[2,1],"by(x)":"x )"}}',
      ),
    );
    expect(templateParseFailure(error)?.message).toBe(SORT_FAILURE);
  });

  it("records nothing when no parse gives json-e's own message", () => {
    const error = thrown({ a: { $eval: "zt.title(1)" } });
    expect(templateParseFailure(error)).toBeUndefined();
  });

  it("parses nothing again after an error that is not a syntax error", () => {
    const value: unknown = JSON.parse(
      '{"a":{"$eval":"nothere"},"b":{"$if":"false","then":"${zt.x"}}',
    );
    const parse = vi.spyOn(Parser.prototype, "parse");
    expect(() => {
      jsonE({ value }, {});
    }).toThrow();
    const byJsonE = parse.mock.calls.length;
    parse.mockClear();
    thrown(value);
    expect(parse.mock.calls.length).toBe(byJsonE);
  });
});
