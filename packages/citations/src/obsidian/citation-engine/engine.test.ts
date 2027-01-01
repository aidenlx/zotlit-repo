import type { Inlines } from "#worker/citation-engine/ast.ts";
import { describe, expect, it, layer } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";

import type { CslItemData } from "@zotlit/db";

import type { CitationEngineApi, CitationStyle } from "./engine.ts";

import {
  makeInProcessCitationEngine,
  packedCiteproc,
  spawnInProcess,
  spawnWithHandlers,
} from "#__fixtures__/citation-engine.ts";
import { prepareItems } from "#core/pandoc/prepare-items.ts";
import { layerCitationEngineHandlers } from "#worker/citation-engine/handlers.ts";
import { CitationEngineRpc } from "#worker/citation-engine/rpc.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";

const ANN = { family: "Zeta", given: "Ann" };
const BOB = { family: "Adams", given: "Bob" };
const ZETA: CslItemData = {
  id: "zeta20",
  type: "book",
  title: "A study of nothing",
  author: [ANN],
  issued: { "date-parts": [[2020]] },
};
const ADAMS: CslItemData = {
  id: "adams18",
  type: "book",
  title: "Beta and beyond",
  author: [BOB],
  issued: { "date-parts": [[2018]] },
};
const ITEMS = [ZETA, ADAMS];
const DEFAULT: CitationStyle = { kind: "default" };

const style = ({
  title,
  citation,
  bibliography = "",
  attributes = 'class="in-text"',
}: {
  title: string;
  citation: string;
  bibliography?: string;
  attributes?: string;
}): CitationStyle => ({
  kind: "xml",
  xml: `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" ${attributes} version="1.0">
  <info>
    <title>${title}</title>
    <id>http://example.com/${title}</id>
    <updated>2020-01-01T00:00:00+00:00</updated>
  </info>
  <citation>${citation}</citation>
  ${bibliography}
</style>`,
});

const NUMERIC = style({
  title: "numeric",
  citation:
    '<layout><text variable="citation-number" prefix="[" suffix="]"/></layout>',
  bibliography: `<bibliography second-field-align="flush"><layout>
    <text variable="citation-number" prefix="[" suffix="]"/>
    <names variable="author"><name/></names>
    <text variable="title" prefix=". " suffix="."/>
  </layout></bibliography>`,
});
const NOTE = style({
  title: "note",
  attributes: 'class="note"',
  citation: `<layout delimiter="; "><names variable="author"><name/></names>
    <text variable="title" prefix=", " suffix="."/></layout>`,
});
const POSITION = style({
  title: "position",
  citation: `<layout><choose>
    <if position="subsequent"><text value="ibid."/></if>
    <else><names variable="author"><name form="short"/></names></else>
  </choose></layout>`,
});

const YEAR =
  '<layout><date variable="issued"><date-part name="year"/></date></layout>';
const DATES = style({
  title: "dates",
  citation: YEAR,
  bibliography: `<bibliography>${YEAR}</bibliography>`,
});

function plainText(inlines: Inlines): string {
  return inlines
    .map((inline) => {
      switch (inline.t) {
        case "Str":
          return inline.c;
        case "Space":
        case "SoftBreak":
          return " ";
        case "Emph":
        case "Strong":
        case "SmallCaps":
        case "Superscript":
        case "Subscript":
          return plainText(inline.c);
        case "Cite":
        case "Span":
        case "Link":
        case "Quoted":
          return plainText(inline.c[1]);
        case "Note":
          return inline.c
            .map((block) =>
              block.t === "Para" || block.t === "Plain"
                ? plainText(block.c)
                : "",
            )
            .join("");
        default:
          return "";
      }
    })
    .join("");
}

class Engine extends Context.Service<Engine, CitationEngineApi<never>>()(
  "zotlit/citation-engine/Engine",
) {}

layer(Layer.effect(Engine, makeInProcessCitationEngine()))(
  "makeCitationEngine",
  (it) => {
    it.effect.each([
      { issued: { "date-parts": [[0]] }, expected: "1 BC" },
      { issued: { "date-parts": [[-1], [0]] }, expected: "2 BC–1 BC" },
      { issued: { "date-parts": [[-429]] }, expected: "429 BC" },
      { issued: { literal: "1637 and 1662" }, expected: "1637 and 1662" },
      { issued: { literal: "2026/2021" }, expected: "2026/2021" },
    ])(
      "prints $expected in both the citation and the reference list",
      Effect.fnUntraced(function* ({ issued, expected }) {
        const engine = yield* Engine;
        const request = {
          items: prepareItems([{ ...ZETA, issued }], undefined),
          style: DATES,
        };
        const { citations, entries } = yield* engine.citations({
          ...request,
          citations: [scanNote("[@zeta20]").citations[0]!.pandoc],
          includeBibliography: true,
        });
        const list = yield* engine.bibliography(request);
        expect(plainText(citations[0]!.content)).toBe(expected);
        expect(plainText(entries[0]!.content)).toBe(expected);
        expect(plainText(list[0]!.content)).toBe(expected);
      }),
    );

    it.effect(
      "gives the entries of a reference list in the order of the style",
      Effect.fnUntraced(function* () {
        const engine = yield* Engine;
        const entries = yield* engine.bibliography({
          items: ITEMS,
          style: DEFAULT,
        });
        expect(entries.map(({ id }) => id)).toEqual(["adams18", "zeta20"]);
        expect(plainText(entries[1]!.content)).toBe(
          "Zeta, Ann. 2020. A Study of Nothing.",
        );
      }),
    );

    it.effect(
      "keeps an id that is a Zotero URI",
      Effect.fnUntraced(function* () {
        const engine = yield* Engine;
        const id = "http://zotero.org/users/12345/items/ZETA1234";
        const entries = yield* engine.bibliography({
          items: [{ ...ZETA, id }],
          style: NUMERIC,
        });
        expect(entries.map((entry) => entry.id)).toEqual([id]);
      }),
    );

    it.effect(
      "splits off the entry marker without the space after it",
      Effect.fnUntraced(function* () {
        const engine = yield* Engine;
        const [entry] = yield* engine.bibliography({
          items: [ZETA],
          style: NUMERIC,
        });
        expect(entry!.marker).toEqual([{ t: "Str", c: "[1]" }]);
        expect(plainText(entry!.content)).toBe("Ann Zeta. A study of nothing.");
      }),
    );

    it.effect(
      "gives each citation with the works that it cites",
      Effect.fnUntraced(function* () {
        const engine = yield* Engine;
        const { citations: rendered } = yield* engine.citations({
          citations: ["[see @zeta20, p. 3; -@adams18]", "@adams18"].map(
            (source) => scanNote(source).citations[0]?.pandoc ?? [],
          ),
          items: ITEMS,
          style: DEFAULT,
        });
        expect(rendered.map(({ content }) => plainText(content))).toEqual([
          "(see Zeta 2020, 3; 2018)",
          "Adams (2018)",
        ]);
        expect(rendered.map(({ citations }) => citations)).toEqual([
          [
            { id: "zeta20", mode: "normal" },
            { id: "adams18", mode: "suppress-author" },
          ],
          [{ id: "adams18", mode: "author-in-text" }],
        ]);
      }),
    );

    it.effect(
      "numbers and positions citations over the whole request",
      Effect.fnUntraced(function* () {
        const engine = yield* Engine;
        const texts = (selected: CitationStyle) =>
          engine
            .citations({
              citations: ["[@zeta20]", "[@adams18]", "[@zeta20]"].map(
                (source) => scanNote(source).citations[0]?.pandoc ?? [],
              ),
              items: ITEMS,
              style: selected,
            })
            .pipe(
              Effect.map(({ citations }) =>
                citations.map(({ content }) => plainText(content)),
              ),
            );
        const numbered = yield* texts(NUMERIC);
        expect(numbered).toEqual(["[1]", "[2]", "[1]"]);
        const positioned = yield* texts(POSITION);
        expect(positioned).toEqual(["Zeta", "Adams", "ibid."]);
      }),
    );

    it.effect(
      "gives the note of a note style in the content of its citation",
      Effect.fnUntraced(function* () {
        const engine = yield* Engine;
        const { citations: rendered } = yield* engine.citations({
          citations: ["[@zeta20]", "@adams18"].map(
            (source) => scanNote(source).citations[0]?.pandoc ?? [],
          ),
          items: ITEMS,
          style: NOTE,
        });
        const kinds = rendered.map(({ content: [cite] }) =>
          cite!.t === "Cite" ? cite.c[1].map(({ t }) => t) : [],
        );
        expect(kinds).toEqual([["Note"], ["Str", "Space", "Str", "Note"]]);
        expect(plainText(rendered[0]!.content)).toBe(
          "Ann Zeta, A study of nothing.",
        );
      }),
    );

    it.effect(
      "formats in the locale of the request",
      Effect.fnUntraced(function* () {
        const engine = yield* Engine;
        const {
          citations: [rendered],
        } = yield* engine.citations({
          citations: ["[@zeta20]"].map(
            (source) => scanNote(source).citations[0]?.pandoc ?? [],
          ),
          items: [{ ...ZETA, author: [ANN, BOB] }],
          style: DEFAULT,
          locale: "de-DE",
        });
        expect(plainText(rendered!.content)).toBe("(Zeta und Adams 2020)");
      }),
    );

    it.effect(
      "refuses an answer that does not cover each citation",
      Effect.fnUntraced(function* () {
        const engine = yield* makeInProcessCitationEngine({
          spawn: () =>
            spawnWithHandlers(
              layerCitationEngineHandlers(async () => ({
                bibliography: () => ({ kind: "answer", json: '{"blocks":[]}' }),
                citations: () => ({ kind: "answer", json: '{"blocks":[]}' }),
              })),
            ),
        });
        const error = yield* engine
          .citations({
            citations: ["[@zeta20]", "@adams18"].map(
              (source) => scanNote(source).citations[0]?.pandoc ?? [],
            ),
            items: ITEMS,
            style: DEFAULT,
          })
          .pipe(Effect.flip);
        expect(error).toMatchObject({
          kind: "refused",
          message: "Pandoc formatted 0 of 2 citations",
        });
      }),
    );
  },
);

describe("the worker of the citation engine", () => {
  const logStartAndStop = (log: string[], worker: Worker) => {
    log.push("start");
    const terminate = worker.terminate.bind(worker);
    return Object.assign(worker, {
      terminate: () => {
        log.push("stop");
        terminate();
      },
    });
  };
  const counted = Effect.gen(function* () {
    const log: string[] = [];
    const engine = yield* makeInProcessCitationEngine({
      idleTimeToLive: "1 minute",
      packedModule: Effect.tap(packedCiteproc, () =>
        Effect.sync(() => log.push("read")),
      ),
      spawn: () => logStartAndStop(log, spawnInProcess()),
    });
    const list = (selected: CitationStyle = DEFAULT) =>
      engine.bibliography({ items: ITEMS, style: selected });
    return { log, engine, list };
  });

  it.effect(
    "starts at the first call, serves the calls that come together, and stops when it is idle",
    Effect.fnUntraced(function* () {
      const { log, list } = yield* counted;
      expect(log).toEqual([]);
      const lists = yield* Effect.all([list(), list()], {
        concurrency: "unbounded",
      });
      expect(lists[0]).toEqual(lists[1]);
      yield* TestClock.adjust("59 seconds");
      yield* list();
      expect(log).toEqual(["read", "start"]);

      yield* TestClock.adjust("1 minute");
      expect(log).toEqual(["read", "start", "stop"]);
      yield* list();
      expect(log).toEqual(["read", "start", "stop", "read", "start"]);
    }),
  );

  it.effect(
    "stays after a style that Pandoc refuses",
    Effect.fnUntraced(function* () {
      const { log, list } = yield* counted;
      const error = yield* Effect.flip(
        list({ kind: "xml", xml: "<not-a-style/>" }),
      );
      expect(error.kind).toBe("refused");
      const entries = yield* list();
      expect(entries).toHaveLength(2);
      expect(log).toEqual(["read", "start"]);
    }),
  );

  it.effect(
    "ends after a crash, and the next call gets a new one",
    Effect.fnUntraced(function* () {
      const log: string[] = [];
      const engine = yield* makeInProcessCitationEngine({
        packedModule: Effect.suspend(() => {
          log.push("read");
          return log.length === 1
            ? Effect.succeed(new Uint8Array([0]))
            : packedCiteproc;
        }),
      });
      const list = engine.bibliography({ items: ITEMS, style: DEFAULT });
      const [first, second] = yield* Effect.all([Effect.flip(list), list], {
        concurrency: "unbounded",
      });
      expect(first.kind).toBe("crashed");
      expect(second).toHaveLength(2);
      expect(log).toEqual(["read", "read"]);
    }),
  );

  it.effect.each(['{"blocks":', '{"blocks":[{"t":"Div"}]}'])(
    "ends after the invalid answer %s, and the next call gets a new one",
    Effect.fnUntraced(function* (answer) {
      const invalid = () => ({ kind: "answer", json: answer }) as const;
      const handlers = layerCitationEngineHandlers(async () => ({
        bibliography: invalid,
        citations: invalid,
      }));
      let started = 0;
      const engine = yield* makeInProcessCitationEngine({
        spawn: () =>
          ++started === 1 ? spawnWithHandlers(handlers) : spawnInProcess(),
      });
      const list = engine.bibliography({ items: ITEMS, style: DEFAULT });
      const [first, second] = yield* Effect.all([Effect.flip(list), list], {
        concurrency: "unbounded",
      });
      expect(first).toMatchObject({
        _tag: "CitationEngineError",
        kind: "crashed",
      });
      expect(second).toHaveLength(2);
      expect(started).toBe(2);
    }),
  );

  it.effect(
    "ends at a call that passes the time limit, and the next call gets a new one",
    Effect.fnUntraced(function* () {
      const asked = yield* Deferred.make<void>();
      const never = () =>
        Effect.andThen(Deferred.succeed(asked, undefined), Effect.never);
      const silent = CitationEngineRpc.toLayer({
        RenderBibliography: never,
        RenderCitations: never,
      });
      const log: string[] = [];
      const engine = yield* makeInProcessCitationEngine({
        spawn: () =>
          logStartAndStop(
            log,
            log.length === 0 ? spawnWithHandlers(silent) : spawnInProcess(),
          ),
      });
      const list = engine.bibliography({ items: ITEMS, style: DEFAULT });
      const calls = yield* Effect.all([Effect.flip(list), list], {
        concurrency: "unbounded",
      }).pipe(Effect.forkChild);
      yield* Deferred.await(asked);
      yield* TestClock.adjust("10 seconds");
      const [stopped, queued] = yield* Fiber.join(calls);
      expect(stopped).toMatchObject({
        _tag: "CitationEngineError",
        kind: "crashed",
      });
      expect(queued).toHaveLength(2);
      expect(log).toEqual(["start", "stop", "start"]);
    }),
  );
});
