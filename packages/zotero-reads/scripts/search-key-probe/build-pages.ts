import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";

import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

// oxlint-disable-next-line no-restricted-imports -- the probe measures a read that its package does not export.
import { PAGE_INDEX_DDL, PDF_TEXT_DDL } from "../../../db/src/pdf-text/ddl.ts";
// Makes the page index of next from the stored records of the real PDFs of this Mac (read only, private: the result stays
// in .scratch). A page is its lines, with the hyphen of a divided word removed. Heads and feet stay in, so the text is a
// little longer than the text that the product indexes.
// Usage: node --import @zotlit/config/sql-register build-pages.ts <records dir> <out.sqlite>
import { args, print } from "./script.ts";

import { loadSearchTokenizer } from "#desktop/search-tokenizer.ts";

const [RECORDS, OUT] = args("<records> <out>");
rmSync(OUT!, { force: true });
const db = new DatabaseSync(OUT!, { allowExtension: true });
loadSearchTokenizer(db, hostLibrary()!);
db.exec(
  "pragma page_size = 4096; pragma journal_mode = off; pragma synchronous = off",
);
for (const statement of [...PDF_TEXT_DDL, ...PAGE_INDEX_DDL])
  db.exec(statement);
const file = db.prepare(
  "insert into pdfFile (sourceID, itemID, libraryID, key, size, modifiedMs, textID) values ('probe', ?, 1, ?, 0, 0, ?)",
);
const text = db.prepare(
  "insert into pdfText (textID, md5, version, pageCount, textPages, rules) values (?, ?, 1, ?, ?, 1)",
);
const unit = db.prepare(
  "insert into pageUnit (pageID, textID, pageIndex, rules, lines) values (?, ?, ?, 1, '[]')",
);
const index = db.prepare(
  "insert into pageIndex (rowid, text, seam) values (?, ?, ?)",
);
const ends = db.prepare("insert into pageEnds (rowid, text) values (?, ?)");
let textID = 0;
let pageID = 0;
const seen = new Set<string>();
for (const name of readdirSync(RECORDS!).toSorted()) {
  const record = JSON.parse(
    gunzipSync(readFileSync(join(RECORDS!, name))).toString(),
  ) as {
    contentHash: string;
    pages: {
      status: string;
      lines?: { text: string; hyphenDropped: boolean }[];
    }[];
  };
  if (seen.has(record.contentHash)) continue;
  seen.add(record.contentHash);
  textID++;
  const bodies = record.pages.map(({ lines = [] }) => {
    let body = "";
    for (const line of lines)
      body += line.hyphenDropped
        ? line.text.replace(/[-\u{ad}]$/u, "")
        : `${line.text}\n`;
    return body;
  });
  db.exec("begin");
  text.run(textID, record.contentHash, bodies.length, bodies.length);
  file.run(textID, name.slice(0, 8), textID);
  for (const [pageIndex, body] of bodies.entries()) {
    if (body.trim() === "") continue;
    pageID++;
    const seam = `${body.split(/\s+/u).slice(-12).join(" ")} ${(bodies[pageIndex + 1] ?? "").split(/\s+/u).slice(0, 12).join(" ")}`;
    unit.run(pageID, textID, pageIndex);
    index.run(pageID, body, seam);
    ends.run(pageID, body);
  }
  db.exec("commit");
}
db.exec(
  "insert into pageIndex (pageIndex) values ('optimize'); insert into pageEnds (pageEnds) values ('optimize')",
);
print(textID, "texts", pageID, "pages");
