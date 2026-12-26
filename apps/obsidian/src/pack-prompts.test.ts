import { afterEach, describe, expect, it } from "vitest";

import { packMissingMessage } from "@zotlit/citations/desktop/pandoc-export/notices.ts";
import { citedByStatuses } from "@zotlit/citations/obsidian/cited-by/CitedBy.tsx";
import type { SearchIndexCoverage } from "@zotlit/item-query";
import type { LanguagePack } from "@zotlit/obsidian-i18n";
import basePack from "@zotlit/plugin-messages/en.json";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import { targetLocaleMessages } from "@zotlit/plugin-messages/target-locale-messages.ts";
import chinesePack from "@zotlit/plugin-messages/zh-CN.json";
import { PACKS } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { searchGuidance } from "@zotlit/plugin-services/obsidian/item-lookup/guidance.ts";
import {
  formatSyncTime,
  statusText,
} from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { packRowText } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import { searchCoverageNote } from "@zotlit/query-views/core/query-view/view-search.ts";
import {
  indexLine,
  indexLineText,
} from "@zotlit/query-views/core/search-view/presentation.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";

const REFUSALS: readonly PackBinaryRefusal[] = [
  { kind: "pack-absent" },
  { kind: "pack-outdated" },
  { kind: "plugin-outdated" },
  { kind: "pack-damaged" },
];

const eachRefusal =
  (show: (refusal: PackBinaryRefusal) => readonly string[]) => () =>
    REFUSALS.flatMap(show);

const withoutComponent = (
  index: "items" | "units",
  reason: "search-tokenizer" | "sqlite-engine",
): SearchIndexCoverage => ({
  index,
  state: { _tag: "Unavailable", reason },
  cut: false,
});

const queryViewText = (...indexes: SearchIndexCoverage[]): string =>
  searchCoverageNote({ indexes, terms: [], noReading: null })!.text;

const annotationSearchText = (
  reason: "search-tokenizer" | "sqlite-engine",
): string => indexLineText(indexLine([withoutComponent("units", reason)], [])!);

afterEach(() => {
  runtime.reset();
});

describe("a prompt for a pack, with Obsidian in Chinese and no Resource Pack", () => {
  it.each<[string, () => readonly string[]]>([
    [
      "item search",
      eachRefusal((cause) => {
        const guidance = searchGuidance({
          _tag: "ComponentMissing",
          component: "search-tokenizer",
          cause,
        })!;
        return [guidance.text, guidance.action!.label];
      }),
    ],
    [
      "annotation search",
      () => [
        annotationSearchText("search-tokenizer"),
        annotationSearchText("sqlite-engine"),
        m.search_view_index_open_settings(),
      ],
    ],
    [
      "a query view",
      () => [
        queryViewText(withoutComponent("items", "search-tokenizer")),
        queryViewText(withoutComponent("units", "search-tokenizer")),
        queryViewText(
          withoutComponent("items", "search-tokenizer"),
          withoutComponent("units", "search-tokenizer"),
        ),
      ],
    ],
    [
      "the citations of a note",
      eachRefusal((pack) =>
        citedByStatuses({
          coverage: "complete",
          resolution: null,
          pack,
        }).map(({ message }) => message),
      ),
    ],
    [
      "the status of the online library",
      eachRefusal((refusal) => [
        statusText({ kind: "pack", refusal }, formatSyncTime),
      ]),
    ],
    [
      "the Pandoc engine row",
      eachRefusal((status) => [
        m.settings_citation_engine_desc(),
        packRowText("pandoc", status, {
          fallback: m.settings_citation_engine_fallback(),
        }),
      ]),
    ],
    [
      "the notice of an export",
      eachRefusal((status) => {
        const { title, lines, actions } = packMissingMessage(
          { pack: "pandoc", status },
          "zotlit",
        );
        return [
          title,
          ...(lines as string[]),
          ...actions!.map(({ label }) => label),
        ];
      }),
    ],
    [
      "the banner of the references",
      () => [
        m.references_engine_hint_title(),
        m.references_engine_hint_body(),
        m.references_engine_failed_title(),
        m.references_engine_open_settings(),
      ],
    ],
  ])("reads the same in %s as with the pack", (_, show) => {
    runtime.setTargetLocale("zh-CN");
    const withoutPack = show();
    runtime.install(chinesePack as LanguagePack);
    expect(withoutPack).toEqual(show());
    for (const text of withoutPack) expect(text).toMatch(/\p{Script=Han}/u);
  });

  it("is in main.js in Chinese for each message that names a pack", () => {
    const names = [
      '"name":"pack"',
      ...Object.values(PACKS).map(({ name }) => name),
    ];
    const prompts = Object.entries(basePack.messages)
      .filter(([, message]) =>
        names.some((name) => JSON.stringify(message).includes(name)),
      )
      .map(([id]) => id);
    expect(prompts).toContain("item_search_component_missing");
    expect(
      prompts.filter((id) => !(id in targetLocaleMessages["zh-CN"]!)),
    ).toEqual([]);
  });
});
