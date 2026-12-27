import type { CitableItem } from "#queries/citable-items.ts";
import { describe, expect, it } from "vitest";

import { mentionsOf, tellingMention } from "./mentions.ts";
import { pageBody } from "./page-text.ts";
import { paperText } from "./paper-text.ts";

import { printedPage } from "#__fixtures__/pdf-page.ts";

const TITLE = "Rivers as slow archives";

const work = (year: number, ...names: string[]): CitableItem => ({
  itemID: 1,
  itemType: "journalArticle",
  fields: { title: TITLE, date: String(year) },
  creators: names.map((lastName) => ({ firstName: "A", lastName })),
});

const RIVERS = work(2014, "Marsh", "Holt");

/** "of rivers.^3,4^ The" has the raised run "3,4". */
function linePrinted(marked: string) {
  const [text = "", ...rest] = marked.split("^");
  const raised: { span: [number, number]; fontSize: number; rise: number }[] =
    [];
  let printed = text;
  for (const [at, part] of rest.entries()) {
    if (at % 2 === 0)
      raised.push({
        span: [printed.length, printed.length + part.length],
        fontSize: 6,
        rise: 3,
      });
    printed += part;
  }
  return { text: printed, raised };
}

/** Each page is a list of lines. A line that ends with "¶" ends its paragraph, and one that starts with "~" is in small type. */
function pagesPrinted(...pages: readonly (readonly string[])[]) {
  return pages.map((marked) => {
    const lines = marked.map((line) =>
      linePrinted(line.replaceAll(/[¶~]/gu, "")),
    );
    const page = printedPage(lines.map(({ text }) => text));
    return {
      page: {
        ...page,
        lines: page.lines.map((line, at) => {
          const { raised } = lines[at]!;
          return {
            ...line,
            endsParagraph: marked[at]!.endsWith("¶"),
            ...(marked[at]!.startsWith("~") && { fontSize: 8 }),
            ...(raised.length > 0 && { raised }),
          };
        }),
      },
      lines: { furniture: [], hyphens: [], runsInAt: null, runsOnAt: null },
    };
  });
}

function mentions(
  pages: readonly (readonly string[])[],
  item: CitableItem = RIVERS,
) {
  const printed = pagesPrinted(...pages);
  const bodies = printed.map(({ page, lines }) => pageBody(page, lines));
  const pageIndex = bodies.findLastIndex((body) => body.includes(TITLE));
  const start = bodies[pageIndex]!.lastIndexOf(TITLE);
  const end = start + TITLE.length;
  return mentionsOf(paperText(printed), { pageIndex, start, end }, item).map(
    (mention) => ({
      ...mention,
      marker: mention.text.slice(...mention.ranges[0]!),
      inBody: bodies[mention.pageIndex]!.slice(mention.start, mention.end),
      shownInBody: bodies[mention.pageIndex]!.slice(...mention.onPage),
    }),
  );
}

const markers = (...args: Parameters<typeof mentions>) =>
  mentions(...args).map(({ marker }) => marker);

const numbered = (label: (number: number) => string) => [
  "References",
  `${label(1)} Lind C. Lakes and their memory. 2009.`,
  `${label(2)} Frost D. Sand in small streams. 2010.`,
  `${label(3)} Marsh A, Holt B. ${TITLE}. 2014.`,
  `${label(4)} Osei F. Stones that move. 2016.`,
  `${label(5)} Quinn E. Ice on wide water. 2018.`,
];

describe("a paper that cites by numbers", () => {
  it.for([
    {
      what: "in brackets, in lists and in ranges",
      label: (number: number) => `[${number}]`,
      text: [
        "Lakes remember [1]. Rivers do too [3]. Sand moves [2, 3].",
        "Water shapes the land [1–4]. Ice does not [4, 5].",
      ],
      expected: ["[3]", "[2, 3]", "[1–4]"],
    },
    {
      what: "in parentheses, beside a formula and a figure",
      label: (number: number) => `${number}.`,
      text: [
        "Lakes remember (1, 2). Rivers do too (3). We use Eq. (3) here.",
        "The flow is f (3) in Figure (3). Stones move (4, 5).",
      ],
      expected: ["(3)"],
    },
    {
      what: "with raised numbers, beside a power and a unit",
      label: (number: number) => `${number}.`,
      text: [
        "Lakes remember.^1,2^ Rivers do too.^3^ The basin has 12 km^3^ of water.",
        "Stones and ice change the land,^3–5^ and x^3^ grows.",
      ],
      expected: ["3", "3–5"],
    },
    {
      what: "with raised numbers, after a Japanese and a Thai word",
      label: (number: number) => `${number}.`,
      text: ["แม่น้ำ^3^ Stones move.^4,5^", "湖のデータセンター^3^。"],
      expected: ["3", "3"],
    },
  ])("finds the markers $what", ({ label, text, expected }) => {
    expect(markers([text, numbered(label)])).toEqual(expected);
  });

  it("leaves out the numbers of the affiliations", () => {
    expect(
      markers([
        [
          "Ada Marsh^1,3^, Ben Holt^2^, Cora Lind^3^",
          "^1^Department of Rivers",
          "Lakes remember.^1,2^ Rivers do too.^3^ Stones move.^4,5^",
        ],
        numbered((number) => `${number}.`),
      ]),
    ).toEqual(["3"]);
  });

  it("gives nothing when the text does not cite in a form that it knows", () => {
    expect(
      markers([
        ["Lakes remember. See Eq. (3)."],
        numbered((number) => `${number}.`),
      ]),
    ).toEqual([]);
  });

  it("reads the list of the chapter that has the reference", () => {
    const chapter = (word: string, reference: string) => [
      `${word} remember [1–20]. ${word} move [3].`,
      "References",
      ...Array.from({ length: 20 }, (_, at) =>
        at === 2
          ? `[3] ${reference}. 2014.`
          : `[${at + 1}] Lind C. A work on ${word}. 2009.`,
      ),
    ];
    const found = mentions([
      chapter("Lakes", "Frost D. Sand in small streams"),
      chapter("Rivers", `Marsh A, Holt B. ${TITLE}`),
    ]);
    expect(found.map(({ pageIndex, marker }) => [pageIndex, marker])).toEqual([
      [1, "[1–20]"],
      [1, "[3]"],
    ]);
  });
});

describe("a paper that cites by author and year", () => {
  const list = (...references: string[]) => [
    "References",
    "Lind, C. (2009). Lakes and their memory.",
    ...references,
  ];
  const TWO_AUTHORS = list(`Marsh, A., & Holt, B. (2014). ${TITLE}.`);

  it("finds the names in the text and in parentheses", () => {
    expect(
      markers([
        [
          "Marsh and Holt (2014) read rivers. Rivers are old (Lind, 2009; Marsh & Holt, 2014).",
          "Later work (Marsh & Holt, 2012, 2014) agrees. Marsh (2014) wrote alone.",
          "Marsh and Lind (2014) and Marsh and Holt (2015) are other works.",
        ],
        TWO_AUTHORS,
      ]),
    ).toEqual([
      "Marsh and Holt (2014",
      "Marsh & Holt, 2014",
      "Marsh & Holt, 2012, 2014",
    ]);
  });

  it.for([
    {
      what: "three authors or more as et al.",
      text: "Rivers are old (Türk et al., 2014). Türk (2014) wrote alone.",
      reference: `T ̈urk, A., Holt, B., & Lind, C. (2014). ${TITLE}.`,
      item: work(2014, "Türk", "Holt", "Lind"),
      expected: ["Türk et al., 2014"],
    },
    {
      what: "the letter of the year",
      text: "Old (Marsh & Holt, 2014a). New (Marsh & Holt, 2014b). Both (Marsh & Holt, 2014a, b).",
      reference: `Marsh, A., & Holt, B. (2014b). ${TITLE}.`,
      item: RIVERS,
      expected: ["Marsh & Holt, 2014b", "Marsh & Holt, 2014a, b"],
    },
    {
      what: "the year that the list prints and not that of the item",
      text: "Rivers are old (Marsh & Holt, 2013).",
      reference: `Marsh, A., & Holt, B. (2013). ${TITLE}.`,
      item: RIVERS,
      expected: ["Marsh & Holt, 2013"],
    },
  ])("reads $what", ({ text, reference, item, expected }) => {
    expect(markers([[text], list(reference)], item)).toEqual(expected);
  });

  const cjkWork = (year: number, ...names: string[]): CitableItem => ({
    ...work(year),
    creators: names.map((name) => {
      const [lastName = "", firstName = ""] = name.split(" ");
      return { lastName, firstName };
    }),
  });

  it.for([
    {
      what: "a Chinese author with two names",
      text: "张三 (2020) 提出。河流很老 (张三, 2020)。",
      list: ["参考文献", `[1] 张三. ${TITLE}[J]. 地理学报, 2020, 75(1): 1-9.`],
      item: cjkWork(2020, "张 三"),
      expected: ["张三 (2020", "张三, 2020"],
    },
    {
      what: "a Chinese author with one name, right after prose",
      text: "根据张三 (2020) 的研究,这与张三(2020)一致。",
      list: ["参考文献:", `张 三. ${TITLE}[J]. 地理学报, 2020, 75(1): 1-9.`],
      item: cjkWork(2020, "张三"),
      expected: ["张三 (2020", "张三(2020"],
    },
    {
      what: "a Chinese author with 等",
      text: "张三等 (2020) 提出。张三(2020)是另一篇。",
      list: [
        "参考文献",
        `张三,李四,王五,等. ${TITLE}[J]. 地理学报, 2020: 1-9.`,
      ],
      item: cjkWork(2020, "张 三", "李 四", "王 五", "赵 六"),
      expected: ["张三等 (2020"],
    },
    {
      what: "two Chinese authors",
      text: "张三和李四 (2020) 提出。河流很老 (张三,李四,2020)。",
      list: ["参考文献", `张三,李四. ${TITLE}[J]. 地理学报, 2020: 1-9.`],
      item: cjkWork(2020, "张 三", "李 四"),
      expected: ["张三和李四 (2020", "张三,李四,2020"],
    },
    {
      what: "Traditional Chinese with wide parentheses",
      text: "張三（2020）指出河流很老。",
      list: ["參考文獻", `張三（2020）。${TITLE}。地理學報，75，1-9。`],
      item: cjkWork(2020, "張 三"),
      expected: ["張三（2020"],
    },
    {
      what: "a Japanese author by the family name",
      text: "報告によると田中ら (2019) は述べた。田中・鈴木(2018)は別である。",
      list: [
        "引用文献",
        `田中太郎,鈴木次郎,佐藤花子(2019) ${TITLE}. 地理学評論, 92, 1-9.`,
      ],
      item: cjkWork(2019, "田中 太郎", "鈴木 次郎", "佐藤 花子"),
      expected: ["田中ら (2019"],
    },
    {
      what: "a Korean author",
      text: "김철수 (2021)는 보았다. 강은 오래되었다(김철수, 2021).",
      list: ["참고문헌", `김철수 (2021). ${TITLE}. 지리학회지, 56, 1-9.`],
      item: cjkWork(2021, "김 철수"),
      expected: ["김철수 (2021", "김철수, 2021"],
    },
    {
      what: "two Korean authors",
      text: "김철수와 이영희(2021)는 보았다. 김철수ㆍ이영희(2021)도 있다.",
      list: [
        "참고문헌",
        `김철수, 이영희 (2021). ${TITLE}. 지리학회지, 56, 1-9.`,
      ],
      item: cjkWork(2021, "김 철수", "이 영희"),
      expected: ["김철수와 이영희(2021", "김철수ㆍ이영희(2021"],
    },
    {
      what: "a Korean author with 외",
      text: "김철수 외 (2021)는 보았다. 강은 오래되었다(김철수 외 2인, 2021).",
      list: ["참고문헌", `김철수, 이영희, 박민 (2021). ${TITLE}. 지리학회지.`],
      item: cjkWork(2021, "김 철수", "이 영희", "박 민"),
      expected: ["김철수 외 (2021", "김철수 외 2인, 2021"],
    },
    {
      what: "a Latin name that touches Chinese and Japanese",
      text: "根据Marsh和Holt(2014)的研究。報告によるとMarshとHolt(2014)は述べた。",
      list: [
        "参考文献",
        `Marsh A, Holt B. ${TITLE}[J]. Rivers, 2014, 12: 1-9.`,
      ],
      item: RIVERS,
      expected: ["Marsh和Holt(2014", "MarshとHolt(2014"],
    },
  ])("finds $what", ({ text, list: printed, item, expected }) => {
    expect(markers([[text, ...printed]], item)).toEqual(expected);
  });

  it.for([
    {
      what: "a kana letter with another mark",
      text: "がとう(2020)は述べた。",
      reference: `かとう花(2020) ${TITLE}.`,
      item: cjkWork(2020, "かとう 花"),
    },
    {
      what: "a longer name",
      text: "王林芳(2020)提出。森林(2020)很老。",
      reference: `林芳. ${TITLE}[J]. 地理学报, 2020: 1-9.`,
      item: cjkWork(2020, "林 芳"),
    },
    {
      what: "the last author of another reference",
      text: "张三和李四(2020)提出。河流很老(张三,李四,2020)。",
      reference: `李四. ${TITLE}[J]. 地理学报, 2020: 1-9.`,
      item: cjkWork(2020, "李 四"),
    },
    {
      what: "a name and a year in prose",
      text: "李四,2020年生于北京。李四2020年去过湖边。",
      reference: `李四. ${TITLE}[J]. 地理学报, 2020: 1-9.`,
      item: cjkWork(2020, "李 四"),
    },
    {
      what: "another reference that starts with the name and the year",
      text: "河流很老。",
      reference: `김철수 (2020). ${TITLE}. 지리학회지, 56, 1-9.`,
      item: cjkWork(2020, "김 철수"),
    },
  ])("does not take $what for the author", ({ text, reference, item }) => {
    const others = [
      "王林芳. 沙与小河[J]. 地理学报, 2020: 10-19.",
      "张三,李四. 会动的石头[J]. 地理学报, 2020: 20-29.",
      "김철수 (2020). 호수의 기억. 지리학회지, 56, 10-19.",
    ];
    expect(markers([[text], ["参考文献", reference, ...others]], item)).toEqual(
      [],
    );
  });

  it("gives nothing when two references have the same short form", () => {
    expect(
      markers(
        [
          ["Rivers are old (Marsh et al., 2014)."],
          list(
            "Marsh, A., Frost, D., & Osei, F. (2014). Sand in small streams.",
            `Marsh, A., Holt, B., & Lind, C. (2014). ${TITLE}.`,
          ),
        ],
        work(2014, "Marsh", "Holt", "Lind"),
      ),
    ).toEqual([]);
  });
});

describe("the text of a mention", () => {
  const sentences = (...text: (readonly string[])[]) =>
    mentions([...text, numbered((number) => `[${number}]`)]).map(
      ({ text: sentence }) => sentence,
    );
  const OTHERS = "Others are here [1, 2, 4, 5].";

  it.for([
    {
      what: "a short form, an initial and a decimal",
      text: ["Lakes rest. Lind et al. and J. Frost saw 3.5 m in Fig. 3 [3]."],
      expected: "Lind et al. and J. Frost saw 3.5 m in Fig. 3 [3].",
    },
    {
      what: "a marker after the full stop",
      text: ["Lakes rest. Rivers move. [3] Ice melts."],
      expected: "Rivers move. [3]",
    },
    {
      what: "a heading",
      text: ["Introduction¶", "Rivers move [3]. Ice melts."],
      expected: "Rivers move [3].",
    },
    {
      what: "a quotation before its marker",
      text: ["Lakes rest. “Rivers move the land.” [3, p. 50]. Ice melts."],
      expected: "“Rivers move the land.” [3, p. 50].",
    },
    {
      what: "Chinese",
      text: ["湖泊保存记忆。河流也保存记忆[3]。冰会融化。"],
      expected: "河流也保存记忆[3]。",
    },
  ])("is the sentence, with $what", ({ text, expected }) => {
    expect(sentences([OTHERS, ...text])).toEqual([expected]);
  });

  it("goes on over a page end, and stops before a new paragraph there", () => {
    expect(
      sentences(
        [OTHERS, "Lakes rest. Rivers move"],
        ["the land [3]. Ice melts."],
      ),
    ).toEqual(["Rivers move the land [3]."]);
    expect(
      sentences([OTHERS, "A map of all lakes"], ["Rivers move the land [3]."]),
    ).toEqual(["Rivers move the land [3]."]);
  });

  it("stops at a page end after a caption in small type", () => {
    expect(
      sentences(
        [OTHERS, "Lakes rest. Rivers move¶", "~Fig. 1 Sand [3]"],
        ["the land. Ice melts."],
      ),
    ).toEqual(["Fig. 1 Sand [3]"]);
  });

  it.for([
    {
      what: "words of the margin",
      pages: [
        ["Lakes rest. Rivers move", "~semantic memory", "~model"],
        ["the land [3]. Ice melts."],
      ],
      expected: "Rivers move semantic memory model the land [3].",
    },
    {
      what: "a note with a full stop",
      pages: [
        ["Lakes rest. Rivers [3] move because", "~2 See the list of lakes."],
        ["of the rain. Ice melts."],
      ],
      expected: "Rivers [3] move because 2 See the list of lakes. of the rain.",
    },
  ])(
    "goes on over a page end with $what in the middle of the sentence",
    ({ pages: [first = [], ...rest], expected }) => {
      expect(sentences([OTHERS, ...first], ...rest)).toEqual([expected]);
    },
  );

  it("keeps the part around the marker of a long sentence", () => {
    const [text] = sentences([
      OTHERS,
      `${"rivers and ".repeat(60)}lakes [3] ${"and more ".repeat(60)}end.`,
    ]);
    expect(text!.length).toBeLessThanOrEqual(302);
    expect(text).toMatch(/^…(?:rivers|and) .*lakes \[3\] and more .*…$/u);
  });

  it("tells which part of its page it shows, without the marks of a cut", () => {
    const cut = `Lakes rest. ${"Rivers and ".repeat(60)}lakes [3] ${"and more ".repeat(60)}end.`;
    const list = numbered((number) => `[${number}]`);
    const [long] = mentions([[OTHERS, cut], list]);
    expect(long!.shownInBody).toBe(long!.text.slice(1, -1));

    const [overEnd] = mentions([
      [OTHERS, "Lakes rest. Rivers move"],
      ["the land [3]. Ice melts."],
      list,
    ]);
    expect(overEnd!.shownInBody).toBe("the land [3].");
  });

  it("gives the place of the marker in the body of its page", () => {
    const found = mentions([
      [OTHERS],
      ["Rivers move the land [3]."],
      numbered((number) => `[${number}]`),
    ]);
    expect(found).toMatchObject([{ pageIndex: 1, inBody: "[3]" }]);
  });
});

it("tells most where it cites the reference with the fewest others", () => {
  const paper = paperText(
    pagesPrinted(
      [
        "River work has a long history in many lands [1–5].",
        "Table 3 Marsh [3] Yes Yes No",
        "In a long study of rivers, Marsh and Holt [3] saw that sand keeps time.",
      ],
      numbered((number) => `[${number}]`),
    ),
  );
  const start = paper.text.indexOf(TITLE) - paper.pageStarts[1]!;
  const reference = { pageIndex: 1, start, end: start + TITLE.length };
  expect(tellingMention(mentionsOf(paper, reference, RIVERS))?.text).toContain(
    "sand keeps time",
  );
});

it("tells about a paper with a sentence in Thai, not with the cell of a table", () => {
  const printed = pagesPrinted(
    ["Table 1 Lakes [1, 2].", "Marsh [3] Yes.", "แม่น้ำเก็บความทรงจำของแผ่นดิน [3]"],
    numbered((number) => `[${number}]`),
  );
  const paper = paperText(printed);
  const start = paper.text.indexOf(TITLE) - paper.pageStarts[1]!;
  const reference = { pageIndex: 1, start, end: start + TITLE.length };
  expect(tellingMention(mentionsOf(paper, reference, RIVERS))?.text).toContain(
    "แม่น้ำ",
  );
});
