import type { SearchCli } from "#__fixtures__/item-query/search-cli.ts";
import { describe, expect, layer } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliData } from "obsidian";
import { afterAll } from "vitest";

import { searchCli } from "#__fixtures__/item-query/search-cli.ts";
import {
  FIXTURE_LIBRARY,
  openSearchDatabase,
} from "#__fixtures__/item-query/search-scenario.ts";

/** The records of a text by the grammar of RFC 4180, with the separator and the line end of the format: it fails on a quote or a line break in a field that is not in quotes, and on text after the closing quote of a field. */
function readRecords(
  text: string,
  separator: string,
  newline: string,
): string[][] {
  const records: string[][] = [];
  let at = 0;
  const fail = (what: string): never => {
    throw new Error(
      `${what} at ${at}: ${JSON.stringify(text.slice(at, at + 40))}`,
    );
  };
  while (at < text.length) {
    const record: string[] = [];
    for (;;) {
      let field = "";
      if (text[at] === '"') {
        at++;
        for (;;) {
          if (at >= text.length)
            fail("a field in quotes with no closing quote");
          if (text[at] === '"') {
            if (text[at + 1] !== '"') break;
            field += '"';
            at += 2;
          } else field += text[at++];
        }
        at++;
      } else
        while (
          at < text.length &&
          text[at] !== separator &&
          !text.startsWith(newline, at)
        ) {
          if (/["\r\n]/.test(text[at]!))
            fail("a quote or a line break in a field that is not in quotes");
          field += text[at++];
        }
      record.push(field);
      if (text[at] === separator) at++;
      else if (text.startsWith(newline, at)) {
        at += newline.length;
        break;
      } else if (at >= text.length) break;
      else fail("text after the closing quote of a field");
    }
    records.push(record);
  }
  return records;
}

const FORMATS = {
  csv: { separator: ",", newline: "\r\n", start: String.fromCodePoint(0xfeff) },
  tsv: { separator: "\t", newline: "\n", start: "" },
} as const;

interface Match {
  readonly kind: string;
  readonly field: string;
  readonly pageLabel?: string;
  readonly snippet: string;
}

interface Answer {
  readonly returnedCount: number;
  readonly rows: readonly {
    readonly indexedKey: string;
    readonly values: {
      readonly title: string;
      readonly matches: readonly Match[];
      readonly matchCount: number;
    };
  }[];
}

const matchLine = ({ kind, field, pageLabel, snippet }: Match) =>
  `[${[kind, field, ...(pageLabel === undefined ? [] : [`p. ${pageLabel}`])].join(", ")}] ${snippet}`;

class Scenario extends Context.Service<Scenario, { readonly run: SearchCli }>()(
  "zotlit/query-views/SearchExportScenario",
) {}

const scenario = Layer.effect(Scenario)(
  Effect.gen(function* () {
    const database = yield* Effect.acquireDisposable(
      Effect.sync(openSearchDatabase),
    );
    return { run: yield* searchCli(database.db) };
  }),
);

const run = (params: CliData) =>
  Effect.flatMap(Effect.service(Scenario), ({ run }) => run(params));

const directory = mkdtempSync(join(tmpdir(), "zotlit-search-export-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const SEARCH = {
  search: "exact OR sampling",
  fields: "title,matches,matchCount",
  limit: "all",
};

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the matches of a search in a CSV or TSV export of zotlit:query${skip}`,
  () => {
    layer(scenario, { timeout: 60_000 })((it) => {
      it.effect.each(["csv", "tsv"] as const)(
        "writes one record for each row in %s, with each match of the row on its own line in one cell, as a reader of RFC 4180 reads it",
        (format) =>
          Effect.gen(function* () {
            const { separator, newline, start } = FORMATS[format];
            const answered = yield* run(SEARCH);
            const inline = JSON.parse(answered) as Answer;
            const path = join(directory, `matches.${format}`);
            yield* run({ ...SEARCH, format, output: path });
            const text = readFileSync(path, "utf8");

            expect(text.startsWith(start)).toBe(true);
            const records = readRecords(
              text.slice(start.length),
              separator,
              newline,
            );
            expect(records).toEqual([
              ["indexedKey", "title", "matches", "matchCount"],
              ...inline.rows.map(({ indexedKey, values }) => [
                indexedKey,
                values.title,
                values.matches.map(matchLine).join("\n"),
                String(values.matchCount),
              ]),
            ]);
            expect({
              rows: records.length - 1,
              cellWithLines: records.some(([, , matches]) =>
                matches!.includes("\n"),
              ),
            }).toEqual({ rows: inline.returnedCount, cellWithLines: true });
          }),
      );
    });
  },
);
