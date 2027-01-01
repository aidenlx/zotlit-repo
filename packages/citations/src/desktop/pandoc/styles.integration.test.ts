import type { CslStyleRequest } from "#core/pandoc/csl-style.ts";
import type { CitationEngineError } from "#worker/citation-engine/rpc.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect } from "effect";
import { Window } from "happy-dom";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, vi } from "vitest";

import type { CslItemData } from "@zotlit/db";

import { resolveInstalledStyle as resolveStyleEffect } from "./styles.ts";

import { openCitationEngine } from "#__fixtures__/citation-engine.ts";
import { inlineText } from "#obsidian/pandoc/inline-content.tsx";
import { engineStyle } from "#obsidian/pandoc/render-cache-layer.ts";

const PARENT = "http://www.zotero.org/styles/journal";
const DEPENDENT = "http://www.zotero.org/styles/journal-german";

const PARENT_STYLE = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
  <info>
    <title>Journal</title>
    <id>${PARENT}</id>
    <updated>2020-01-01T00:00:00+00:00</updated>
  </info>
  <citation><layout><text variable="citation-number"/></layout></citation>
  <bibliography>
    <layout>
      <text variable="event"/>
      <date variable="issued" prefix=" ">
        <date-part name="month" form="long"/>
      </date>
    </layout>
  </bibliography>
</style>`;

const DEPENDENT_STYLE = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0" default-locale="de-DE">
  <info>
    <title>Journal (German)</title>
    <id>${DEPENDENT}</id>
    <link href="${PARENT}" rel="independent-parent"/>
    <updated>2020-01-01T00:00:00+00:00</updated>
  </info>
</style>`;

const ITEM: CslItemData = {
  id: "1/ZETA1234",
  type: "paper-conference",
  "event-title": "Research Forum",
  title: "A study of nothing",
  author: [
    { family: "Zeta", given: "Ann" },
    { family: "Smith", given: "Bob" },
  ],
  issued: { "date-parts": [[2020, 3]] },
};

describe("Resolved CSL Style", () => {
  const window = new Window();
  vi.stubGlobal("DOMParser", window.DOMParser);
  vi.stubGlobal("XMLSerializer", window.XMLSerializer);
  afterAll(async () => {
    vi.unstubAllGlobals();
    await window.happyDOM.close();
  });

  effectIt.effect.each([
    '<text variable="event"/>',
    `<text variable='event-title'/><text variable="event"/>`,
    "<text variable='event'/>",
    '<text variable = "event"/>',
    '<!-- <text variable="event-title"/> --><text variable="event"/>',
  ])("renders the conference name once for %s", (markup) =>
    Effect.gen(function* () {
      const xml = PARENT_STYLE.replace('<text variable="event"/>', markup);
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles(xml)),
      );

      const entry = yield* library.entryFor({ styleId: PARENT });
      expect(entry).toBe("Research Forum March");
    }),
  );

  effectIt.effect(
    "renders a dependent style with its parent's formatting and its own locale",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );

        const entry = yield* library.entryFor({ styleId: DEPENDENT });
        expect(entry).toBe("Research Forum März");
      }),
  );

  effectIt.effect(
    "renders the embedded default style in the Citation Locale a request names",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );

        const entry = yield* library.entryFor({
          styleId: null,
          locale: "de-DE",
        });
        expect(entry).toContain("und Bob Smith");
      }),
  );
});

interface StyleLibrary extends AsyncDisposable {
  entryFor(
    request: CslStyleRequest,
  ): Effect.Effect<string, CitationEngineError>;
}

async function installStyles(parent = PARENT_STYLE): Promise<StyleLibrary> {
  await using stack = new AsyncDisposableStack();
  const dataDir = stack.adopt(
    await mkdtemp(join(tmpdir(), "zotlit-csl-render-")),
    (dir) => rm(dir, { recursive: true, force: true }),
  );
  const styles = join(dataDir, "styles");
  await mkdir(join(styles, "hidden"), { recursive: true });
  await writeFile(join(styles, "hidden", "journal.csl"), parent);
  await writeFile(join(styles, "journal-german.csl"), DEPENDENT_STYLE);

  const engine = stack.use(await openCitationEngine());
  const held = stack.move();
  return {
    entryFor: (request) =>
      Effect.gen(function* () {
        const style = yield* resolveStyleEffect(dataDir, request).pipe(
          Effect.provide(NodeFileSystem.layer),
        );
        if (style.kind === "failed") return `No style: ${style.reason}`;
        const [entry] = yield* engine.bibliography({
          items: [ITEM],
          ...engineStyle(style),
        });
        return entry ? inlineText(entry.content) : "";
      }),
    [Symbol.asyncDispose]: () => held[Symbol.asyncDispose](),
  };
}
