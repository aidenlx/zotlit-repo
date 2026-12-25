import { readFileSync, rmSync } from "node:fs";
import { loadavg } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import { connectClient } from "@zotlit/db/client/node";
import {
  encodeRecord,
  decodePages,
  RECORD_VERSION,
} from "@zotlit/db/pdf-record";
import {
  keepPdfText,
  matchingPages,
  openPdfTextStore,
  pageMarks,
  settleTexts,
} from "@zotlit/db/pdf-text";
import {
  unitMatch,
  unitQuery,
  unitTermText,
  unitTokens,
} from "@zotlit/db/search";
import { textLengths } from "@zotlit/db/search/limits";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { parseSearch } from "@zotlit/shared/search-string";

import { randomOf } from "./node-library.ts";
// What the pages of an answer cost after the search found them: `pageMarks` reads, decodes and marks the text of each page.
// The PDFs are made from the abstracts of the corpus (public data), 40 pages each, and go into a store through the
// writer of the product. Usage: node --import @zotlit/config/sql-register bench-marks.ts <corpus> <out>
import { args, print } from "./script.ts";

import { loadSearchTokenizer } from "#desktop/search-tokenizer.ts";

const [CORPUS, OUT] = args("<corpus> <out>");
const PDFS = 120;
const PAGES = 40;
const next = randomOf(12);
const pick = <A>(list: readonly A[]) => list[Math.floor(next() * list.length)]!;
const abstracts = readFileSync(CORPUS!, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) =>
    String((JSON.parse(line) as { abstract?: string }).abstract ?? ""),
  )
  .filter((text) => text.length > 200);
const isChinese = (text: string) =>
  (text.match(/\p{scx=Han}/gu)?.length ?? 0) > text.length / 2;
const SETS = {
  Chinese: {
    texts: abstracts.filter(isChinese),
    lines: 36,
    columns: 42,
    words: ["焦虑", "研究", "心理健康", "抑郁"],
  },
  Latin: {
    texts: abstracts.filter((text) => !isChinese(text)),
    lines: 50,
    columns: 85,
    words: ["anxiety", "study", "comp", "method anal"],
  },
};
const box = [72, 0, 540, 0] as const;
const inflate = (data: Uint8Array) => inflateRawSync(data).toString();
for (const [name, { texts, lines, columns, words }] of Object.entries(SETS)) {
  const file = `${OUT!}/marks-${name}.sqlite`;
  rmSync(file, { force: true });
  const sqlite = new DatabaseSync(file, { allowExtension: true });
  loadSearchTokenizer(sqlite, hostLibrary()!);
  sqlite.exec("pragma cache_size = -4096; pragma synchronous = off");
  const db = connectClient(sqlite);
  openPdfTextStore(db, 1);
  const page = () => {
    let text = "";
    while (text.length < lines * columns)
      text += pick(texts).replaceAll(/\s+/gu, " ");
    return {
      status: "read" as const,
      view: [0, 0, 612, 792] as const,
      rotate: 0,
      userUnit: 1,
      quality: { chars: text.length, invisible: 0, noUnicode: 0 },
      lines: Array.from({ length: lines }, (_, at) => ({
        text: text.slice(at * columns, (at + 1) * columns),
        hyphenDropped: false,
        endsParagraph: at % 9 === 8,
        box: [box[0], 720 - at * 13, box[2], 731 - at * 13] as const,
        font: 0,
        fontSize: 10,
        rotation: 0,
        baseline: 722 - at * 13,
      })),
      tags: [],
      links: [],
      dois: [],
    };
  };
  for (let pdf = 1; pdf <= PDFS; pdf++) {
    const parts = encodeRecord({
      version: RECORD_VERSION,
      contentHash: `${name}${pdf}`,
      tagged: false,
      pageLabels: null,
      detectedLabels: null,
      fonts: [{ name: "F", family: "F", bold: false, italic: false }],
      outline: [],
      pages: Array.from({ length: PAGES }, page),
    });
    keepPdfText(
      db,
      {
        sourceID: "probe",
        itemID: pdf,
        libraryID: 1,
        key: `K${pdf}`,
        md5: `${name}${pdf}`,
        size: 1,
        modifiedMs: 1,
      },
      {
        parts: parts.map((part) => deflateRawSync(part)),
        pageCount: PAGES,
        textPages: PAGES,
      },
    );
  }
  for (const _ of settleTexts(db, inflate));
  const rows = words.map((word) => {
    const terms = parseSearch(word, []).terms;
    const query = unitQuery(
      terms,
      unitTokens(db, terms.flat().map(unitTermText)),
      { lengths: textLengths(3) },
    )!;
    const ms = {
      search: [] as number[],
      marks: [] as number[],
      inflate: [] as number[],
      decode: [] as number[],
    };
    let shown: { itemID: number; pageIndex: number }[] = [];
    for (let round = 0; round < 7; round++) {
      let start = performance.now();
      const found = matchingPages(db, "probe", {
        attachmentIDs: null,
        pagesOfFile: 3,
        match: unitMatch(query),
      });
      ms.search.push(performance.now() - start);
      const files = new Set(
        [...new Set(found.map(({ itemID }) => itemID))].slice(0, 30),
      );
      shown = found.filter(({ itemID }) => files.has(itemID));
      let inflating = 0;
      const decoded = new Set<string>();
      start = performance.now();
      pageMarks(db, "probe", {
        pages: shown,
        query,
        inflate: (data) => {
          const from = performance.now();
          const text = inflate(data);
          inflating += performance.now() - from;
          decoded.add(text);
          return text;
        },
      });
      ms.marks.push(performance.now() - start);
      ms.inflate.push(inflating);
      start = performance.now();
      for (const text of decoded) decodePages(text);
      ms.decode.push(performance.now() - start);
    }
    const middle = (list: readonly number[]) =>
      list.toSorted((a, b) => a - b)[3]!.toFixed(1);
    return {
      word,
      "pages shown": shown.length,
      "find the pages": middle(ms.search),
      "mark them, all": middle(ms.marks),
      "of it inflate": middle(ms.inflate),
      "of it decode": middle(ms.decode),
      "first / worst": `${ms.marks[0]!.toFixed(0)} / ${Math.max(...ms.marks).toFixed(0)}`,
    };
  });
  print(name, "pages", PDFS * PAGES, "load", loadavg()[0]!.toFixed(1));
  console.table(rows);
}
