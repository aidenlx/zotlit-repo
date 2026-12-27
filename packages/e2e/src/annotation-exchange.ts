type Rect = readonly [number, number, number, number];

export const EXCHANGE_PDFS_ENV = "ZOTLIT_EXCHANGE_PDFS";

export type PagePoint = readonly [pageIndex: number, x: number, y: number];

export interface ExchangeSample {
  readonly pdf: string;
  readonly language: "English" | "Chinese" | "Japanese" | "Korean";
  readonly passage:
    | "two columns"
    | "two pages"
    | "formula"
    | "hyphenated break"
    | "vertical text";
  readonly from: PagePoint;
  readonly to: PagePoint;
}

interface LineRects {
  readonly ours: readonly Rect[];
  readonly theirs: readonly Rect[];
}

const holdsCentre = (outer: Rect, inner: Rect): boolean => {
  const x = (inner[0] + inner[2]) / 2;
  const y = (inner[1] + inner[3]) / 2;
  return x >= outer[0] && x <= outer[2] && y >= outer[1] && y <= outer[3];
};

const bounds = (rects: readonly Rect[]): Rect => [
  Math.min(...rects.map((rect) => rect[0])),
  Math.min(...rects.map((rect) => rect[1])),
  Math.max(...rects.map((rect) => rect[2])),
  Math.max(...rects.map((rect) => rect[3])),
];

export function rectDifferenceInPoints(
  ours: readonly Rect[],
  theirs: readonly Rect[],
): number {
  let lines: LineRects[] = ours.map((rect) => ({ ours: [rect], theirs: [] }));
  for (const rect of theirs) {
    const [touched, others] = [true, false].map((wanted) =>
      lines.filter(
        (line) =>
          line.ours.some(
            (other) => holdsCentre(other, rect) || holdsCentre(rect, other),
          ) === wanted,
      ),
    ) as [LineRects[], LineRects[]];
    lines = [
      ...others,
      {
        ours: touched.flatMap((line) => line.ours),
        theirs: [...touched.flatMap((line) => line.theirs), rect],
      },
    ];
  }
  return Math.max(
    0,
    ...lines.map((line) => {
      if (line.ours.length === 0 || line.theirs.length === 0)
        return Number.POSITIVE_INFINITY;
      const theirBounds = bounds(line.theirs);
      return Math.max(
        ...bounds(line.ours).map((side, at) =>
          Math.abs(side - theirBounds[at]!),
        ),
      );
    }),
  );
}

const FIXTURE_PDF = "ioannidis-2005/ioannidis-2005.pdf";

export const FIXTURE_SAMPLES: readonly ExchangeSample[] = [
  {
    pdf: FIXTURE_PDF,
    language: "English",
    passage: "formula",
    from: [1, 50.4, 189.9],
    to: [1, 190.9, 167.9],
  },
  {
    pdf: FIXTURE_PDF,
    language: "English",
    passage: "two columns",
    from: [1, 46.9, 57.9],
    to: [1, 331.1, 630.0],
  },
  {
    pdf: FIXTURE_PDF,
    language: "English",
    passage: "two pages",
    from: [1, 396.9, 162.0],
    to: [2, 182.8, 723.0],
  },
  {
    pdf: FIXTURE_PDF,
    language: "English",
    passage: "hyphenated break",
    from: [2, 224.7, 712.0],
    to: [2, 339.0, 701.0],
  },
];

/** PDFs of the zotlit-models catalog. Their licenses differ, so the repo holds only the SHA-256 and the points. */
export const CATALOG_SAMPLES: readonly ExchangeSample[] = [
  {
    pdf: "000a521b07987c03e805f54d4e19f6adb4cc7fee86e1b07e68c3649c758e7129",
    language: "English",
    passage: "formula",
    from: [3, 64.1, 228.0],
    to: [3, 287.0, 228.0],
  },
  {
    pdf: "019e3f4c5c06d5b936ea897c6b27c3724406153702ee9d169cb5f0dcbbd698d9",
    language: "English",
    passage: "formula",
    from: [4, 326.3, 737.9],
    to: [4, 546.0, 737.9],
  },
  {
    pdf: "000a521b07987c03e805f54d4e19f6adb4cc7fee86e1b07e68c3649c758e7129",
    language: "English",
    passage: "two pages",
    from: [3, 330.3, 48.0],
    to: [4, 271.0, 732.0],
  },
  {
    pdf: "04db325f9531bc0075c55e13a25e7aaf556410614c79effbc23bd8989c595909",
    language: "English",
    passage: "two pages",
    from: [2, 307.5, 86.2],
    to: [3, 328.0, 731.2],
  },
  {
    pdf: "019e3f4c5c06d5b936ea897c6b27c3724406153702ee9d169cb5f0dcbbd698d9",
    language: "English",
    passage: "two columns",
    from: [1, 90.0, 52.0],
    to: [1, 537.0, 737.5],
  },
  {
    pdf: "04db325f9531bc0075c55e13a25e7aaf556410614c79effbc23bd8989c595909",
    language: "English",
    passage: "two columns",
    from: [3, 62.4, 366.8],
    to: [3, 489.8, 702.8],
  },
  {
    pdf: "0470fe9a6da94492ce4de877999b4090b6b8a5002337daca6af1bbecf1216ef3",
    language: "English",
    passage: "hyphenated break",
    from: [5, 174.0, 382.3],
    to: [5, 162.1, 371.2],
  },
  {
    pdf: "039bb69f5da56c8a9f21a2aefe9c235658eff6ebe3a592e95f61e254b7893d3a",
    language: "English",
    passage: "hyphenated break",
    from: [1, 167.1, 314.2],
    to: [1, 168.5, 301.8],
  },
  {
    pdf: "4281507df565a05a69d184ad12ee5f0b4b952a159c67dd036fa3369db8e0fc89",
    language: "Chinese",
    passage: "formula",
    from: [3, 70.4, 580.7],
    to: [3, 257.8, 581.3],
  },
  {
    pdf: "2301e2088602e11487c1fefe7f4994e15b5d180182f8445bd6ff6be9ce368d09",
    language: "Chinese",
    passage: "formula",
    from: [2, 100.7, 641.0],
    to: [2, 295.5, 640.6],
  },
  {
    pdf: "d032ea1c6d4ce598846afb8e61480ec3ea691d4321000fafe9fcc7b59c9a6ddd",
    language: "Chinese",
    passage: "hyphenated break",
    from: [2, 249.6, 248.8],
    to: [2, 169.0, 235.7],
  },
  {
    pdf: "cfb08cbaf730625f466761c2f7c44ea11e330bbacd2e2849e8b8786c20d31eb9",
    language: "Chinese",
    passage: "hyphenated break",
    from: [2, 194.7, 336.5],
    to: [2, 156.4, 321.0],
  },
  {
    pdf: "4281507df565a05a69d184ad12ee5f0b4b952a159c67dd036fa3369db8e0fc89",
    language: "Chinese",
    passage: "two pages",
    from: [2, 339.9, 60.0],
    to: [3, 252.7, 706.7],
  },
  {
    pdf: "d032ea1c6d4ce598846afb8e61480ec3ea691d4321000fafe9fcc7b59c9a6ddd",
    language: "Chinese",
    passage: "two pages",
    from: [1, 353.5, 199.3],
    to: [2, 282.8, 754.6],
  },
  {
    pdf: "2301e2088602e11487c1fefe7f4994e15b5d180182f8445bd6ff6be9ce368d09",
    language: "Chinese",
    passage: "two columns",
    from: [3, 115.0, 78.5],
    to: [3, 530.0, 754.6],
  },
  {
    pdf: "4281507df565a05a69d184ad12ee5f0b4b952a159c67dd036fa3369db8e0fc89",
    language: "Chinese",
    passage: "two columns",
    from: [3, 102.4, 61.1],
    to: [3, 512.2, 722.4],
  },
  {
    pdf: "710d384e67097e2a34b09e598b07a09ac9cebbe1c9d23d5918f7348fcd0b616a",
    language: "Japanese",
    passage: "formula",
    from: [2, 73.3, 552.1],
    to: [2, 276.4, 552.1],
  },
  {
    pdf: "68a97b1248399f619b7d2fa5b67d10102023380c86e0886b56b97fb834d1f995",
    language: "Japanese",
    passage: "formula",
    from: [4, 321.3, 292.4],
    to: [4, 520.6, 292.4],
  },
  {
    pdf: "710d384e67097e2a34b09e598b07a09ac9cebbe1c9d23d5918f7348fcd0b616a",
    language: "Japanese",
    passage: "hyphenated break",
    from: [3, 165.9, 664.1],
    to: [3, 172.6, 650.0],
  },
  {
    pdf: "a440c3683b455ab7b80135110c3ed875154bb286701afe0eea4d986e25492f97",
    language: "Japanese",
    passage: "hyphenated break",
    from: [2, 445.5, 258.1],
    to: [2, 442.9, 243.9],
  },
  {
    pdf: "710d384e67097e2a34b09e598b07a09ac9cebbe1c9d23d5918f7348fcd0b616a",
    language: "Japanese",
    passage: "two columns",
    from: [2, 100.9, 76.0],
    to: [2, 494.9, 762.0],
  },
  {
    pdf: "68a97b1248399f619b7d2fa5b67d10102023380c86e0886b56b97fb834d1f995",
    language: "Japanese",
    passage: "two columns",
    from: [3, 100.9, 53.3],
    to: [3, 495.0, 722.9],
  },
  {
    pdf: "710d384e67097e2a34b09e598b07a09ac9cebbe1c9d23d5918f7348fcd0b616a",
    language: "Japanese",
    passage: "two pages",
    from: [1, 325.2, 188.0],
    to: [2, 262.8, 762.6],
  },
  {
    pdf: "68a97b1248399f619b7d2fa5b67d10102023380c86e0886b56b97fb834d1f995",
    language: "Japanese",
    passage: "two pages",
    from: [2, 353.2, 53.3],
    to: [3, 162.0, 722.9],
  },
  {
    pdf: "01ac08ecb1e10512b466cae69c487a2f9babf9c61cbfd45169f3460a1d1bab01",
    language: "Korean",
    passage: "formula",
    from: [4, 60.8, 369.6],
    to: [4, 276.6, 369.6],
  },
  {
    pdf: "0ae4f2b5855a43b4e325b850ef5aa89552db531a697685062639fca7de9b7ed9",
    language: "Korean",
    passage: "formula",
    from: [3, 55.6, 174.6],
    to: [3, 275.9, 174.6],
  },
  {
    pdf: "0ae4f2b5855a43b4e325b850ef5aa89552db531a697685062639fca7de9b7ed9",
    language: "Korean",
    passage: "two pages",
    from: [3, 185.6, 467.3],
    to: [4, 158.1, 687.8],
  },
  {
    pdf: "01ac08ecb1e10512b466cae69c487a2f9babf9c61cbfd45169f3460a1d1bab01",
    language: "Korean",
    passage: "two pages",
    from: [1, 337.8, 84.6],
    to: [2, 258.3, 699.6],
  },
  {
    pdf: "01ac08ecb1e10512b466cae69c487a2f9babf9c61cbfd45169f3460a1d1bab01",
    language: "Korean",
    passage: "two columns",
    from: [1, 80.2, 69.6],
    to: [1, 511.5, 699.6],
  },
  {
    pdf: "0ae4f2b5855a43b4e325b850ef5aa89552db531a697685062639fca7de9b7ed9",
    language: "Korean",
    passage: "two columns",
    from: [2, 74.6, 70.1],
    to: [2, 532.8, 714.6],
  },
  {
    pdf: "07232f5665cc8ad0e777bd9ce8dc0b14c3eca4e3ff9961c307855f02553a4634",
    language: "Korean",
    passage: "hyphenated break",
    from: [4, 413.7, 656.1],
    to: [4, 422.8, 641.1],
  },
  {
    pdf: "01ac08ecb1e10512b466cae69c487a2f9babf9c61cbfd45169f3460a1d1bab01",
    language: "Korean",
    passage: "hyphenated break",
    from: [1, 427.8, 288.1],
    to: [1, 423.7, 276.1],
  },
  {
    pdf: "7faa57a7b69e21b9372fbb1038b8b5b8155a9339a7c30321b785f0cfedbceb48",
    language: "Japanese",
    passage: "vertical text",
    from: [3, 357.4, 298.9],
    to: [3, 339.4, 285.2],
  },
  {
    pdf: "5ef970bb76a36c43e50ee59605d5a8dd914187aeeefac76fe34ad834655fd634",
    language: "Japanese",
    passage: "vertical text",
    from: [5, 357.4, 303.4],
    to: [5, 339.4, 294.3],
  },
  {
    pdf: "5ecbb6fe9c8a5d138f143fdb528b01fb7a9e7a0e8036eddc8ab66acb50627442",
    language: "Japanese",
    passage: "vertical text",
    from: [6, 357.6, 289.7],
    to: [6, 339.6, 285.1],
  },
];
