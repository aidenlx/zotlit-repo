import type { StructuredChar } from "#chars.ts";
import { expect, it } from "vitest";

import type { PdfSpan } from "./page-run.ts";
import { sentenceAt, sentencesAround } from "./sentence.ts";

/** A line that Zotero's line rule starts in the middle of a printed row. */
interface RestOfRow {
  readonly text: string;
  readonly column: number;
  readonly rise: number;
}

function charsOf(...lines: (string | RestOfRow)[]): StructuredChar[] {
  let row = -1;
  return lines.flatMap((line) => {
    if (typeof line === "string") row++;
    const {
      text,
      column: firstColumn,
      rise,
    } = typeof line === "string" ? { text: line, column: 0, rise: 0 } : line;
    const printed = Array.from(text.replace("¶", ""));
    const y = 700 - row * 10 + rise;
    const columns = printed.flatMap((c, column) => (c === " " ? [] : [column]));
    return columns.map((column, at): StructuredChar => {
      const isLast = at === columns.length - 1;
      const c = printed[column]!;
      const x = (firstColumn + column) * 5;
      const rect = [x, y, x + 5, y + 8] as const;
      return {
        c,
        u: c,
        rect,
        inlineRect: rect,
        offset: at,
        fontSize: 8,
        fontName: "Times",
        baseline: y,
        rotation: 0,
        clipped: false,
        spaceAfter: printed[column + 1] === " ",
        lineBreakAfter: isLast,
        paragraphBreakAfter: isLast && text.endsWith("¶"),
        ignorable: isLast && c === "-",
      };
    });
  });
}

const lettersOf = (chars: readonly StructuredChar[]) =>
  chars.map(({ c }) => c).join("");

function spanAt(...args: Parameters<typeof sentenceAt>) {
  const picked = sentenceAt(...args);
  return picked === null || typeof picked === "string" ? picked : picked.runs;
}

function picked(chars: StructuredChar[], word: string) {
  const index = lettersOf(chars).indexOf(word);
  const span = spanAt(0, index, (page) => (page === 0 ? chars : null));
  if (span === null || typeof span === "string") return span;
  const [{ start, end }] = span;
  return lettersOf(chars.slice(start, end));
}

it("joins across a page past aligned table cells and their wrapped lines", () => {
  const pages = [
    charsOf("We discuss"),
    charsOf(
      "Climate           global warming¶",
      "                  or heat¶",
      "Youth             young people¶",
      "                  or students¶",
      "relationships between concepts.",
      "The results follow.",
    ),
  ];
  const read = (page: number) => pages[page] ?? null;
  expect(spanAt(1, 0, read)).toBe("table");
  expect(spanAt(0, 0, read)).toEqual(
    placeOf(pages, ["We discuss", "relationships between concepts."]),
  );
});

it("joins past a table title and group labels between rows", () => {
  const table = charsOf(
    "Table 1 Clinical outcomes",
    "Group           Rate",
    "Control         0.12",
    "Complications",
    "Grade I         0.18",
    "Grade II        0.07¶",
    "perioperative morbidity.",
  ).map((char) =>
    char.baseline === 700 ? { ...char, fontName: "Times-Bold" } : char,
  );
  const pages = [charsOf("We found no increase in"), table];
  expect(spanAt(1, table.length - 1, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["We found no increase in", "perioperative morbidity."]),
  );
});

it("declines a partial heading after a numbered stop", () => {
  expect(
    picked(charsOf("3. Data analysis and interpretation¶"), "analysis"),
  ).toBe("interrupted");
});

it("joins past a caption whose bold label changes face before the end of a word", () => {
  const figure = charsOf(
    "Figure 1 Experimental treat-",
    "ments. The two groups are shown.¶",
    "and survival was measured.",
  ).map((char) =>
    char.baseline === 700
      ? { ...char, fontName: "Times-Bold", fontSize: 9 }
      : char,
  );
  const pages = [charsOf("Samples were collected"), figure];
  const expected = placeOf(pages, [
    "Samples were collected",
    "and survival was measured.",
  ]);
  for (const { pageIndex, start } of expected)
    expect(spanAt(pageIndex, start, (page) => pages[page] ?? null)).toEqual(
      expected,
    );
});

it("joins past multiple sentences in one figure caption", () => {
  const pages = [
    charsOf(
      "Design of¶",
      "Figure 1. Timeline of key advances.",
      "Data retrieved from references.¶",
    ),
    charsOf("nanomaterials and devices."),
  ];
  expect(spanAt(1, 0, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["Design of", "nanomaterials and devices."]),
  );
});

it("skips a second footer fragment on the same baseline", () => {
  const pages = [
    [
      ...charsOf("Earlier findings.", "Other studies.", "The design of"),
      ...shifted("Journal                  Publisher¶", -48),
      ...shifted("         Article (3 of 47)¶", -48),
    ],
    charsOf("nanomaterials matters."),
  ];
  expect(spanAt(1, 0, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["The design of", "nanomaterials matters."]),
  );
});

it("leaves a centered final row with the aligned numeric column", () => {
  const chars = charsOf(
    "First row             0.293 0.068",
    "Next item             0.046 0.011",
    "   Last               0.078 0.018",
    "根据表中结果可知，项目有效。",
  );
  expect(picked(chars, "结果")).toBe("根据表中结果可知，项目有效。");
});

it("keeps a wrapped figure number at the end of a claim", () => {
  const chars = charsOf(
    "The steps are outlined in",
    "Figure 2. We repeat them.",
  );
  expect(picked(chars, "steps")).toBe("ThestepsareoutlinedinFigure2.");
});

it("keeps full column lines together on a page dominated by small labels", () => {
  const chars = charsOf(
    "A¶",
    "B¶",
    "C¶",
    "D¶",
    "The study uses",
    "the method of Li,¶",
    "along with others.",
  ).map((char) => (char.baseline >= 670 ? { ...char, fontSize: 6 } : char));
  expect(picked(chars, "method")).toBe(
    "ThestudyusesthemethodofLi,alongwithothers.",
  );
});

it("keeps a count grouped in thousands in the sentence reporting it", () => {
  const chars = charsOf(
    "The procedure succeeded. A total of 1 462 209 reads",
    "were generated.",
  );
  expect(picked(chars, "reads")).toBe("Atotalof1462209readsweregenerated.");
});

it("declines a hidden stop before a mixed-case symbol", () => {
  const chars = charsOf("We tested water. nifH sequences varied.");
  expect(picked(chars, "water")).toBe("interrupted");
});

it("leaves the wrapped keywords above the first body column", () => {
  const chars = charsOf(
    "Key words: structure and interaction¶",
    "analysis; review¶",
    "蛋白质是最基本的分子之一。",
  );
  expect(picked(chars, "分子")).toBe("蛋白质是最基本的分子之一。");
});

it("keeps both groups in a comparison before a capitalized name", () => {
  const chars = charsOf("The ratio fell (p<0.05 vs. LPS alone). It recovered.");
  expect(picked(chars, "ratio")).toBe("Theratiofell(p<0.05vs.LPSalone).");
});

it("keeps an attached paragraph number with the Chinese claim", () => {
  const chars = charsOf(
    "已有相关研究。¶",
    "3.在人才领域,倾向较为突出。研究表明。",
  );
  expect(picked(chars, "人才")).toBe("3.在人才领域,倾向较为突出。");
});

it("keeps initials inside a parenthesized list of numbered citations", () => {
  const chars = charsOf(
    "已有研究(杨等[1],D. Tsegaye 等[2],Turner 等[3])给出解释。",
  );
  expect(picked(chars, "Turner")).toBe(
    "已有研究(杨等[1],D.Tsegaye等[2],Turner等[3])给出解释。",
  );
});

it("leaves stacked short indented headings above the paragraph", () => {
  const chars = charsOf(
    "本文讨论了文化产业的发展。¶",
    "   二、理论基础",
    "   (一)文献综述",
    "   文化与旅游在多个层面交融。",
  );
  expect(picked(chars, "交融")).toBe("文化与旅游在多个层面交融。");
});

it("keeps a place name after a false paragraph break in the same column", () => {
  const chars = charsOf(
    "Several countries reported declines,",
    "most severely in¶",
    "Hong Kong at -6.54%. Growth resumed.",
  );
  expect(picked(chars, "Hong")).toBe(
    "Severalcountriesreporteddeclines,mostseverelyinHongKongat-6.54%.",
  );
});

it("ends a cited claim even without a space before the next one", () => {
  const chars = charsOf("Trade rose (Lee et al., 2020).In Asia it fell.");
  expect(picked(chars, "Asia")).toBe("InAsiaitfell.");
});

it("separates a Chinese date from the previous claim", () => {
  const chars = charsOf("规模扩大。20 世纪初开始种植。");
  expect(picked(chars, "规模")).toBe("规模扩大。");
  expect(picked(chars, "种植")).toBe("20世纪初开始种植。");
});

it("keeps a Chinese title with the claim it opens after a full stop", () => {
  for (const chars of [
    charsOf("内容有所调整。《新大纲》强调听力。"),
    charsOf("内容有所调整。¶", "《新大纲》强调听力。"),
  ]) {
    expect(picked(chars, "调整")).toBe("内容有所调整。");
    expect(picked(chars, "听力")).toBe("《新大纲》强调听力。");
  }
});

it("starts a new claim at a count of documents after a Chinese full stop", () => {
  for (const end of ["。", "。[1]"]) {
    const chars = charsOf(`要求有所变化${end}3部文件均有说明。`);
    expect(picked(chars, "变化")).toBe(`要求有所变化${end}`);
    expect(picked(chars, "文件")).toBe("3部文件均有说明。");
  }
});

it("keeps a spaced reference range with the claim it cites", () => {
  const chars = charsOf("已有研究。[ 1-4]结论如下。");
  expect(picked(chars, "研究")).toBe("已有研究。[1-4]");
  expect(picked(chars, "结论")).toBe("结论如下。");
});

it("declines a claim that starts with a bracketed abstract label", () => {
  const chars = charsOf("评估减振效果。[方法]建立振动控制方程。");
  expect(picked(chars, "建立")).toBe("interrupted");
});

it("starts the claim below a numbered section and subsection", () => {
  const chars = charsOf(
    "文章介绍研究方法。¶",
    "2 研究现状",
    "2.1 LLM 情感分析¶",
    "LLM 可用于分析搜索引擎中的文本。",
  ).map((char) => (char.baseline === 690 ? { ...char, fontSize: 10 } : char));
  expect(picked(chars, "引擎")).toBe("LLM可用于分析搜索引擎中的文本。");
});

it("separates claims beginning with a Chinese count or year range", () => {
  const chars = charsOf(
    "支出达38.5 亿元。21 个省发放补助。[10]启动银龄计划。2018-2020 年招募教师。",
  );
  expect(picked(chars, "支出")).toBe("支出达38.5亿元。");
  expect(picked(chars, "补助")).toBe("21个省发放补助。[10]");
  expect(picked(chars, "银龄")).toBe("启动银龄计划。");
  expect(picked(chars, "招募")).toBe("2018-2020年招募教师。");
});

it("keeps the reference before a Chinese date with its claim", () => {
  const chars = charsOf("规模扩大。[13]20 世纪初开始种植。");
  expect(picked(chars, "规模")).toBe("规模扩大。[13]");
  expect(picked(chars, "种植")).toBe("20世纪初开始种植。");
});

it("keeps a page number inside a year and page citation", () => {
  const chars = charsOf("Play is voluntary (2001, p. 6). Rules follow.");
  expect(picked(chars, "voluntary")).toBe("Playisvoluntary(2001,p.6).");
});

it("keeps a wrapped decimal amount in a Chinese paragraph", () => {
  const chars = charsOf(
    "表 1 显示,在学总规模由",
    "4002.00 万人增至 4846.00 万人。¶",
  );
  expect(picked(chars, "增至")).toBe(
    "表1显示,在学总规模由4002.00万人增至4846.00万人。",
  );
});

it("keeps the sentence above a numbered heading", () => {
  const chars = charsOf(
    "The results are plausible.¶",
    "3. Research Questions¶",
    "What changed?",
  );
  expect(picked(chars, "plausible")).toBe("Theresultsareplausible.");
});

it("keeps a year at the start of a wrapped line in the paragraph", () => {
  const chars = charsOf(
    "背景如下。据教育部¶",
    "2023 年统计数据。¶",
    "结果相同。",
  );
  expect(picked(chars, "教育部")).toBe("据教育部2023年统计数据。");
});

it("keeps an approval number inside its wrapped parenthesis", () => {
  const chars = charsOf("遵循伦理委员会规定(编号:¶", "TMUaMEC2021012)。");
  expect(picked(chars, "伦理")).toBe(
    "遵循伦理委员会规定(编号:TMUaMEC2021012)。",
  );
});

it("keeps both treatments in a comparison with a wrapped p value", () => {
  const chars = charsOf(
    "Compared to controls, both treatments",
    "prednisone (HR: 0.73; p = 0.12) and",
    "methylprednisolone (HR: 0.88; p =",
    "0.61) were not statistically significant.",
  );
  expect(picked(chars, "statistically")).toBe(
    "Comparedtocontrols,bothtreatmentsprednisone(HR:0.73;p=0.12)andmethylprednisolone(HR:0.88;p=0.61)werenotstatisticallysignificant.",
  );
});

it("starts the first paragraph below the keywords", () => {
  const chars = charsOf(
    "[Key words] Atrial fibrillation Immune cells¶",
    "心房颤动最常见。",
  );
  expect(picked(chars, "最常见")).toBe("心房颤动最常见。");
});

it("keeps raised references after a stop with the cited sentence", () => {
  const chars = charsOf("They reported interactions.15 16 Results varied.").map(
    (char) =>
      /\d/u.test(char.c) ? { ...char, baseline: 703, fontSize: 5 } : char,
  );
  expect(picked(chars, "interactions")).toBe("Theyreportedinteractions.1516");
  expect(picked(chars, "Results")).toBe("Resultsvaried.");
});

it("includes a bracketed reference list after a stop", () => {
  const chars = charsOf("Mortality fell.[2, 4–7] Results varied.");
  expect(picked(chars, "fell")).toBe("Mortalityfell.[2,4–7]");
});

it("keeps an author-year group with its claim", () => {
  const chars = charsOf(
    "Ice melted (Marsh et al. 2021, Baum 2023). Water rose.",
  );
  expect(picked(chars, "melted")).toBe("Icemelted(Marshetal.2021,Baum2023).");
});

it("ends a figure reference at the last panel letter", () => {
  const chars = charsOf("See Fig. 4A~D, E. We expected more.");
  expect(picked(chars, "expected")).toBe("Weexpectedmore.");
});

function shifted(text: string, distance: number) {
  return charsOf(text).map((char) => ({
    ...char,
    baseline: char.baseline + distance,
    rect: [
      char.rect[0],
      char.rect[1] + distance,
      char.rect[2],
      char.rect[3] + distance,
    ] as const,
  }));
}

it("declines a lower-case continuation beside a stop on the previous page", () => {
  const pages = [
    charsOf("Other results."),
    charsOf("much higher than expected."),
  ];
  const read = (page: number) => pages[page] ?? null;
  expect(spanAt(1, 0, read)).toBe("interrupted");
  expect(spanAt(0, 0, read)).toBe("interrupted");
});

it("joins under a small title and footer extracted together before the body", () => {
  const pages = [
    charsOf("我们研究"),
    [
      ...[
        ...shifted("期刊与作者¶", 29),
        ...shifted("Journal and authors¶", 19),
        ...shifted("Volume 4¶", 9),
        ...shifted("·74· Publisher¶", -500),
      ].map((char) => ({ ...char, fontSize: 6 })),
      ...charsOf(
        "反馈的差异。",
        "第二段。",
        "第三段。",
        "第四段。",
        "第五段。",
      ),
    ],
  ];
  const expected = placeOf(pages, ["我们研究", "反馈的差异。"]);
  for (const { pageIndex, start } of expected)
    expect(spanAt(pageIndex, start, (page) => pages[page] ?? null)).toEqual(
      expected,
    );
});

it("keeps a wrapped abstract above a footer extracted before a change of script", () => {
  const pages = [
    charsOf("The method preserves"),
    [
      ...charsOf("the bonds between", "the fragments.¶"),
      ...shifted("Publisher¶", -500).map((char) => ({ ...char, fontSize: 6 })),
      ...charsOf("蛋白质是", "生命体内", "的分子。").map((char) => ({
        ...char,
        fontName: "Song",
        baseline: char.baseline - 40,
      })),
    ],
  ];
  expect(spanAt(0, 0, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, [
      "The method preserves",
      "the bonds between the fragments.",
    ]),
  );
});

it("recognizes a repeated body-size running head when its folio changes", () => {
  const pages = [
    charsOf("Journal 12¶", "We found"),
    charsOf("Journal 13¶", "two groups.", "The study continued."),
  ];
  const expected = placeOf(pages, ["We found", "two groups."]);
  for (const { pageIndex, start } of expected)
    expect(spanAt(pageIndex, start, (page) => pages[page] ?? null)).toEqual(
      expected,
    );
});

it("uses the body on both pages when the extractor puts the head and foot together", () => {
  const pages = [
    [
      ...charsOf(
        "Prior work agreed.",
        "Other work has shown similar results.",
        "The rate rose",
      ),
      ...shifted("A¶", 92),
      ...shifted("Figure 1. Trends.¶", 55),
      ...shifted("Studies et al.¶", 120),
    ],
    [
      ...shifted("Research team¶", 25),
      ...shifted("Publisher and terms¶", -80),
      ...shifted("49¶", 48),
      ...charsOf("sharply in the final month.", "The next trial followed."),
    ],
  ];
  const expected = placeOf(pages, [
    "The rate rose",
    "sharply in the final month.",
  ]);
  for (const { pageIndex, start } of expected)
    expect(spanAt(pageIndex, start, (page) => pages[page] ?? null)).toEqual(
      expected,
    );
});

it("joins the main column past a running head and a smaller sidebar", () => {
  const body = charsOf(
    "                        Previous work focused on the brain.",
    "                        Recent studies show changes in¶",
  ).map((char) => ({ ...char, fontSize: 10 }));
  const pages = [
    [
      ...body,
      ...shifted(
        "Biology of the cell and its environment in recent studies¶",
        40,
      ),
      ...charsOf(
        "Competing interests¶",
        "No conflicts.¶",
        "Abbreviations¶",
        "RT, room temp.¶",
      ),
    ],
    charsOf("metabolism and growth.").map((char) => ({
      ...char,
      fontSize: 10,
    })),
  ];
  const expected = placeOf(pages, [
    "Recent studies show changes in",
    "metabolism and growth.",
  ]);
  for (const { pageIndex, start } of expected)
    expect(spanAt(pageIndex, start, (page) => pages[page] ?? null)).toEqual(
      expected,
    );
});

it("keeps a short line ending in a small citation in its own column", () => {
  const chars = charsOf(
    "劳动产生了美，但是使工人变",
    "成畸形。”[2]p49",
    "                  另一栏的内容与左边的引文无关，单独排印。",
    "                  这一栏也有多行连续的正文内容，接着讨论。",
  ).map((char) =>
    char.baseline === 690 && char.offset >= 5 ? { ...char, fontSize: 5 } : char,
  );
  expect(picked(chars, "劳动")).toBe("interrupted");
});

it("declines a continuation when the previous page ends in smaller type", () => {
  const pages = [
    charsOf("Abbreviations: RT, room temperature;"),
    charsOf("homeostasis and metabolism.").map((char) => ({
      ...char,
      fontSize: 10,
    })),
  ];
  const read = (page: number) => pages[page] ?? null;
  expect(spanAt(0, 0, read)).toBe("interrupted");
  expect(spanAt(1, 0, read)).toBe("interrupted");
});

it("joins a Chinese word across a bottom folio extracted first", () => {
  const pages = [
    charsOf("研究覆盖了全部学¶"),
    [...shifted("3¶", -20), ...charsOf("校。", "结果如下。")],
  ];
  expect(spanAt(1, 1, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["研究覆盖了全部学", "校。"]),
  );
});

it("keeps the body line nearest a folio across a change in leading", () => {
  const pages = [
    [
      ...shifted("127¶", -14),
      ...shifted("上文结束。", 35),
      ...shifted("研究表明，短视", 18),
      ...charsOf("频用"),
    ],
    charsOf("户的习惯影响使用频率。"),
  ];
  expect(spanAt(1, 0, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["研究表明，短视频用", "户的习惯影响使用频率。"]),
  );
});

it("declines a page break before a detached citation", () => {
  const pages = [charsOf("适用范围受限。"), charsOf("[13]其核心变量有限。")];
  const read = (page: number) => pages[page] ?? null;
  expect(spanAt(1, 5, read)).toBe("interrupted");
  expect(spanAt(0, 0, read)).toBe("interrupted");
});

it("keeps a wrapped software version with the Chinese sentence", () => {
  const chars = charsOf("后文将采用¶", "CiteSpace6.4.R1 软件分析。").map(
    (char) =>
      char.baseline === 690 ? { ...char, fontSize: 8.00000000001 } : char,
  );
  expect(picked(chars, "后文")).toBe("后文将采用CiteSpace6.4.R1软件分析。");
});

it("skips Chinese sources below a count that continues on the next page", () => {
  const first = charsOf(
    "数据如下。",
    "支付能力极差达22¶",
    "1 数据来源于统计局。",
    "2 数据来源于年鉴。",
  ).map((char) => (char.baseline < 690 ? { ...char, fontSize: 6 } : char));
  const pages = [first, charsOf("个月。")];
  expect(spanAt(1, 0, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["支付能力极差达22", "个月。"]),
  );
});

it("skips the full footnote when joining an unfinished sentence", () => {
  const first = charsOf(
    "Languages evolve.",
    "The communities were isolated from¶",
    "1In the following we¶",
    "list the bibliography.¶",
  ).map((char) => (char.baseline < 690 ? { ...char, fontSize: 6 } : char));
  const pages = [first, charsOf("each other.")];
  expect(spanAt(1, 0, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["The communities were isolated from", "each other."]),
  );
});

it("keeps a two-line opening paragraph above a gap in the body", () => {
  const pages = [
    charsOf("尽可能扩"),
    [
      ...charsOf("大数据的应用范围。¶", "下文介绍许可。¶"),
      ...shifted("总之，确保数据来源", -30),
      ...shifted("清晰。", -40),
    ],
  ];
  expect(spanAt(0, 0, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["尽可能扩", "大数据的应用范围。"]),
  );
});

it("joins past two footer lines extracted before the body", () => {
  const footer = charsOf("Author name", "Journal              386¶").map(
    (char) => ({ ...char, fontSize: 6 }),
  );
  const pages = [
    charsOf("This has been studied"),
    [
      ...footer,
      ...shifted("in psychology.", 28),
      ...shifted("More follows.", 14),
    ],
  ];
  expect(spanAt(0, 0, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["This has been studied", "in psychology."]),
  );
});

it("keeps the first line under a split running head", () => {
  const pages = [
    charsOf("短视频用"),
    [
      ...shifted("Journal            Vol 1¶", 12),
      ...charsOf("户的习惯影响使用频率。"),
      ...shifted("研究继续。", -20),
      ...shifted("结论如下。", -39),
    ],
  ];
  expect(
    spanAt(
      1,
      lettersOf(pages[1]!).indexOf("户"),
      (page) => pages[page] ?? null,
    ),
  ).toEqual(placeOf(pages, ["短视频用", "户的习惯影响使用频率。"]));
});

it("joins over a page past a running head extracted last", () => {
  const pages = [
    [
      ...charsOf("样本充足。", "在分析中使用"),
      ...shifted("作者 期刊名称 1613¶", 34),
    ],
    charsOf("相关系数。"),
  ];
  expect(spanAt(1, 0, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["在分析中使用", "相关系数。"]),
  );
});

it("leaves the journal banner out even when the footer comes first", () => {
  const chars = [
    ...shifted("Journal of medicine¶", -500),
    ...shifted("Open access¶", 24),
    ...charsOf("where treatment varies.", "Results follow."),
  ];
  expect(picked(chars, "treatment")).toBe("wheretreatmentvaries.");
  expect(picked(chars, "Journal")).toBe("interrupted");
});

it("keeps the last line of an evenly spaced page", () => {
  const chars = [
    ...shifted("Study methods", 60),
    ...shifted("Figure 2. Annual rainfall.", 30),
    ...charsOf("The rivers freeze in winter."),
  ];
  expect(picked(chars, "rivers")).toBe("Theriversfreezeinwinter.");
});

it("keeps prose across a figure reference at a line break", () => {
  const chars = charsOf(
    "As shown in",
    "Figure 5(c), the run-",
    "ning time fell. Ice melts.",
  );
  expect(picked(chars, "shown")).toBe(
    "AsshowninFigure5(c),therun-ningtimefell.",
  );
});

it("ends a sentence after etc. or a variable but keeps an author's initials", () => {
  const chars = charsOf(
    "We tracked ice, snow, etc. A. Marsh measured R. Ice melts.",
  ).map((char) => (char.c === "R" ? { ...char, fontName: "Math" } : char));
  expect(picked(chars, "Marsh")).toBe("A.MarshmeasuredR.");
});

it("separates claims after a final acronym", () => {
  const chars = charsOf("They practised in ED. No exclusions applied.");
  expect(picked(chars, "practised")).toBe("TheypractisedinED.");
  expect(picked(chars, "exclusions")).toBe("Noexclusionsapplied.");
  const cells = charsOf(
    "Cells appear in PB. LPS induces secretion in LN. In vivo this changes.",
  );
  expect(picked(cells, "appear")).toBe("CellsappearinPB.");
  expect(picked(cells, "induces")).toBe("LPSinducessecretioninLN.");
  expect(picked(cells, "vivo")).toBe("Invivothischanges.");
});

it("separates a Chinese question from its answer without a space", () => {
  const chars = charsOf("故乡在哪里?那个岛屿是故乡。");
  expect(picked(chars, "哪里")).toBe("故乡在哪里?");
  expect(picked(chars, "岛屿")).toBe("那个岛屿是故乡。");
});

it("declines a citation boundary even when the page locator wraps", () => {
  for (const chars of [
    charsOf("冰块。[1]75 关亚凤。"),
    charsOf("冰块。", "[2]1 关亚凤。"),
    charsOf("“冰块。”[3]4 关亚凤。"),
  ]) {
    expect(picked(chars, "冰块")).toBe("interrupted");
    expect(picked(chars, "关亚凤")).toBe("interrupted");
  }
});

it("declines terms and dependent clauses after a display", () => {
  const chars = charsOf(
    "∑",
    "mn>mn−1>···m1>0",
    "H = max(a, b)",
    "where max is pixel-wise.",
  );
  expect(picked(chars, "mn")).toBe("formula");
  expect(picked(chars, "pixel")).toBe("formula");
});

it("declines a hidden break before a Greek symbol", () => {
  const chars = charsOf("Check the chain. φ-nodes select a value.");
  expect(picked(chars, "chain")).toBe("interrupted");
  expect(picked(chars, "nodes")).toBe("interrupted");
});

it("keeps a reference and a raised note inside their clause", () => {
  const chars = charsOf(
    "See Ref. [26]. See Ref. [56, 59, 66] 15 and the web [70]. We recall.",
  );
  expect(picked(chars, "26")).toBe("SeeRef.[26].");
  expect(picked(chars, "web")).toBe("SeeRef.[56,59,66]15andtheweb[70].");
});

it("declines a break before a quotation's parenthetical source", () => {
  const chars = charsOf("Animals can be bred. (DeMello, 2012: 67–68)");
  expect(picked(chars, "bred")).toBe("interrupted");
  expect(picked(chars, "DeMello")).toBe("interrupted");
});

it("declines a break inside a list of cited names", () => {
  const chars = charsOf(
    "Vendors include AMD’s 3DNow! [22], and ARM’s Neon [2].",
  );
  expect(picked(chars, "AMD")).toBe("interrupted");
  expect(picked(chars, "Neon")).toBe("interrupted");
});

it("separates an interrupted column from figure labels and a caption", () => {
  const chars = charsOf(
    "The groups fall¶",
    "(a) (b) (c)¶",
    "Figure 1: Sites.¶",
    "into two categories.",
  );
  expect(picked(chars, "groups")).toBe("interrupted");
  expect(picked(chars, "categories")).toBe("interrupted");
});

it("starts the Chinese paragraph after its section heading", () => {
  expect(
    picked(charsOf("二、社区建设的现实困境¶", "从民办高校的实践看。"), "实践"),
  ).toBe("从民办高校的实践看。");
});

it("ends a list introduction before the first bullet", () => {
  const chars = charsOf("The conditions are:¶", "• Water freezes.");
  expect(picked(chars, "conditions")).toBe("Theconditionsare:");
  expect(picked(chars, "Water")).toBe("Waterfreezes.");
});

it("keeps an attached footnote number and its note out of unfinished prose", () => {
  const chars = charsOf(
    "The first case is express-¶",
    "14We thank the reviewers.¶",
    "9",
  );
  expect(picked(chars, "case")).toBe("Thefirstcaseisexpress-");
});

it("declines an unfinished definition that leads into a display", () => {
  expect(
    picked(charsOf("The heatmaps are¶", "H = max(a, b)"), "heatmaps"),
  ).toBe("formula");
});

it("declines a mathematical series split inside a spaced ellipsis", () => {
  expect(
    picked(
      charsOf("Consider the last arguments x, y, . . . , z."),
      "arguments",
    ),
  ).toBe("formula");
});

it("keeps prose between a display equation and numeric rows", () => {
  const chars = charsOf(
    "Figure 2. Annual rainfall patterns.",
    "velocity = v + u",
    "The rivers freeze in winter.¶",
    "λ 0.1 0.5 1.0",
    "AP 6 7 8",
  );
  expect(picked(chars, "rivers")).toBe("Theriversfreezeinwinter.");
});

it("joins the same sentence from either page past a footnote, folio, head and caption", () => {
  const pages = [
    [
      ...charsOf("Ice melts. Marsh et al. found sedi-¶", "1 A note.¶"),
      ...shifted("42", -40),
    ],
    [
      ...shifted("River Studies 43¶", 30),
      ...charsOf("Figure 2. The lake.¶", "ment in a lake. Ice forms."),
    ],
  ];
  const read = (page: number) => pages[page] ?? null;
  const expected = placeOf(pages, [
    "Marsh et al. found sedi-",
    "ment in a lake.",
  ]);
  for (const { pageIndex, start } of expected)
    expect(spanAt(pageIndex, start, read)).toEqual(expected);
  expect(
    spanAt(0, expected[0].start, (page) => (page === 0 ? pages[0]! : null)),
  ).toEqual([expected[0]]);
});

it("follows a sentence into the next column but declines an ambiguous page break", () => {
  const left = charsOf("This is the last line of");
  const right = charsOf("the first column. Methods").map((char) => ({
    ...char,
    rect: [char.rect[0] + 300, 700, char.rect[2] + 300, 708] as const,
  }));
  const pages = [[...left, ...right], charsOf("The results follow.")];
  const read = (page: number) => pages[page] ?? null;
  expect(spanAt(0, left.length, read)).toEqual(
    placeOf(pages, ["This is the last line of the first column."]),
  );
  expect(spanAt(0, pages[0]!.length - 1, read)).toBe("interrupted");
  expect(spanAt(1, 0, read)).toBe("interrupted");
});

it("keeps a percentage with the clause on the previous page from either side", () => {
  const pages = [charsOf("The rate rose by"), charsOf("8.3% in a year.")];
  const expected = placeOf(pages, ["The rate rose by", "8.3% in a year."]);
  for (const { pageIndex, start } of expected)
    expect(spanAt(pageIndex, start, (page) => pages[page] ?? null)).toEqual(
      expected,
    );
});

it("keeps Chinese punctuation when the next page continues an unfinished sentence", () => {
  const pages = [
    charsOf("风停了。我们发现"),
    charsOf("湖水结冰了。雪融化了。"),
  ];
  expect(spanAt(1, 1, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["我们发现", "湖水结冰了。"]),
  );
});

function placeOf(
  pages: readonly (readonly StructuredChar[])[],
  words: readonly string[],
): PdfSpan {
  const [first, ...more] = words.map((part, pageIndex) => {
    const letters = part.replaceAll(" ", "");
    const start = lettersOf(pages[pageIndex]!).indexOf(letters);
    return { pageIndex, start, end: start + letters.length };
  });
  return [first!, ...more];
}

it.for([
  {
    what: "over a line end before a name",
    pages: [
      charsOf(
        "Lakes rest. Marsh et al. saw the",
        "Rhine delta in Fig. 3 at 3.5 m. Ice melts.",
      ),
    ],
    words: ["delta"],
    marked: ["Marsh et al. saw the Rhine delta in Fig. 3 at 3.5 m."],
  },
  {
    what: "from the sentence of its first word to that of its last one",
    pages: [charsOf("Ice melts. A river dries. A lake dries. Hills rest.")],
    words: ["river dries. A lake"],
    marked: ["A river dries. A lake dries."],
  },
  {
    what: "on each side of a page end",
    pages: [
      charsOf("Lakes rest. The delta grows where"),
      charsOf("the river leaves its sand. Ice melts."),
    ],
    words: ["grows where", "the river"],
    marked: ["The delta grows where", "the river leaves its sand."],
  },
  {
    what: "without the running head and the running foot",
    pages: [
      charsOf("River Studies 7¶", "leaves its sand where", "it meets¶", "12"),
    ],
    words: ["sand"],
    marked: ["leaves its sand where it meets"],
  },
  {
    what: "over the raised and lowered characters of a formula",
    pages: [
      charsOf(
        "Ice melts. The rate k¶",
        { text: "B¶", column: 21, rise: -3 },
        { text: "T of a lake grows. Hills rest.", column: 22, rise: 0 },
      ),
    ],
    words: ["rate"],
    marked: ["The rate kBT of a lake grows."],
  },
  {
    what: "not at all when the text around it is very long",
    pages: [charsOf(`See the river, ${"a hill, ".repeat(120)}the lake.`)],
    words: ["river"],
    marked: ["river"],
  },
])("widens a place to its sentence: $what", ({ pages, words, marked }) => {
  const passage = sentencesAround(placeOf(pages, words), (at) => pages[at]!);
  expect(
    passage.map(({ pageIndex, start, end }) =>
      lettersOf(pages[pageIndex]!.slice(start, end)),
    ),
  ).toEqual(marked.map((text) => text.replaceAll(" ", "")));
});

it("keeps the last aligned row past a stop and skips both halves of the running head", () => {
  const pages = [
    [...charsOf("首行句子。", "第二句开始"), ...shifted("结束。接下", -30)],
    [
      ...shifted("                  42¶", 30),
      ...shifted("作者姓名¶", 30),
      ...charsOf("来的结果。", "研究发现。"),
    ],
  ];
  const expected = placeOf(pages, ["接下", "来的结果。"]);
  for (const { pageIndex, start } of expected)
    expect(spanAt(pageIndex, start, (page) => pages[page] ?? null)).toEqual(
      expected,
    );
});

it("skips a letter-spaced caption printed above the last sentence", () => {
  const pages = [
    [
      ...charsOf(
        "Other studies.",
        "Earlier results.",
        "More work.",
        "We found",
      ),
      ...shifted("F I G U R E 3 Study population", 35),
      ...shifted("and subgroups¶", 25),
      ...shifted("Journal¶", 90),
    ],
    charsOf("two groups."),
  ];
  expect(spanAt(1, 0, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["We found", "two groups."]),
  );
});

it("leaves the list under a keyword label in another face on the previous page", () => {
  const pages = [
    [
      ...charsOf("观察结束。"),
      ...shifted("关键词¶", -10).map((c) => ({ ...c, fontName: "Bold" })),
      ...shifted("社会、环境", -20),
    ],
    charsOf("这是正文。"),
  ];
  expect(spanAt(1, 0, (page) => pages[page] ?? null)).toEqual([
    { pageIndex: 1, start: 0, end: 5 },
  ]);
});

it("declines a sentence starting in a citation split across blocks", () => {
  const chars = charsOf(
    "已有多项研究(e.g.,¶",
    "Smith, 2015; Lee,",
    "2017)指出这一点。",
  );
  expect(picked(chars, "Smith")).toBe("interrupted");
});

it("starts the paragraph below a bilingual caption in two faces", () => {
  const chars = charsOf(
    "图 5 识别结果¶",
    "Fig. 5 Identification results¶",
    "对比两图可知,结果吻合。",
  ).map((char) =>
    char.baseline === 690 ? { ...char, fontName: "Roman" } : char,
  );
  expect(picked(chars, "对比")).toBe("对比两图可知,结果吻合。");
});
