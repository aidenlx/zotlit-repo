import { Window } from "happy-dom";

import type { GoldCase } from "./cases.ts";
import { categoryOf, sources, weightOf } from "./cases.ts";
import { renderSlim } from "./slim.ts";
import { readUpstream } from "./upstream.ts";
import { openZotero } from "./zotero.ts";

import { openCitationEngine } from "#__fixtures__/citation-engine.ts";
import { rewriteEventVariables } from "#core/pandoc/csl-style.ts";

function normalize(text: string) {
  return text
    .normalize("NFC")
    .replaceAll(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replaceAll(/\s+/g, " ")
    .trim()
    .replaceAll("'", "’");
}

async function measure(
  render: () => string[] | Promise<string[]>,
  accepted: string[],
) {
  try {
    const output = (await render()).map(normalize).join("\n");
    return { output, passed: accepted.includes(output) };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      passed: false,
    };
  }
}

export async function runGold(cases: GoldCase[]) {
  const upstream = await readUpstream();
  await using stack = new AsyncDisposableStack();
  const window = stack.adopt(new Window(), (win) => win.happyDOM.close());
  const parser = new window.DOMParser();
  const serializer = new window.XMLSerializer();
  for (const [name, xml] of upstream.styles) {
    const doc = parser.parseFromString(xml, "application/xml");
    if (rewriteEventVariables(doc)) {
      const style = serializer.serializeToString(doc.documentElement);
      upstream.styles.set(name, style.replaceAll("&nbsp;", "&#160;"));
    }
  }
  const zotero = openZotero(upstream);
  await using slim = await openCitationEngine();
  const results = [];
  for (const example of cases) {
    const xml = upstream.styles.get(example.style);
    if (!xml) throw new Error(`Unknown style ${example.style}`);
    const accepted = example.accept.map((form) =>
      example.target.kind === "document"
        ? form.split("\n").map(normalize).join("\n")
        : normalize(form),
    );
    results.push({
      example,
      source: sources[example.authority.source]!,
      category: categoryOf(example),
      weight: weightOf(example),
      slim: await measure(() => renderSlim(slim, example, xml), accepted),
      zotero: await measure(() => zotero(example, xml), accepted),
    });
  }
  return results;
}

export type Results = Awaited<ReturnType<typeof runGold>>;

export function scores(results: Results) {
  const classes = Map.groupBy(results, ({ example }) => example.class);
  const rows = Array.from(classes, ([name, group]) => ({
    class: name,
    cases: group.length,
    slim: group.filter(({ slim }) => slim.passed).length,
    zotero: group.filter(({ zotero }) => zotero.passed).length,
    weight: group[0]!.weight,
  }));
  const total = (key: "cases" | "slim" | "zotero" | "weight") =>
    rows.reduce((sum, row) => sum + row[key], 0);
  const weighted = (engine: "slim" | "zotero") =>
    rows.reduce((sum, row) => sum + (row.weight * row[engine]) / row.cases, 0) /
    total("weight");
  return {
    rows,
    cases: total("cases"),
    slim: { passed: total("slim"), weighted: weighted("slim") },
    zotero: { passed: total("zotero"), weighted: weighted("zotero") },
  };
}
