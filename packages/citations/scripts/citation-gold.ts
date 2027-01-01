#!/usr/bin/env node
import type { Part } from "#__fixtures__/gold/cases.ts";
import type { Results, scores } from "#__fixtures__/gold/run.ts";
import { writeFile } from "node:fs/promises";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { readUpstream, writeLock } from "#__fixtures__/gold/upstream.ts";

const options = await yargs(hideBin(process.argv))
  .scriptName("citation-gold")
  .usage(
    "$0 [options]\n\nScore slim citeproc and Zotero against the citation gold set.",
  )
  .command("lock", "Download the pinned files and rewrite upstream.lock.json")
  .command("prefetch", "Cache the pinned files and verify their SHA-256 hashes")
  .option("part", {
    choices: ["dev", "held-out", "all"] as const,
    default: "dev" as const,
    describe: "Choose which cases to score",
  })
  .option("class", {
    type: "string",
    array: true,
    requiresArg: true,
    describe: "Select a case class (repeatable)",
  })
  .option("id", {
    type: "string",
    array: true,
    requiresArg: true,
    describe: "Select a case ID (repeatable)",
  })
  .option("failures", {
    type: "boolean",
    describe: "Print failed dev cases with both answers and their authority",
  })
  .option("json", {
    type: "string",
    requiresArg: true,
    describe:
      "Write results to a file, with only class counts and scores for held-out cases",
  })
  .option("reveal", {
    type: "boolean",
    describe:
      "Include held-out text in --failures and --json for the final check",
  })
  .strict()
  .version(false)
  .parse();

if (options._[0] === "lock") {
  await writeLock();
} else if (options._[0] === "prefetch") {
  await readUpstream();
} else {
  await report();
}

async function report() {
  const { readCases } = await import("#__fixtures__/gold/cases.ts");
  Object.assign(globalThis, { __PLUGIN_ID__: "zotlit" });
  const { runGold, scores } = await import("#__fixtures__/gold/run.ts");
  const parts: Part[] =
    options.part === "all" ? ["dev", "held-out"] : [options.part];
  const sets = parts.map((part) => ({
    part,
    cases: readCases(part).filter(
      (example) =>
        (!options.class || options.class.includes(example.class)) &&
        (!options.id || options.id.includes(example.id)),
    ),
  }));
  const results = await runGold(sets.flatMap(({ cases }) => cases));
  const summaries = [];
  for (const { part, cases } of sets) {
    const selected = results.splice(0, cases.length);
    const visible = part === "dev" || options.reveal;
    for (const [category, group] of Map.groupBy(
      selected,
      (result) => result.category,
    )) {
      const summary = scores(group);
      printTable(
        `${part} · ${category === "entry" ? "Entries" : "Citations and documents"}`,
        summary,
      );
      summaries.push({
        part,
        category,
        ...summary,
        ...(visible && { results: group }),
      });
    }
    if (visible && options.failures) {
      for (const result of selected) {
        if (!result.slim.passed || !result.zotero.passed) printFailure(result);
      }
    }
  }
  if (options.json)
    await writeFile(options.json, `${JSON.stringify(summaries, null, 2)}\n`);
}

function printLine(line: string) {
  process.stdout.write(`${line}\n`);
}

function printTable(title: string, summary: ReturnType<typeof scores>) {
  const { rows, cases, slim, zotero } = summary;
  const width = Math.max(5, ...rows.map((row) => row.class.length));
  printLine(`\n${title}`);
  printLine(`${"Class".padEnd(width)}   Cases    Slim  Zotero  Weight`);
  for (const row of rows) {
    const counts = [row.cases, row.slim, row.zotero, row.weight].map((n) =>
      String(n).padStart(8),
    );
    printLine([row.class.padEnd(width), ...counts].join(""));
  }
  const total = (engine: typeof slim) =>
    `${engine.passed}/${cases} (${(engine.weighted * 100).toFixed(2)}% weighted)`;
  printLine(`Slim ${total(slim)}    Zotero ${total(zotero)}`);
}

function printFailure({ example, source, slim, zotero }: Results[number]) {
  const answer = (result: typeof slim) =>
    result.output ?? `Error: ${result.error}`;
  const { id, style, citations, accept, authority } = example;
  printLine(
    [
      `\n${id} · ${example.class} · ${style}`,
      ...citations.map(({ note }) => `Note: ${note}`),
      `Slim: ${answer(slim)}`,
      `Zotero: ${answer(zotero)}`,
      ...accept.map((form) => `Accepted: ${form}`),
      `${source.title} (${source.edition}), ${authority.at} · ${authority.form} · ${source.url}`,
      authority.quote,
    ].join("\n"),
  );
}
