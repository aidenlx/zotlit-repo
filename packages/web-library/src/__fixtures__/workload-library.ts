import { ZOTERO_VOCABULARY } from "@zotlit/zotero-types/vocabulary";
import type { Group as WebApiGroup } from "@zotlit/zotero-api";

import type {
  FakeItemInput,
  FakeLibrary,
  FakeStoredFile,
  FakeZoteroApi,
} from "./fake-zotero-api.ts";

export interface Random {
  readonly next: () => number;
  readonly int: (below: number) => number;
  readonly between: (low: number, high: number) => number;
  readonly chance: (share: number) => boolean;
  readonly pick: <T>(values: readonly T[]) => T;
  readonly weighted: <T>(entries: Weights<T>) => T;
  readonly logNormal: (median: number, spread: number) => number;
}

export type Weights<T> = readonly (readonly [T, number])[];

export function seededRandom(seed: number): Random {
  let state = seed >>> 0 !== 0 ? seed >>> 0 : 0x9e3779b9;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const int = (below: number) => Math.floor(next() * below);
  return {
    next,
    int,
    between: (low, high) => low + int(high - low + 1),
    chance: (share) => next() < share,
    pick: (values) => values[int(values.length)]!,
    weighted: (entries) => {
      const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
      let left = next() * total;
      for (const [value, weight] of entries) {
        left -= weight;
        if (left < 0) return value;
      }
      return entries.at(-1)![0];
    },
    logNormal: (median, spread) => {
      const u = Math.max(next(), 1e-12);
      const v = next();
      const normal = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
      return median * Math.exp(spread * normal);
    },
  };
}

export function zipfSampler(
  size: number,
  exponent: number,
): (random: Random) => number {
  const cumulative = new Float64Array(size);
  let total = 0;
  for (let rank = 0; rank < size; rank++) {
    total += 1 / (rank + 1) ** exponent;
    cumulative[rank] = total;
  }
  return (random) => {
    const target = random.next() * total;
    let low = 0;
    let high = size - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (cumulative[middle]! < target) low = middle + 1;
      else high = middle;
    }
    return low;
  };
}

const FIRST_MTIME = Temporal.Instant.from(
  "2015-01-01T00:00:00Z",
).epochMilliseconds;

const KEY_ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";

export function keyMaker(random: Random): () => string {
  const used = new Set<string>();
  return () => {
    for (;;) {
      let key = "";
      for (let index = 0; index < 8; index++)
        key += KEY_ALPHABET[random.int(KEY_ALPHABET.length)];
      if (!used.has(key)) {
        used.add(key);
        return key;
      }
    }
  };
}

export type AttachmentKind =
  | "pdf"
  | "snapshot"
  | "linkedFile"
  | "link"
  | "epub";

export type AnnotationKind =
  | "highlight"
  | "underline"
  | "note"
  | "image"
  | "ink"
  | "text";

export interface LibraryShape {
  readonly items: number;
  readonly itemTypes: Weights<string>;
  readonly creators: {
    readonly median: number;
    readonly spread: number;
    readonly teamShare: number;
    readonly teamSize: readonly [number, number];
    readonly people: number;
    readonly institutionShare: number;
  };
  readonly tags: {
    readonly vocabulary: number;
    readonly median: number;
    readonly zipf: number;
    readonly automaticShare: number;
  };
  readonly abstractShare: number;
  readonly abstractWords: readonly [number, number];
  readonly extraShare: number;
  readonly nonLatinShare: number;
  readonly notes: {
    readonly perItem: number;
    readonly paragraphs: readonly [number, number];
    readonly standalone: number;
  };
  readonly attachments: {
    readonly perItem: number;
    readonly kinds: Weights<AttachmentKind>;
  };
  readonly annotations: {
    readonly annotatedShare: number;
    readonly median: number;
    readonly spread: number;
    readonly max: number;
    readonly kinds: Weights<AnnotationKind>;
    readonly inkPoints: readonly [number, number];
  };
  readonly collections: {
    readonly count: number;
    readonly depth: number;
    readonly perItem: readonly [number, number];
    readonly unfiledShare: number;
    readonly trashShare: number;
  };
  readonly relationShare: number;
  readonly trashShare: number;
}

export interface GroupShape extends LibraryShape {
  readonly name: string;
  readonly members: number;
}

export interface AccountShape {
  readonly user: LibraryShape;
  readonly groups: readonly GroupShape[];
}

const WORDS = (
  "analysis archive behaviour climate data economy history language learning memory network policy society theory urban values " +
  "migration identity narrative empire gender labour ritual medicine health cohort trial protein genome receptor signalling " +
  "inflammation neuron cortex synapse tumour therapy vaccine infection mortality survey regression inference bayesian causal " +
  "model simulation dynamics equilibrium market trade colonial manuscript reading print culture religion philosophy ethics " +
  "justice law state citizenship border memory heritage museum landscape agriculture water energy carbon emission forest " +
  "ocean species evolution ecology adaptation resilience infrastructure mobility transport housing education literacy school " +
  "teacher student curriculum assessment cognition attention perception emotion language syntax semantics discourse corpus " +
  "translation poetry novel drama theatre film media platform algorithm privacy surveillance security risk governance"
).split(" ");

const SURNAMES = (
  "Smith Garcia Chen Müller Okafor Novak Kowalski Rossi Dubois Johansson Nakamura Kim Singh Patel Ivanova Haddad Silva " +
  "Fernández O'Brien Ó'Gráda Žižek Łukasiewicz Ångström Nguyen Tanaka Yılmaz Popescu Horváth Andersen Schmidt Moreau " +
  "Bianchi Kumar Ali Hassan Mensah Abebe Lindqvist van der Berg de la Cruz Wang Li Zhang Liu Yang Huang Zhao Wu Zhou"
).split(" ");

const GIVEN = (
  "Ada Ben Chloé David Eun-ji Farah Gustav Hiroshi Inés Jonas Kwame Lena Mateo Nadia Olga Pierre Qing Rania Sven Tomás " +
  "Uma Viktor Wen Xiomara Yusuf Zofia Ji-woo Aoife Björn Dmitri Émile Grace Hamid Ingrid Jun Kateřina Luis Mei Noor"
).split(" ");

const CJK_TITLES = [
  "基于深度学习的文本分类研究",
  "明清时期江南地区的书籍流通",
  "近代日本における翻訳と受容",
  "東アジアの都市化と環境問題",
  "한국 근대 문학의 형성과 변용",
  "社会网络分析在公共卫生中的应用",
  "宋代科举制度与地方社会",
  "古典籍の電子化と研究基盤",
];

const OTHER_SCRIPT_TITLES = [
  "Социальная история русской деревни",
  "Η αρχαία ελληνική φιλοσοφία και η πόλη",
  "التحولات الاجتماعية في المدن العربية",
  "Die Rezeption der Aufklärung im Vormärz",
  "Études sur la sociabilité urbaine à l'époque moderne",
  "La memoria histórica en la España democrática",
  "Przemiany społeczne w Polsce po 1989 roku",
];

const CJK_NAMES = [
  "王",
  "李",
  "張",
  "劉",
  "陳",
  "山田",
  "佐藤",
  "鈴木",
  "김",
  "박",
  "이",
];

const CJK_GIVEN = [
  "伟",
  "芳",
  "娜",
  "敏",
  "静",
  "太郎",
  "花子",
  "민준",
  "서연",
];

const ANNOTATION_COLORS = [
  "#ffd400",
  "#ff6666",
  "#5fb236",
  "#2ea8e5",
  "#a28ae5",
  "#e56eee",
  "#f19837",
  "#aaaaaa",
];

const DATE_FORMS: Weights<(year: number, random: Random) => string> = [
  [
    (year, random) =>
      `${year}-${pad(random.between(1, 12))}-${pad(random.between(1, 28))}`,
    40,
  ],
  [(year) => String(year), 30],
  [(year, random) => `${random.pick(MONTHS)} ${year}`, 12],
  [
    (year, random) => `${random.between(1, 28)} ${random.pick(MONTHS)} ${year}`,
    8,
  ],
  [
    (year, random) =>
      `${year}/${pad(random.between(1, 12))}/${pad(random.between(1, 28))}`,
    5,
  ],
  [
    (year, random) =>
      `${random.pick(["Spring", "Summer", "Autumn", "Winter"])} ${year}`,
    3,
  ],
  [
    (year, random) =>
      `${pad(random.between(1, 12))}/${pad(random.between(1, 28))}/${year}`,
    2,
  ],
];

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

const VOCABULARY = new Map(
  ZOTERO_VOCABULARY.itemTypes.map((type) => [type.itemType, type]),
);

function words(random: Random, count: number): string {
  const out: string[] = [];
  for (let index = 0; index < count; index++) out.push(random.pick(WORDS));
  return out.join(" ");
}

function sentence(random: Random, low: number, high: number): string {
  const text = words(random, random.between(low, high));
  return `${capitalised(text)}.`;
}

const LATEST = Temporal.Instant.from("2026-10-01T00:00:00Z").epochMilliseconds;

function instant(random: Random, fromYear: number): string {
  const from = Temporal.Instant.from(
    `${fromYear}-01-01T00:00:00Z`,
  ).epochMilliseconds;
  return Temporal.Instant.fromEpochMilliseconds(
    from + Math.floor(random.next() * (LATEST - from)),
  ).toString({ smallestUnit: "second" });
}

interface Person {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly name?: string;
}

export interface GeneratedLibrary {
  readonly shape: LibraryShape;
  readonly people: readonly Person[];
  readonly tagNames: readonly string[];
  readonly collectionKeys: readonly string[];
  readonly newKey: () => string;
  readonly random: Random;
  readonly members: readonly {
    readonly id: number;
    readonly username: string;
    readonly name: string;
  }[];
  readonly uri: string;
}

function makePeople(random: Random, shape: LibraryShape): Person[] {
  const people: Person[] = [];
  for (let index = 0; index < shape.creators.people; index++) {
    if (random.chance(shape.creators.institutionShare))
      people.push({
        name: `${random.pick(["World Health Organization", "Consortium for", "Institute of", "Commission on", "Network for"])} ${words(random, 2)} ${index}`,
      });
    else if (random.chance(shape.nonLatinShare / 2))
      people.push(
        random.chance(0.5)
          ? {
              name:
                random.pick(CJK_NAMES) +
                random.pick(CJK_GIVEN) +
                (index % 7 === 0 ? "" : String(index)),
            }
          : {
              lastName: random.pick(CJK_NAMES),
              firstName: random.pick(CJK_GIVEN) + index,
            },
      );
    else
      people.push({
        lastName:
          random.pick(SURNAMES) + (index < SURNAMES.length ? "" : `-${index}`),
        firstName: random.chance(0.2)
          ? `${random.pick(GIVEN)[0]}. ${random.pick(GIVEN)[0]}.`
          : random.pick(GIVEN),
      });
  }
  return people;
}

function makeTagNames(random: Random, shape: LibraryShape): string[] {
  const names = new Set<string>();
  while (names.size < shape.tags.vocabulary) {
    const index = names.size;
    const roll = random.next();
    names.add(
      roll < 0.08
        ? `${random.pick(CJK_TITLES).slice(0, random.between(2, 5))}${index}`
        : roll < 0.3
          ? `${capitalised(random.pick(WORDS))}/${random.chance(0.5) ? "*" : ""}${random.pick(WORDS)}${index > 200 ? ` ${index}` : ""}`
          : `${words(random, random.between(1, 3))}${index > 400 ? ` ${index}` : ""}`,
    );
  }
  return [...names];
}

function capitalised(word: string): string {
  return word[0]!.toUpperCase() + word.slice(1);
}

function makeCollections(
  library: FakeLibrary,
  {
    random,
    shape,
    newKey,
  }: {
    readonly random: Random;
    readonly shape: LibraryShape;
    readonly newKey: () => string;
  },
): string[] {
  const keys: string[] = [];
  const depthOf = new Map<string, number>();
  for (let index = 0; index < shape.collections.count; index++) {
    const key = newKey();
    let parent: string | false = false;
    if (keys.length > 0 && random.chance(0.75)) {
      const candidate =
        keys[
          keys.length -
            1 -
            Math.min(keys.length - 1, Math.floor(random.logNormal(2, 1.2)))
        ]!;
      if (depthOf.get(candidate)! < shape.collections.depth - 1)
        parent = candidate;
    }
    depthOf.set(key, parent === false ? 0 : depthOf.get(parent)! + 1);
    keys.push(key);
    library.putCollection({
      key,
      name: random.chance(shape.nonLatinShare)
        ? random.pick(CJK_TITLES).slice(0, 6) + index
        : capitalised(words(random, random.between(1, 4))),
      parentCollection: parent,
      relations: {},
      ...(random.chance(shape.collections.trashShare) && { deleted: true }),
    });
  }
  return keys;
}

export function beginLibrary(
  library: FakeLibrary,
  shape: LibraryShape,
  {
    seed,
    members = [],
    uri,
  }: {
    readonly seed: number;
    readonly members?: GeneratedLibrary["members"];
    readonly uri: string;
  },
): GeneratedLibrary {
  const random = seededRandom(seed);
  const newKey = keyMaker(random);
  const people = makePeople(random, shape);
  const tagNames = makeTagNames(random, shape);
  const collectionKeys = makeCollections(library, { random, shape, newKey });
  return {
    shape,
    people,
    tagNames,
    collectionKeys,
    newKey,
    random,
    members,
    uri,
  };
}

const samplers = new Map<string, (random: Random) => number>();

function zipfOf(size: number, exponent: number) {
  const id = `${size}:${exponent}`;
  let sampler = samplers.get(id);
  if (!sampler) {
    sampler = zipfSampler(size, exponent);
    samplers.set(id, sampler);
  }
  return sampler;
}

function distinct<T>(
  random: Random,
  count: number,
  draw: (random: Random) => T,
): T[] {
  const chosen = new Set<T>();
  for (let tries = 0; chosen.size < count && tries < count * 8; tries++)
    chosen.add(draw(random));
  return [...chosen];
}

export function tagsFor(
  generated: GeneratedLibrary,
  median = generated.shape.tags.median,
) {
  const { random, shape, tagNames } = generated;
  const count =
    median <= 0 ? 0 : Math.round(random.logNormal(median, 0.8) - 0.4);
  const draw = zipfOf(tagNames.length, shape.tags.zipf);
  return distinct(
    random,
    Math.min(count, tagNames.length),
    (r) => tagNames[draw(r)]!,
  ).map((tag) =>
    random.chance(shape.tags.automaticShare) ? { tag, type: 1 } : { tag },
  );
}

function creatorsFor(generated: GeneratedLibrary, itemType: string) {
  const { random, shape, people } = generated;
  const types = VOCABULARY.get(itemType)?.creatorTypes ?? [];
  if (types.length === 0) return [];
  const primary =
    types.find((type) => type.primary)?.creatorType ?? types[0]!.creatorType;
  const count = random.chance(shape.creators.teamShare)
    ? random.between(...shape.creators.teamSize)
    : Math.max(
        0,
        Math.min(
          40,
          Math.round(
            random.logNormal(shape.creators.median, shape.creators.spread),
          ),
        ),
      );
  const draw = zipfOf(people.length, 0.9);
  const chosen = distinct(random, Math.min(count, people.length), (r) =>
    draw(r),
  );
  const editor = types.some((type) => type.creatorType === "editor");
  const translator = types.some((type) => type.creatorType === "translator");
  return chosen.map((index, position) => ({
    creatorType:
      editor && position > 0 && random.chance(0.15)
        ? "editor"
        : translator && position > 0 && random.chance(0.03)
          ? "translator"
          : primary,
    ...people[index]!,
  }));
}

function title(random: Random, shape: LibraryShape): string {
  const roll = random.next();
  if (roll < shape.nonLatinShare * 0.6)
    return `${random.pick(CJK_TITLES)}${random.chance(0.5) ? `：${sentence(random, 2, 4)}` : ""}`;
  if (roll < shape.nonLatinShare)
    return `${random.pick(OTHER_SCRIPT_TITLES)}${random.chance(0.5) ? `: ${words(random, 3)}` : ""}`;
  const main = sentence(random, 3, 12).slice(0, -1);
  return random.chance(0.4)
    ? `${main}: ${words(random, random.between(2, 8))}`
    : main;
}

function extraText(random: Random, key: string): string {
  const lines = [
    `Citation Key: ${key.toLowerCase()}${random.between(1990, 2026)}`,
  ];
  if (random.chance(0.4))
    lines.push(`PMID: ${random.between(10_000_000, 39_999_999)}`);
  if (random.chance(0.2))
    lines.push(`original-date: ${random.between(1850, 1990)}`);
  if (random.chance(0.15))
    lines.push(`tex.ids= ${key}, ${words(random, 2).replace(" ", "-")}`);
  if (random.chance(0.1))
    for (let index = 0; index < random.between(5, 40); index++)
      lines.push(sentence(random, 6, 18));
  return lines.join("\n");
}

const FIELD_FILLERS: Readonly<
  Record<
    string,
    (
      random: Random,
      item: { readonly shape: LibraryShape; readonly key: string },
    ) => string
  >
> = {
  publicationTitle: (random) =>
    `Journal of ${capitalised(random.pick(WORDS))} ${capitalised(random.pick(WORDS))}`,
  bookTitle: (random, { shape }) => title(random, shape),
  proceedingsTitle: (random) =>
    `Proceedings of the ${random.between(1, 40)}th Conference on ${capitalised(random.pick(WORDS))}`,
  websiteTitle: (random) => `${capitalised(random.pick(WORDS))} Review Online`,
  blogTitle: (random) => `${capitalised(random.pick(WORDS))} Notes`,
  publisher: (random) =>
    random.pick([
      "Oxford University Press",
      "Cambridge University Press",
      "Routledge",
      "Springer",
      "Elsevier",
      "中华书局",
      "岩波書店",
      "Gallimard",
      "Suhrkamp",
    ]),
  university: (random) =>
    random.pick([
      "University of Toronto",
      "Universität Wien",
      "東京大学",
      "Universidad de Chile",
      "University of Ghana",
    ]),
  institution: (random) =>
    `${capitalised(random.pick(WORDS))} Research Institute`,
  place: (random) =>
    random.pick([
      "Oxford",
      "Cambridge",
      "New York",
      "Berlin",
      "Paris",
      "北京",
      "東京",
      "São Paulo",
      "Kraków",
    ]),
  volume: (random) => String(random.between(1, 120)),
  issue: (random) => String(random.between(1, 12)),
  pages: (random) => {
    const start = random.between(1, 900);
    return `${start}–${start + random.between(3, 40)}`;
  },
  numPages: (random) => String(random.between(80, 900)),
  DOI: (random) =>
    `10.${random.between(1000, 9999)}/${random.pick(WORDS)}.${random.between(100000, 999999)}`,
  ISBN: (random) =>
    random.pick([
      "9780198520115",
      "9784000612345",
      "9782070360024",
      "0-19-852011-3",
    ]),
  ISSN: (random) =>
    `${random.between(1000, 9999)}-${random.between(1000, 9999)}`,
  url: (random, { key }) =>
    `https://example.org/${random.pick(WORDS)}/${key.toLowerCase()}`,
  accessDate: (random) => instant(random, 2015),
  language: (random, { shape }) =>
    random.chance(shape.nonLatinShare)
      ? random.pick(["zh", "ja", "ko", "ru", "ar"])
      : random.pick(["en", "en-US", "en-GB", "de", "fr", "es"]),
  libraryCatalog: (random) =>
    random.pick([
      "PubMed",
      "JSTOR",
      "Google Scholar",
      "CiNii",
      "Library of Congress",
    ]),
  journalAbbreviation: (random) =>
    `J. ${capitalised(random.pick(WORDS)).slice(0, 4)}.`,
  series: (random) => `Studies in ${capitalised(random.pick(WORDS))}`,
  edition: (random) => String(random.between(1, 5)),
  shortTitle: (random) => capitalised(words(random, 2)),
  callNumber: (random) =>
    `${random.pick(["HM", "QA", "PN", "DS"])}${random.between(1, 999)}`,
  thesisType: (random) =>
    random.pick(["PhD Thesis", "Master's thesis", "博士論文"]),
  reportNumber: (random) => String(random.between(1, 9999)),
  reportType: (random) => random.pick(["Working paper", "Technical report"]),
  rights: () => "CC BY 4.0",
};

const FIELD_SHARE: Readonly<Record<string, number>> = {
  publicationTitle: 0.95,
  bookTitle: 0.95,
  proceedingsTitle: 0.9,
  websiteTitle: 0.8,
  blogTitle: 0.8,
  publisher: 0.7,
  university: 0.9,
  institution: 0.8,
  place: 0.5,
  volume: 0.8,
  issue: 0.6,
  pages: 0.8,
  numPages: 0.3,
  DOI: 0.6,
  ISBN: 0.6,
  ISSN: 0.5,
  url: 0.5,
  accessDate: 0.4,
  language: 0.5,
  libraryCatalog: 0.5,
  journalAbbreviation: 0.4,
  series: 0.15,
  edition: 0.1,
  shortTitle: 0.1,
  callNumber: 0.1,
  thesisType: 0.8,
  reportNumber: 0.6,
  reportType: 0.6,
  rights: 0.05,
};

export function regularItem(
  generated: GeneratedLibrary,
  key: string,
): FakeItemInput {
  const { random, shape } = generated;
  const itemType = random.weighted(shape.itemTypes);
  const fields: Record<string, unknown> = {};
  const year = random.chance(0.85)
    ? random.between(1990, 2026)
    : random.between(1850, 1989);
  for (const { field } of VOCABULARY.get(itemType)?.fields ?? []) {
    let value = "";
    if (field === "title") value = title(random, shape);
    else if (field === "date")
      value = random.weighted(DATE_FORMS)(year, random);
    else if (field === "abstractNote") {
      if (random.chance(shape.abstractShare)) {
        const sentences: string[] = [];
        const wanted = random.between(...shape.abstractWords);
        for (let count = 0; count < wanted; count += 14)
          sentences.push(sentence(random, 8, 20));
        value = sentences.join(" ");
      }
    } else if (field === "extra")
      value = random.chance(shape.extraShare) ? extraText(random, key) : "";
    else if (field === "citationKey") value = "";
    else {
      const filler = FIELD_FILLERS[field];
      if (filler && random.chance(FIELD_SHARE[field] ?? 0))
        value = filler(random, { shape, key });
    }
    fields[field] = value;
  }
  return {
    key,
    itemType,
    ...fields,
    creators: creatorsFor(generated, itemType),
    tags: tagsFor(generated),
    collections: [],
    relations: {},
    dateAdded: instant(random, 2008),
    dateModified: instant(random, 2018),
  };
}

export function noteHtml(
  random: Random,
  [low, high]: readonly [number, number],
): string {
  const parts = [`<h1>${sentence(random, 2, 6).slice(0, -1)}</h1>`];
  for (let index = random.between(low, high); index > 0; index--) {
    const roll = random.next();
    if (roll < 0.15)
      parts.push(
        `<ul>${Array.from({ length: random.between(2, 6) }, () => `<li>${sentence(random, 4, 12)}</li>`).join("")}</ul>`,
      );
    else if (roll < 0.25)
      parts.push(
        `<blockquote><p><span class="highlight" data-annotation="%7B%22pageLabel%22%3A%22${random.between(1, 300)}%22%7D">“${sentence(random, 8, 30)}”</span></p></blockquote>`,
      );
    else if (roll < 0.3)
      parts.push(
        `<p>${random.pick(CJK_TITLES)}。${random.pick(CJK_TITLES)}。</p>`,
      );
    else
      parts.push(
        `<p>${Array.from({ length: random.between(1, 6) }, () => sentence(random, 8, 28)).join(" ")}</p>`,
      );
  }
  return `<div data-schema-version="9">${parts.join("\n")}
</div>`;
}

export function noteItem(
  generated: GeneratedLibrary,
  key: string,
  parentItem: string | null,
): FakeItemInput {
  const { random, shape } = generated;
  return {
    key,
    itemType: "note",
    ...(parentItem ? { parentItem } : {}),
    note: noteHtml(random, shape.notes.paragraphs),
    tags: random.chance(0.2) ? tagsFor(generated, 1) : [],
    ...(parentItem ? {} : { collections: [] }),
    relations: {},
    dateAdded: instant(random, 2012),
    dateModified: instant(random, 2019),
  };
}

export function attachmentItem(
  generated: GeneratedLibrary,
  {
    key,
    parentItem,
    kind,
  }: {
    readonly key: string;
    readonly parentItem: string | null;
    readonly kind: AttachmentKind;
  },
): FakeItemInput {
  const { random } = generated;
  const base = {
    key,
    itemType: "attachment",
    ...(parentItem ? { parentItem } : { collections: [] }),
    tags: random.chance(0.05) ? tagsFor(generated, 1) : [],
    relations: {},
    dateAdded: instant(random, 2010),
    dateModified: instant(random, 2019),
  };
  const md5 = Array.from(
    { length: 32 },
    () => "0123456789abcdef"[random.int(16)],
  ).join("");
  const mtime = FIRST_MTIME + random.int(300_000_000_000);
  const fileName = `${random.pick(SURNAMES)} - ${random.between(1950, 2026)} - ${words(random, 4)}`;
  switch (kind) {
    case "pdf":
      return {
        ...base,
        linkMode: random.chance(0.6) ? "imported_url" : "imported_file",
        title: random.pick([
          "Full Text PDF",
          "PDF",
          "Submitted Version",
          fileName,
        ]),
        accessDate: instant(random, 2015),
        url: `https://example.org/pdf/${key.toLowerCase()}.pdf`,
        note: "",
        contentType: "application/pdf",
        charset: "",
        filename: `${fileName}.pdf`,
        md5,
        mtime,
        ...(random.chance(0.4) && {
          lastRead: Math.floor(mtime / 1000) + random.int(10_000_000),
        }),
      };
    case "snapshot":
      return {
        ...base,
        linkMode: "imported_url",
        title: "Snapshot",
        accessDate: instant(random, 2015),
        url: `https://example.org/article/${key.toLowerCase()}`,
        note: "",
        contentType: "text/html",
        charset: "utf-8",
        filename: `${key.toLowerCase()}.html`,
        md5,
        mtime,
      };
    case "epub":
      return {
        ...base,
        linkMode: "imported_file",
        title: fileName,
        accessDate: "",
        url: "",
        note: "",
        contentType: "application/epub+zip",
        charset: "",
        filename: `${fileName}.epub`,
        md5,
        mtime,
      };
    case "linkedFile":
      return {
        ...base,
        linkMode: "linked_file",
        title: `${fileName}.pdf`,
        accessDate: "",
        url: "",
        note: random.chance(0.2) ? noteHtml(random, [1, 2]) : "",
        contentType: "application/pdf",
        charset: "",
        path: random.chance(0.5)
          ? `attachments:Papers/${random.pick(WORDS)}/${fileName}.pdf`
          : `/Users/researcher/Documents/Papers/${fileName}.pdf`,
      };
    case "link":
      return {
        ...base,
        linkMode: "linked_url",
        title: random.pick(["Robust Link", "PubMed entry", "Publisher page"]),
        accessDate: instant(random, 2015),
        url: `https://example.org/record/${key.toLowerCase()}`,
        note: "",
        contentType: "",
        charset: "",
      };
  }
}

function rects(random: Random, count: number): number[][] {
  const out: number[][] = [];
  let top = random.between(60, 700);
  for (let index = 0; index < count; index++) {
    const left = random.between(50, 120) + random.next();
    out.push([
      round(left),
      round(top),
      round(left + random.between(80, 460)),
      round(top + 12.25),
    ]);
    top -= 13.5;
  }
  return out;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * The file in Zotero storage of a generated attachment. It comes from the md5
 * digits, so it draws no number and leaves the generated library as it was. A
 * snapshot is stored as a ZIP; one stored PDF or EPUB in eight syncs through
 * WebDAV and has none; the others have a size from 40 kB to about 30 MB. A
 * linked file and a link have none.
 */
export function storedFile(data: FakeItemInput): FakeStoredFile | undefined {
  const { md5, linkMode, contentType } = data;
  if (
    typeof md5 !== "string" ||
    (linkMode !== "imported_file" && linkMode !== "imported_url")
  )
    return undefined;
  if (contentType === "text/html") return { zip: true };
  const digits = Number.parseInt(md5.slice(0, 7), 16);
  if (digits % 8 === 0) return undefined;
  return { size: 40_000 + (digits % 30_000_000) };
}

export function annotationItem(
  generated: GeneratedLibrary,
  {
    key,
    parentItem,
    pageCount,
    kind,
    format = "pdf",
  }: {
    readonly key: string;
    readonly parentItem: string;
    readonly pageCount: number;
    readonly kind?: AnnotationKind;
    readonly format?: DocumentFormat;
  },
): FakeItemInput {
  const { random, shape, members } = generated;
  const chosen = kind ?? random.weighted(shape.annotations.kinds);
  if (format === "epub")
    return epubAnnotation(generated, {
      key,
      parentItem,
      sections: pageCount,
      annotationType: EPUB_KINDS.has(chosen) ? chosen : "highlight",
    });
  const annotationType = chosen;
  const pageIndex = random.int(pageCount);
  let position: unknown;
  let text = "";
  switch (annotationType) {
    case "highlight":
    case "underline": {
      const lines = Math.max(1, Math.round(random.logNormal(2, 0.7)));
      position = { pageIndex, rects: rects(random, Math.min(lines, 30)) };
      text = random.chance(shape.nonLatinShare)
        ? random.pick(CJK_TITLES) + random.pick(CJK_TITLES)
        : Array.from({ length: lines }, () => sentence(random, 6, 16)).join(
            " ",
          );
      break;
    }
    case "note":
    case "text": {
      const [[x, y]] = rects(random, 1) as [[number, number]];
      position =
        annotationType === "text"
          ? {
              pageIndex,
              fontSize: random.pick([10, 12, 14]),
              rotation: 0,
              rects: [[x, y, x + 120, y + 24]],
            }
          : { pageIndex, rects: [[x, y, x + 22, y + 22]] };
      break;
    }
    case "image": {
      const [[x, y]] = rects(random, 1) as [[number, number]];
      position = {
        pageIndex,
        rects: [[x, y - 300, x + random.between(100, 420), y]],
      };
      break;
    }
    case "ink": {
      const paths: number[][] = [];
      let points = random.between(...shape.annotations.inkPoints);
      while (points > 0) {
        const length = Math.min(points, random.between(20, 400));
        points -= length;
        let x = random.between(50, 500) + random.next();
        let y = random.between(50, 750) + random.next();
        const path: number[] = [];
        for (let index = 0; index < length; index++) {
          x += random.next() * 4 - 2;
          y += random.next() * 4 - 2;
          path.push(round(x), round(y));
        }
        paths.push(path);
      }
      position = { pageIndex, width: random.pick([1, 2, 4]), paths };
      break;
    }
  }
  const offset = random.int(20000);
  return {
    key,
    itemType: "annotation",
    parentItem,
    annotationType,
    ...(members.length > 0 && {
      annotationAuthorName: random.pick(members).name,
    }),
    annotationText: text,
    annotationComment: random.chance(
      annotationType === "note" || annotationType === "text" ? 1 : 0.3,
    )
      ? Array.from({ length: random.between(1, 5) }, () =>
          sentence(random, 5, 25),
        ).join(" ")
      : "",
    annotationColor: random.pick(ANNOTATION_COLORS),
    annotationPageLabel: String(pageIndex + random.between(0, 20)),
    annotationSortIndex: `${pad(pageIndex, 5)}|${pad(offset, 6)}|${pad(random.int(800), 5)}`,
    annotationPosition: JSON.stringify(position),
    tags: random.chance(0.15) ? tagsFor(generated, 1) : [],
    relations: {},
    dateAdded: instant(random, 2020),
    dateModified: instant(random, 2022),
  };
}

export type DocumentFormat = "pdf" | "epub";

const EPUB_KINDS: ReadonlySet<AnnotationKind> = new Set([
  "highlight",
  "underline",
  "note",
]);

function annotationExtras(
  generated: GeneratedLibrary,
  annotationType: AnnotationKind,
) {
  const { random, members } = generated;
  return {
    ...(members.length > 0 && {
      annotationAuthorName: random.pick(members).name,
    }),
    annotationComment: random.chance(annotationType === "note" ? 1 : 0.3)
      ? Array.from({ length: random.between(1, 5) }, () =>
          sentence(random, 5, 25),
        ).join(" ")
      : "",
    annotationColor: random.pick(ANNOTATION_COLORS),
    tags: random.chance(0.15) ? tagsFor(generated, 1) : [],
    relations: {},
    dateAdded: instant(random, 2020),
    dateModified: instant(random, 2022),
  };
}

function epubAnnotation(
  generated: GeneratedLibrary,
  {
    key,
    parentItem,
    sections,
    annotationType,
  }: {
    readonly key: string;
    readonly parentItem: string;
    readonly sections: number;
    readonly annotationType: AnnotationKind;
  },
): FakeItemInput {
  const { random, shape } = generated;
  const section = random.int(sections);
  const paragraph = random.between(1, 120);
  const start = random.int(400);
  const text =
    annotationType === "note"
      ? ""
      : random.chance(shape.nonLatinShare)
        ? random.pick(CJK_TITLES)
        : sentence(random, 6, 30);
  const end = start + Math.max(1, text.length);
  return {
    key,
    itemType: "annotation",
    parentItem,
    annotationType,
    annotationText: text,
    annotationPageLabel: "",
    annotationSortIndex: `${pad(section, 5)}|${pad(paragraph * 1000 + start, 8)}`,
    annotationPosition: JSON.stringify({
      type: "FragmentSelector",
      conformsTo: "http://www.idpf.org/epub/linking/cfi/epub-cfi.html",
      value: `epubcfi(/6/${section * 2 + 2}!/4/${paragraph * 2},/1:${start},/1:${end})`,
    }),
    ...annotationExtras(generated, annotationType),
  };
}

export function groupMeta(generated: GeneratedLibrary): object {
  const { members, random } = generated;
  if (members.length === 0) return {};
  const user = (member: GeneratedLibrary["members"][number]) => ({
    id: member.id,
    username: member.username,
    name: member.name,
    links: {
      alternate: {
        href: `https://www.zotero.org/${member.username}`,
        type: "text/html",
      },
    },
  });
  const created = random.pick(members);
  return {
    createdByUser: user(created),
    lastModifiedByUser: user(
      random.chance(0.7) ? created : random.pick(members),
    ),
  };
}

export interface ParentWithChildren {
  readonly parent: FakeItemInput;
  readonly children: readonly FakeItemInput[];
  readonly documents: readonly {
    readonly key: string;
    readonly format: DocumentFormat;
  }[];
}

export function itemWithChildren(
  generated: GeneratedLibrary,
  attachmentShare = 1,
): ParentWithChildren {
  const { random, shape, newKey, collectionKeys } = generated;
  const key = newKey();
  const filed =
    collectionKeys.length > 0 && !random.chance(shape.collections.unfiledShare);
  const draw = zipfOf(Math.max(1, collectionKeys.length), 0.7);
  const parent: FakeItemInput = {
    ...regularItem(generated, key),
    collections: filed
      ? distinct(
          random,
          Math.min(
            random.between(...shape.collections.perItem),
            collectionKeys.length,
          ),
          (r) => collectionKeys[draw(r)]!,
        )
      : [],
  };
  const children: FakeItemInput[] = [];
  const documents: { key: string; format: DocumentFormat }[] = [];
  const attachments = Math.round(
    random.logNormal(shape.attachments.perItem * attachmentShare, 0.5) - 0.3,
  );
  for (let index = 0; index < attachments; index++) {
    const kind = random.weighted(shape.attachments.kinds);
    const attachmentKey = newKey();
    children.push(
      attachmentItem(generated, { key: attachmentKey, parentItem: key, kind }),
    );
    if (kind === "pdf" || kind === "epub")
      documents.push({ key: attachmentKey, format: kind });
  }
  for (let left = shape.notes.perItem; left > 0; left--) {
    if (random.chance(Math.min(1, left)))
      children.push(noteItem(generated, newKey(), key));
  }
  return { parent, children, documents };
}

export function annotationsFor(
  generated: GeneratedLibrary,
  {
    key: document,
    format,
  }: { readonly key: string; readonly format: DocumentFormat },
): FakeItemInput[] {
  const { random, shape, newKey } = generated;
  if (!random.chance(shape.annotations.annotatedShare)) return [];
  const count = Math.min(
    shape.annotations.max,
    Math.max(
      1,
      Math.round(
        random.logNormal(shape.annotations.median, shape.annotations.spread),
      ),
    ),
  );
  const pageCount =
    format === "epub" ? random.between(4, 60) : random.between(8, 600);
  return Array.from({ length: count }, () =>
    annotationItem(generated, {
      key: newKey(),
      parentItem: document,
      pageCount,
      format,
    }),
  );
}

export function relateItems(
  library: FakeLibrary,
  uri: string,
  [a, b]: readonly [string, string],
): void {
  const predicate = "dc:relation";
  if (a === b) return;
  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const) {
    const stored = library.items.get(from);
    if (!stored) continue;
    const relations = {
      ...(stored.data.relations as
        | Record<string, string | string[]>
        | undefined),
    };
    const existing = relations[predicate];
    const list =
      existing === undefined
        ? []
        : typeof existing === "string"
          ? [existing]
          : [...existing];
    const object = `${uri}/items/${to}`;
    if (list.includes(object)) continue;
    list.push(object);
    relations[predicate] = list;
    stored.data = { ...stored.data, relations };
  }
}

const trashedTopItems = (shape: LibraryShape): number =>
  Math.round(shape.items * shape.trashShare);

export const eligibleTopItems = (shape: LibraryShape): number =>
  shape.items - trashedTopItems(shape);

function trashedIndexes(random: Random, shape: LibraryShape): Set<number> {
  const indexes = Array.from({ length: shape.items }, (_, index) => index);
  const wanted = trashedTopItems(shape);
  for (let index = 0; index < wanted; index++) {
    const swap = index + random.int(indexes.length - index);
    [indexes[index], indexes[swap]] = [indexes[swap]!, indexes[index]!];
  }
  return new Set(indexes.slice(0, wanted));
}

export function fillLibrary(
  library: FakeLibrary,
  generated: GeneratedLibrary,
): void {
  const { random, shape } = generated;
  const meta = () => groupMeta(generated);
  const tops: string[] = [];
  const trashed = trashedIndexes(random, shape);
  for (let index = 0; index < shape.items; index++) {
    const { parent, children, documents } = itemWithChildren(generated);
    library.putItem(
      { ...parent, ...(trashed.has(index) && { deleted: 1 }) },
      meta(),
    );
    tops.push(parent.key);
    for (const child of children)
      library.putItem(
        {
          ...child,
          ...(random.chance(shape.trashShare / 4) && { deleted: 1 }),
        },
        meta(),
        { file: storedFile(child) },
      );
    for (const document of documents)
      for (const annotation of annotationsFor(generated, document))
        library.putItem(annotation, meta());
  }
  for (
    let index = 0;
    index < Math.round(shape.items * shape.notes.standalone);
    index++
  ) {
    const note = noteItem(generated, generated.newKey(), null);
    const filed = generated.collectionKeys.length > 0 && random.chance(0.6);
    library.putItem(
      {
        ...note,
        collections: filed ? [random.pick(generated.collectionKeys)] : [],
      },
      meta(),
    );
  }
  for (
    let index = 0;
    index < Math.round(shape.items * shape.relationShare);
    index++
  )
    relateItems(library, generated.uri, [random.pick(tops), random.pick(tops)]);
}

export interface GeneratedAccount {
  readonly user: GeneratedLibrary;
  readonly groups: ReadonlyMap<number, GeneratedLibrary>;
}

export const WORKLOAD_GROUP_ID_BASE = 5_100_000;

export function generateAccount(
  api: FakeZoteroApi,
  account: AccountShape,
  seed: number,
): GeneratedAccount {
  const user = beginLibrary(api.user, account.user, {
    seed,
    uri: `http://zotero.org/users/${api.userID}`,
  });
  fillLibrary(api.user, user);
  const groups = new Map<number, GeneratedLibrary>();
  for (const [index, shape] of account.groups.entries()) {
    const id = WORKLOAD_GROUP_ID_BASE + index;
    const members = Array.from({ length: shape.members }, (_, member) => ({
      id: api.userID + member * 17 + 1,
      username: `member${index}x${member}`,
      name: `${GIVEN[member % GIVEN.length]} ${SURNAMES[(member * 7) % SURNAMES.length]}`,
    }));
    members[0] = { id: api.userID, username: api.username, name: "Reader" };
    const record: WebApiGroup = {
      id,
      version: 1 + index,
      links: {},
      meta: {
        created: "2020-01-01T00:00:00Z",
        lastModified: "2026-01-01T00:00:00Z",
        numItems: shape.items,
      },
      data: {
        id,
        version: 1 + index,
        name: shape.name,
        owner: members[1]?.id ?? api.userID,
        type: index % 2 === 0 ? "Private" : "PublicClosed",
        description:
          index % 2 === 0 ? "" : `<p>${shape.name}: a shared reading list.</p>`,
        url: "",
        libraryEditing: "members",
        libraryReading: "members",
        fileEditing: "members",
      },
    };
    const library = api.addGroup(record);
    const generated = beginLibrary(library, shape, {
      seed: seed * 31 + index + 1,
      members,
      uri: `http://zotero.org/groups/${id}`,
    });
    fillLibrary(library, generated);
    groups.set(id, generated);
    let read = 0;
    for (const [key, stored] of library.items) {
      if (
        stored.data.itemType !== "attachment" ||
        stored.data.contentType !== "application/pdf"
      )
        continue;
      if (read++ % 4 === 0)
        api.user.putSetting(
          `lastRead_g${id}_${key}`,
          1_700_000_000 + read * 3600,
        );
    }
  }
  api.user.putSetting(
    "tagColors",
    user.tagNames
      .slice(0, 6)
      .map((name, index) => ({ name, color: ANNOTATION_COLORS[index] })),
  );
  let paged = 0;
  for (const [key, stored] of api.user.items)
    if (stored.data.contentType === "application/pdf" && paged++ % 5 === 0)
      api.user.putSetting(`lastPageIndex_u_${key}`, paged % 300);
  return { user, groups };
}
