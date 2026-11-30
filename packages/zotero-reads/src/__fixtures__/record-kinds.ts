import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

import type { ZoteroDatabase } from "@zotlit/db";
import { INDEXED_FIELD_NAMES } from "@zotlit/db";
import { connectClient } from "@zotlit/db/client/node";
import {
  applyRecords,
  createReplica,
  upsertGroupLibrary,
  writeReplicaAccount,
} from "@zotlit/db/replica";
import { DESKTOP_PREPARATION } from "@zotlit/db/replica/parity-pair";
import type { ScenarioDatabase, ScenarioLayout } from "@zotlit/db-testing/scenario";
import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { WebApiLibraryExport } from "@zotlit/db-testing/web-api";
import { exportWebApiLibraries } from "@zotlit/db-testing/web-api";

type RecordField = (typeof INDEXED_FIELD_NAMES)[number];

const CLIENT_DATES = [
  "2019-00-00 2019",
  "2019-05-00 May 2019",
  "1999-05-05 May 5, 1999",
  "1999-12-31 1999-12-31",
  "2019-05-00 2019-05",
  "0000-00-00 forthcoming",
  "0000-00-00 n.d.",
  "0000-00-00 in press",
  "2003-00-00 Spring 2003",
  "0000-00-00 Winter 87",
  "1850-00-00 c. 1850",
  "2019-00-00 2019/2020",
  "2019-00-00 2019-2020",
  "1999-00-00 1999–2001",
  "2004-12-25 12/25/2004",
  "2004-12-25 25/12/2004",
  "0987-00-00 987",
  "0000-00-00 42",
  "0987-00-00 0987",
  "0000-00-00 44 BC",
  "0000-00-00 300 BCE",
  "0000-00-00 1200 BCE",
  "0000-00-00 -0044",
  "0000-00-03 令和3年",
  "0000-00-03 令和3年5月",
  "0109-00-00 民國109年",
  "1400-00-00 1400 AH",
  "1445-00-01 1 Ramadan 1445",
  "5784-00-00 5784",
  "2563-00-00 2563 BE",
  "2020-00-05 2020年5月",
  "2020-00-00 2020年",
  "1998-00-00 Summer/Fall 1998",
  "2015-03-02 2015-03-02T10:20:30Z",
  "2015-03-02 2015-03-02 10:20:30",
  "2015-03-02 2015-03-02 10:20",
  "0000-00-18 18th century",
  "0000-00-00 1850s",
  "1850-00-00 1850?",
  "0000-00-18 [18--]",
  "2020-00-00 Ａ2020",
  "0000-00-00 ２０２０",
  "0000-00-00 x2003",
  "0000-00-00 2003_",
  "0000-00-00 20031",
  "1999-00-00 (1999)",
  "1999-00-00 ©1999",
  "3000-00-00 3000",
  "0999-00-00 0999",
  "0000-03-05 March 5",
  "2015-02-31 Feb 31 2015",
  "0000-00-00 yesterday",
  "0000-00-00 today",
  "0000-00-00 1999a",
  "0000-01-00 January",
  "2001-00-00 2001-00-00",
  "0000-00-00 0000",
  "0000-00-00 10000",
  "0000-00-00 99999"
];

const RAW_DATES = [
  "2003",
  "0000-00-00 Spring 2003",
  "0042-00-00 42",
  "2015-13-01 x",
  "2015-02-31 Feb 31 2015",
  "2015-03-02 10:20",
  "0000-00-00 ",
  "2015-00-00",
  "0000-00-00 n.d.",
  "0044-03-15 15 March 44 BC",
];

const LANGUAGES = [
  "en",
  "en-US",
  "zh",
  "zh-CN",
  "zh_CN",
  "zh-Hant-TW",
  "zh-hakka",
  "zh-cmn-Hans-CN",
  "cmn",
  "chi",
  "ja",
  "ja-JP",
  "jpn",
  "Japanese",
  "Chinese",
  "中文",
  "日本語",
  "de",
  "ko",
  "x-invalid tag",
  " ja ",
  "",
  "English",
  "fr-FR",
  "yue",
];

const NAMES: readonly (readonly [first: string, last: string, single: boolean])[] = [
  ["Daniel", "Kahneman", false],
  ["", "World Health Organization", true],
  ["太郎", "山田", false],
  ["建国", "王", false],
  ["", "王建国", true],
  ["Taro", "Yamada", false],
  ["Wei", "Li", false],
  ["Jean-Paul", "Sartre", false],
  ["Seán", "O'Brien", false],
  ["Ludwig", "van Beethoven", false],
  ["Иван", "Иванов", false],
  ["길동", "홍", false],
  ["สมชาย", "ใจดี", false],
  ["أحمد", "العربي", false],
  ["Ｊｏｈｎ", "Ｓｍｉｔｈ", false],
  ["", "Müller", false],
  ["Anna", "", false],
  ["J.", '"Doe"', false],
  ["X", "single with first", true],
];

const CITATION_KEYS = [
  "kahneman2011thinking",
  "Müller2019",
  "",
  "ÆSIR_2020",
  "İstanbul1923",
  "wang2015长江",
  "O'Brien:1999",
];

const VARIANTS = 6;
const GROUP_VARIANT = 2;
const TRASHED_VARIANT = 3;
const PARENT_VARIANT = 4;
const NO_KEY_VARIANT = 5;
const CHILD_TYPES = ["note", "attachment", "annotation"];
const KEY_ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const ODD_DATE = "2022-02-02 02:02:02";

export const KINDS_ACCOUNT = { userID: 7_654_321, username: "reader" } as const;
export const KINDS_APPLIED_AT = Temporal.Instant.from("2024-03-04T05:06:07Z");

const keyOf = (n: number) =>
  `K${Array.from(
    { length: 7 },
    (_, place) =>
      KEY_ALPHABET[Math.floor(n / KEY_ALPHABET.length ** (6 - place)) % KEY_ALPHABET.length],
  ).join("")}`;

function seedKinds(sqlite: DatabaseSync, groupLibraryID: number): void {
  const one = <T>(query: string, ...params: (string | number)[]) =>
    sqlite.prepare(query).get(...params) as T | undefined;
  const all = <T>(query: string, ...params: (string | number)[]) =>
    sqlite.prepare(query).all(...params) as T[];
  const types = all<{ itemTypeID: number; typeName: string }>(
    "select itemTypeID, typeName from itemTypesCombined order by itemTypeID",
  );
  const fieldID = (name: string) =>
    one<{ fieldID: number }>("select fieldID from fieldsCombined where fieldName = ?", name)!
      .fieldID;
  const typeID = (name: string) => types.find((type) => type.typeName === name)!.itemTypeID;
  let itemID = one<{ last: number }>("select coalesce(max(itemID), 0) as last from items")!.last + 1000;
  let valueSeq =
    one<{ last: number }>("select coalesce(max(valueID), 0) as last from itemDataValues")!.last + 1000;
  let creatorSeq =
    one<{ last: number }>("select coalesce(max(creatorID), 0) as last from creators")!.last + 1000;
  const values = new Map<string, number>();
  const insertValue = sqlite.prepare("insert into itemDataValues (valueID, value) values (?, ?)");
  const findValue = sqlite.prepare("select valueID from itemDataValues where value = ?");
  const valueID = (value: string) => {
    let id = values.get(value);
    if (id === undefined) {
      const found = findValue.get(value) as { valueID: number } | undefined;
      id = found?.valueID ?? ++valueSeq;
      if (found === undefined) insertValue.run(id, value);
      values.set(value, id);
    }
    return id;
  };
  const creators = new Map<string, number>();
  const insertCreator = sqlite.prepare(
    "insert into creators (creatorID, firstName, lastName, fieldMode) values (?, ?, ?, ?)",
  );
  const findCreator = sqlite.prepare(
    "select creatorID from creators where firstName is ? and lastName is ? and fieldMode is ?",
  );
  const creatorID = (first: string, last: string, mode: number) => {
    const name = JSON.stringify([first, last, mode]);
    let id = creators.get(name);
    if (id === undefined) {
      const found = findCreator.get(first, last, mode) as { creatorID: number } | undefined;
      id = found?.creatorID ?? ++creatorSeq;
      if (found === undefined) insertCreator.run(id, first, last, mode);
      creators.set(name, id);
    }
    return id;
  };
  const insertItem = sqlite.prepare(
    "insert into items (itemID, itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key, version, synced) values (?, ?, '2020-01-01 00:00:00', ?, '2020-01-02 00:00:00', ?, ?, 5, 1)",
  );
  const insertData = sqlite.prepare("insert into itemData (itemID, fieldID, valueID) values (?, ?, ?)");
  const insertCreatorRow = sqlite.prepare(
    "insert into itemCreators (itemID, creatorID, creatorTypeID, orderIndex) values (?, ?, ?, ?)",
  );
  let made = 0;
  const addItem = (type: number, library: number) => {
    made++;
    insertItem.run(
      ++itemID,
      type,
      `2021-0${1 + (made % 9)}-1${made % 10} 0${made % 10}:00:00`,
      library,
      keyOf(made),
    );
    return itemID;
  };
  const note = typeID("note");
  const attachment = typeID("attachment");
  const annotation = typeID("annotation");
  const dates = [...CLIENT_DATES, ...RAW_DATES];
  let n = 0;
  sqlite.exec("begin");
  for (const type of types) {
    if (CHILD_TYPES.includes(type.typeName)) continue;
    const valid = new Set(
      all<{ fieldID: number }>(
        "select fieldID from itemTypeFieldsCombined where itemTypeID = ?",
        type.itemTypeID,
      ).map((row) => row.fieldID),
    );
    const mapped = new Map<RecordField, number>();
    for (const base of INDEXED_FIELD_NAMES) {
      const baseID = fieldID(base);
      const mapping = one<{ fieldID: number }>(
        "select fieldID from baseFieldMappingsCombined where itemTypeID = ? and baseFieldID = ?",
        type.itemTypeID,
        baseID,
      );
      const id = mapping?.fieldID ?? (valid.has(baseID) ? baseID : undefined);
      if (id !== undefined) mapped.set(base, id);
    }
    const creatorTypes = all<{ creatorTypeID: number }>(
      "select creatorTypeID from itemTypeCreatorTypes where itemTypeID = ? order by primaryField desc, creatorTypeID",
      type.itemTypeID,
    ).map((row) => row.creatorTypeID);
    const extraID = valid.has(fieldID("extra")) ? fieldID("extra") : undefined;
    for (let variant = 0; variant < VARIANTS; variant++) {
      n++;
      const library = variant === GROUP_VARIANT ? groupLibraryID : 1;
      const id = addItem(type.itemTypeID, library);
      const set = (base: RecordField, value: string) => {
        const field = mapped.get(base);
        if (field !== undefined && value !== "") insertData.run(id, field, valueID(value));
      };
      set(
        "title",
        `${type.typeName} kind title v${variant} ${n % 4 === 0 ? "長江の都市 研究" : "Über Städte and suburbs"} q${n}`,
      );
      if (variant !== GROUP_VARIANT) set("publicationTitle", `Venue of ${type.typeName} ${n % 5}`);
      if (variant === 1 || variant === PARENT_VARIANT) set("shortTitle", `Short ${type.typeName} ${n}`);
      set("court", `Court of ${type.typeName}`);
      if (variant !== NO_KEY_VARIANT) set("citationKey", CITATION_KEYS[n % CITATION_KEYS.length]!);
      if (variant !== GROUP_VARIANT) set("date", dates[n % dates.length]!);
      set("language", LANGUAGES[n % LANGUAGES.length]!);
      if (extraID !== undefined && (variant === NO_KEY_VARIANT || variant === 0))
        insertData.run(id, extraID, valueID(`Citation Key: bbtkey${n}\nsome note`));
      if (variant !== GROUP_VARIANT && creatorTypes.length > 0) {
        const count = variant === NO_KEY_VARIANT ? 5 : 1 + (n % 4);
        for (let place = 0; place < count; place++) {
          const [first, last, single] = NAMES[(n * 3 + place * 7) % NAMES.length]!;
          insertCreatorRow.run(
            id,
            creatorID(first, last, single ? 1 : 0),
            creatorTypes[(n + place) % creatorTypes.length]!,
            place,
          );
        }
      }
      if (variant === TRASHED_VARIANT)
        sqlite.prepare("insert into deletedItems (itemID) values (?)").run(id);
      if (variant === PARENT_VARIANT) {
        const noteID = addItem(note, library);
        sqlite
          .prepare("insert into itemNotes (itemID, parentItemID, note, title) values (?, ?, ?, ?)")
          .run(noteID, id, "<p>childnote sentinel</p>", "childnote sentinel");
        const attachmentID = addItem(attachment, library);
        insertData.run(attachmentID, fieldID("title"), valueID(`childattachment sentinel ${n}.pdf`));
        sqlite
          .prepare(
            "insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path) values (?, ?, 0, 'application/pdf', ?)",
          )
          .run(attachmentID, id, `storage:file${n}.pdf`);
        const annotationID = addItem(annotation, library);
        sqlite
          .prepare(
            "insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, isExternal) values (?, ?, 1, 'childannotation sentinel', 'c', '#ffd400', '1', '00000|000000|00000', '{\"pageIndex\":0,\"rects\":[[1,2,3,4]]}', 0)",
          )
          .run(annotationID, attachmentID);
      }
    }
  }
  const standaloneNote = addItem(note, 1);
  sqlite
    .prepare(
      "insert into itemNotes (itemID, parentItemID, note, title) values (?, null, '<p>standalone sentinel</p>', 'standalone sentinel')",
    )
    .run(standaloneNote);
  const standaloneAttachment = addItem(attachment, 1);
  insertData.run(standaloneAttachment, fieldID("title"), valueID("standaloneattachment sentinel"));
  sqlite
    .prepare(
      "insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path) values (?, null, 0, 'application/pdf', 'storage:s.pdf')",
    )
    .run(standaloneAttachment);
  sqlite.exec("commit");
}

function seedOdd(sqlite: DatabaseSync): void {
  const one = <T>(query: string, ...params: (string | number)[]) =>
    sqlite.prepare(query).get(...params) as T | undefined;
  const fieldID = (name: string) =>
    one<{ fieldID: number }>("select fieldID from fieldsCombined where fieldName = ?", name)!
      .fieldID;
  const typeID = (name: string) =>
    one<{ itemTypeID: number }>("select itemTypeID from itemTypesCombined where typeName = ?", name)!
      .itemTypeID;
  let itemID = one<{ last: number }>("select max(itemID) as last from items")!.last + 500;
  let valueID = one<{ last: number }>("select max(valueID) as last from itemDataValues")!.last + 500;
  const item = (type: string, library: number, key: string) => {
    sqlite
      .prepare(
        "insert into items (itemID, itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key) values (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(++itemID, typeID(type), ODD_DATE, ODD_DATE, ODD_DATE, library, key);
    return itemID;
  };
  const data = (id: number, field: string, value: string | number) => {
    sqlite.prepare("insert into itemDataValues (valueID, value) values (?, ?)").run(++valueID, value);
    sqlite
      .prepare("insert into itemData (itemID, fieldID, valueID) values (?, ?, ?)")
      .run(id, fieldID(field), valueID);
  };
  sqlite.exec("pragma foreign_keys = off");
  sqlite.exec("begin");
  let id = item("case", 1, "ODDBOTH1");
  data(id, "title", "odd plain title on a case");
  data(id, "caseName", "odd caseName on a case");
  id = item("journalArticle", 1, "ODDBOTH2");
  data(id, "caseName", "odd caseName on an article");
  data(id, "title", "odd title on an article");
  id = item("book", 1, "ODDINT01");
  data(id, "title", 12_345);
  data(id, "date", 2003);
  id = item("statute", 1, "ODDACT01");
  data(id, "nameOfAct", "odd act name");
  data(id, "publicationTitle", "odd venue not valid for statute");
  data(id, "code", "odd code");
  id = item("email", 1, "ODDSUBJ1");
  data(id, "subject", "odd subject line");
  id = item("book", 1, "ODDNOVAL");
  sqlite
    .prepare("insert into itemData (itemID, fieldID, valueID) values (?, ?, 987654321)")
    .run(id, fieldID("title"));
  id = item("book", 1, "ODDCREA1");
  data(id, "title", "odd creators");
  sqlite.exec(
    "insert into creators (creatorID, firstName, lastName, fieldMode) values (990001, null, 'NullFirst', 0), (990002, 'NullMode', 'Person', null), (990003, 'Two', 'Mode', 2)",
  );
  sqlite
    .prepare(
      "insert into itemCreators (itemID, creatorID, creatorTypeID, orderIndex) values (?, 990001, 1, 5), (?, 990002, 1, 2), (?, 990003, 1, 9), (?, 987654, 1, 1)",
    )
    .run(id, id, id, id);
  sqlite.exec(
    "insert into libraries (libraryID, type, editable, filesEditable) values (9001, 'feed', 0, 0), (9002, 'publications', 1, 1)",
  );
  id = item("journalArticle", 9001, "ODDFEED1");
  data(id, "title", "odd feed item");
  id = item("journalArticle", 9002, "ODDPUBL1");
  data(id, "title", "odd publications item");
  sqlite.exec("commit");
}

export interface KindsDatabase extends Disposable {
  readonly path: string;
  readonly webApi: readonly WebApiLibraryExport[];
}

export function openKindsDatabase(layout: ScenarioLayout): KindsDatabase {
  const scenario: ScenarioDatabase<DatabaseSync> = openScenarioDatabase((sqlite) => sqlite, {
    storage: "temp-directory",
    annotations: true,
    layout,
  });
  seedKinds(scenario.sqlite, SCENARIO_LIBRARIES.group.libraryID);
  for (const step of Object.values(DESKTOP_PREPARATION))
    step.apply(
      (statement, ...params) => scenario.sqlite.prepare(statement).run(...params),
      scenario.sqlite,
    );
  const webApi = exportWebApiLibraries(scenario.sqlite, KINDS_ACCOUNT);
  seedOdd(scenario.sqlite);
  scenario.sqlite.exec("pragma wal_checkpoint(truncate)");
  return { path: scenario.path, webApi, [Symbol.dispose]: () => scenario.close() };
}

export function writeKindsReplica(
  directory: string,
  webApi: readonly WebApiLibraryExport[],
  load: (sqlite: DatabaseSync) => void,
): DatabaseSync {
  const sqlite = new DatabaseSync(join(directory, "replica.sqlite"), {
    allowExtension: true,
    enableForeignKeyConstraints: false,
  });
  load(sqlite);
  const db = connectClient(sqlite);
  db.transaction(() => {
    createReplica(db);
    writeReplicaAccount(db, KINDS_ACCOUNT);
    for (const library of webApi)
      applyRecords(
        db,
        {
          libraryID: library.group ? upsertGroupLibrary(db, library.group) : 1,
          collections: library.collections,
          items: library.items,
        },
        { now: KINDS_APPLIED_AT },
      );
  });
  return sqlite;
}

export interface KindRecord {
  readonly libraryID: number;
  readonly key: string;
  readonly citationKey: string;
  readonly modified: string;
  readonly activity: number | null;
  readonly title: unknown;
  readonly shortTitle: string;
  readonly creators: string;
  readonly venue: string;
  readonly year: string;
}

export function storedKindRecords(db: ZoteroDatabase): KindRecord[] {
  return db
    .all<KindRecord>(
      `select d.libraryID, d.key, d.citationKey, d.modified, d.activity,
        s.title, s.shortTitle, s.creators, s.venue, s.year
        from itemIndexItems as d join itemIndex as s on s.rowid = d.itemID
        order by d.libraryID, d.key`,
    )
    .map((row) => ({
      ...row,
      libraryID: Number(row.libraryID),
      activity: row.activity === null ? null : Number(row.activity),
    }));
}

export const isKindRecord = (record: KindRecord): boolean =>
  record.key.startsWith("K") || record.key.startsWith("ODD");
