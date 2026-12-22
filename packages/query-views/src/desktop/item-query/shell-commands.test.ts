import type { WordSearch } from "#worker/item-query/search-help.ts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { QuerySearch, SearchIndexCoverage } from "@zotlit/item-query";
import { SEARCH_KEYS } from "@zotlit/shared/search-string";

import { unsupportedFeature } from "#__fixtures__/item-query/guide-commands.ts";
import { noCorrection } from "#worker/item-query/advice.ts";
import { guideFor, GUIDE_TOPIC_NAMES } from "#worker/item-query/guide.ts";
import { serializeReply } from "#worker/item-query/render.ts";
import { SEARCH_HELP } from "#worker/item-query/search-help.ts";

const word = (text: string) => ({ text, quoted: false, excluded: false });

const STATES: SearchIndexCoverage["state"][] = [
  { _tag: "Ready", updating: false },
  { _tag: "Ready", updating: true },
  { _tag: "Building", done: 3, total: 9 },
  { _tag: "Unavailable", reason: "search-tokenizer" },
  { _tag: "Unavailable", reason: "sqlite-engine" },
  { _tag: "Unavailable", reason: "index" },
];

const searchOf = (
  terms: string[],
  flags: Pick<SearchIndexCoverage, "longPhrase" | "droppedTerms"> = {},
): QuerySearch => ({
  terms: terms.map((text) => [word(text)]),
  conditions: SEARCH_KEYS.map((key) => [
    { key, value: "nowhere", excluded: false, unknown: true },
  ]),
  filter: null,
  rest: terms.join(" "),
  hints: [
    ...(["AND", "NOT", "|", "||", "&&"] as const).map((text) => ({
      kind: "operator" as const,
      text,
    })),
    { kind: "skipped", text: "OR" },
  ],
  indexes: (["items", "units"] as const).flatMap((index) =>
    STATES.map((state) => ({
      index,
      state,
      cut: true,
      ...flags,
    })),
  ),
});

const SEARCHES = [
  searchOf(["sampling"]),
  searchOf(["electroencephalography"], { longPhrase: true }),
  searchOf(
    Array.from({ length: 17 }, (_, place) => `w${place}`),
    { droppedTerms: true },
  ),
];

const MODES = Object.keys(SEARCH_HELP) as WordSearch[];
const SURFACES = MODES.map((wordSearch) => {
  const render = guideFor({ wordSearch });
  const help = SEARCH_HELP[wordSearch];
  const warnings = SEARCHES.flatMap((search) => help.warnings(search)).map(
    ({ diagnostic }) => serializeReply(noCorrection(diagnostic)),
  );
  return { wordSearch, render, warnings, hints: help.hints };
});

it.each(SURFACES)(
  "renders every topic and warning for wordSearch=$wordSearch",
  ({ wordSearch, render, warnings, hints }) => {
    expect(new Set(warnings.map((w) => w.code))).toEqual(
      new Set(Object.keys(hints)),
    );
    for (const topic of [null, ...GUIDE_TOPIC_NAMES]) {
      expect(
        unsupportedFeature(wordSearch, render(topic)),
        topic ?? "full guide",
      ).toBeUndefined();
    }
    for (const { message, hint, report, code } of warnings) {
      expect(report).toEqual([message, hint]);
      expect(
        unsupportedFeature(wordSearch, report.join(" ")),
        code,
      ).toBeUndefined();
    }
  },
);

const TEXTS = SURFACES.flatMap(({ wordSearch, render, warnings }) => [
  { source: `guide (${wordSearch})`, text: render(null) },
  {
    source: `warnings (${wordSearch})`,
    text: warnings.flatMap((w) => w.report).join("\n"),
  },
]);

const COMMAND = /zotlit:[a-z-]+/g;
const SPACE = /^\s+/;
const WORD = /^(?:[^\s'"`]+|'[^']*'|"[^"]*")+/;
const ARGUMENT = /^[a-z][\w-]*=/;
const PLACEHOLDER = /<[A-Za-z][\w |-]*>/g;
const SENTENCE_END = /[.,;]$/;
const BARE = /^[\p{L}\p{N}_:,./=@%+-]+$/u;
const PART = /[^'"]+|'[^']*'|"[^"]*"/g;

interface Command {
  readonly source: string;
  readonly words: readonly string[];
}

function commandsIn(source: string, text: string): Command[] {
  const filled = text.replaceAll(PLACEHOLDER, "part");
  return filled
    .matchAll(COMMAND)
    .map((start) => {
      const words = [start[0]];
      let rest = filled.slice(start.index + start[0].length);
      for (;;) {
        const space = SPACE.exec(rest)?.[0];
        const next = space && WORD.exec(rest.slice(space.length))?.[0];
        if (!space || !next || !ARGUMENT.test(next)) break;
        words.push(next);
        rest = rest.slice(space.length + next.length);
      }
      const last = words.at(-1)!;
      if (words.length > 1 && SENTENCE_END.test(last))
        words[words.length - 1] = last.slice(0, -1);
      return { source, words };
    })
    .toArray();
}

const COMMANDS = Map.groupBy(
  TEXTS.flatMap(({ source, text }) => commandsIn(source, text)),
  ({ source, words }) => `${source} ${words.join(" ")}`,
)
  .values()
  .map(([command]) => command!)
  .toArray();

const partsOf = (word: string) => word.match(PART) ?? [];

const unquoted = (part: string) =>
  part.startsWith("'") || part.startsWith('"') ? part.slice(1, -1) : part;

const meant = (word: string) => partsOf(word).map(unquoted).join("");

const portable = (word: string) =>
  partsOf(word).every((part) =>
    part.startsWith("'") ? !part.includes("\\") : BARE.test(part),
  );

const SHELLS = {
  zsh: ["-f", "-c"],
  bash: ["--norc", "--noprofile", "-c"],
  fish: ["--no-config", "-c"],
} as const;

const installed = (shell: keyof typeof SHELLS) =>
  spawnSync(shell, [...SHELLS[shell], "true"]).error === undefined;

const SHELL_RUNS = (Object.keys(SHELLS) as (keyof typeof SHELLS)[]).map(
  (shell) => ({ shell, installed: installed(shell) }),
);

const written = ({ words }: Command) => words.join(" ");

describe("each command in zotlit:query-guide and in a search warning", () => {
  const empty = mkdtempSync(join(tmpdir(), "zotlit-shell-commands-"));
  afterAll(() => rmSync(empty, { recursive: true, force: true }));

  it("has only words that zsh, bash and fish read alike: plain characters, or single quotes with no backslash", () => {
    expect(COMMANDS.length).toBeGreaterThan(40);
    expect(
      COMMANDS.flatMap((command) =>
        command.words
          .filter((word) => !portable(word))
          .map((word) => `${command.source}: ${word} in ${written(command)}`),
      ),
    ).toEqual([]);
  });

  for (const { shell, installed } of SHELL_RUNS)
    it.skipIf(!installed)(
      `runs as written in ${shell}, which gives each argument as written${installed ? "" : ` (skipped: no ${shell} on this machine)`}`,
      () => {
        const failed = COMMANDS.flatMap((command) => {
          const run = spawnSync(
            shell,
            [...SHELLS[shell], `printf '%s\\n' ${written(command)}`],
            { cwd: empty, encoding: "utf8" },
          );
          const expected = command.words.map(meant).join("\n");
          return run.status === 0 && run.stdout === `${expected}\n`
            ? []
            : [
                `${command.source}: ${written(command)} gives ${run.stdout}${run.stderr}`,
              ];
        });
        expect(failed).toEqual([]);
      },
      60_000,
    );
});
