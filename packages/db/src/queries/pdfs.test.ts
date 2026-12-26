import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";

import type { PdfInZotero } from "./pdfs.ts";
import {
  findPdfAttachments,
  getPdfAttachments,
  getPaperPdfsNewestFirst,
} from "./pdfs.ts";

import { connectClient } from "#desktop/node-client.ts";

const USER = 42;
const GROUP = 5_100_000;
const MD5 = "0123456789abcdef0123456789abcdef";
const KINDS = {
  PDFMYLIB: `storageHash = '${MD5}'`,
  NOHASHPD: "",
  REPLACED: "storageHash = 'fedcba9876543210fedcba9876543210'",
  NOPARENT: "parentItemID = null",
  LINKEDUR: "linkMode = 3",
  EPUBFILE: "contentType = 'application/epub+zip'",
};

it("finds each PDF that getPdfAttachments gives by its library at zotero.org and its key, unless Zotero has another md5 of it, and no other attachment", () => {
  using sqlite = new DatabaseSync(":memory:");
  createFixtureSchema(sqlite);
  sqlite.exec(`
    insert into settings (setting, key, value) values ('account', 'userID', ${USER});
    insert into libraries (libraryID, type, editable, filesEditable) values (1, 'user', 1, 1), (7, 'group', 1, 1);
    insert into groups (groupID, libraryID, name, description, version) values (${GROUP}, 7, 'Lab', '', 1);
  `);
  const paper = sqlite.prepare(
    "insert into items (itemID, itemTypeID, libraryID, key) values (?, 1, ?, ?)",
  );
  let itemID = 0;
  const add = (libraryID: number, key: string, change = "") => {
    const parent = ++itemID;
    paper.run(parent, libraryID, `PAPER${String(parent).padStart(3, "2")}`);
    const pdf = ++itemID;
    paper.run(pdf, libraryID, key);
    sqlite.exec(
      `insert into itemAttachments (itemID, parentItemID, linkMode, contentType) values (${pdf}, ${parent}, 0, 'application/pdf')`,
    );
    if (change)
      sqlite.exec(`update itemAttachments set ${change} where itemID = ${pdf}`);
    return { parent, pdf };
  };
  for (const [key, change] of Object.entries(KINDS)) add(1, key, change);
  const trashed = [add(1, "TRASHPDF").pdf, add(1, "TRASHPAP").parent];
  for (const id of trashed)
    sqlite.exec(`insert into deletedItems (itemID) values (${id})`);
  add(7, "PDFGROUP");
  add(7, "PDFMYLIB");
  const db = connectClient(sqlite);

  const keys = [...Object.keys(KINDS), "TRASHPDF", "TRASHPAP", "PDFGROUP"];
  const asked = (
    [
      ["user", USER],
      ["group", GROUP],
      ["user", USER + 1],
      ["group", USER],
    ] as const
  ).flatMap(([type, id]) =>
    keys.map((key): PdfInZotero => ({ library: { type, id }, key, md5: MD5 })),
  );
  const found = findPdfAttachments(db, asked);
  expect(found).toHaveLength(asked.length);
  expect(asked.filter((_pdf, at) => found[at] !== null)).toEqual([
    { library: { type: "user", id: USER }, key: "PDFMYLIB", md5: MD5 },
    { library: { type: "user", id: USER }, key: "NOHASHPD", md5: MD5 },
    { library: { type: "group", id: GROUP }, key: "PDFMYLIB", md5: MD5 },
    { library: { type: "group", id: GROUP }, key: "PDFGROUP", md5: MD5 },
  ]);
  expect(
    found.filter((row) => row !== null).toSorted((a, b) => a.itemID - b.itemID),
  ).toEqual(
    getPdfAttachments(db)
      .filter(({ key }) => key !== "REPLACED")
      .map(({ indexedKey: _indexedKey, ...row }) => row)
      .toSorted((a, b) => a.itemID - b.itemID),
  );
});

it("names the library at zotero.org of each PDF, the newest PDF first, and no PDF in the trash", () => {
  using sqlite = new DatabaseSync(":memory:");
  createFixtureSchema(sqlite);
  sqlite.exec(`
    insert into libraries (libraryID, type, editable, filesEditable) values (1, 'user', 1, 1), (7, 'group', 1, 1);
    insert into groups (groupID, libraryID, name, description, version) values (${GROUP}, 7, 'Lab', '', 1);
    insert into items (itemID, itemTypeID, libraryID, key, dateAdded) values
      (1, 1, 1, 'PAPERONE', '2020-01-01'), (2, 1, 7, 'PAPERTWO', '2020-01-01'),
      (11, 1, 1, 'NEWESTAA', '2024-01-01'), (12, 1, 7, 'OLDESTAA', '2022-01-01'),
      (13, 1, 1, 'MIDDLEAA', '2023-01-01'), (14, 1, 1, 'TRASHPDF', '2025-01-01');
    insert into itemAttachments (itemID, parentItemID, linkMode, contentType) values
      (11, 1, 0, 'application/pdf'), (12, 2, 0, 'application/pdf'),
      (13, 1, 0, 'application/pdf'), (14, 1, 0, 'application/pdf');
    insert into deletedItems (itemID) values (14);
  `);
  const db = connectClient(sqlite);
  const asked = [
    { itemID: 11, key: "NEWESTAA" },
    { itemID: 12, key: "OLDESTAA" },
    { itemID: 13, key: "MIDDLEAA" },
    { itemID: 14, key: "TRASHPDF" },
  ];
  const lab = { type: "group", id: GROUP };

  expect(getPaperPdfsNewestFirst(db, asked)).toEqual([
    { itemID: 11, key: "NEWESTAA", library: null },
    { itemID: 13, key: "MIDDLEAA", library: null },
    { itemID: 12, key: "OLDESTAA", library: lab },
  ]);

  sqlite.exec(
    `insert into settings (setting, key, value) values ('account', 'userID', ${USER})`,
  );
  expect(
    getPaperPdfsNewestFirst(db, asked).map(({ library }) => library),
  ).toEqual([{ type: "user", id: USER }, { type: "user", id: USER }, lab]);
});
