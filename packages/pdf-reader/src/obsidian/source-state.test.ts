import type { DocumentSource, ReaderLogRecord } from "#/core/index.ts";
import type {
  ReadStall,
  SavedSource,
  FirstPageLoad,
  SourceEvent,
  SourcePhase,
  SourceProgress,
  SourceStatus,
} from "#/obsidian/source-state.ts";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { SourceResolver } from "@zotlit/reader-api";

import {
  NAME_LIMIT,
  askResolver,
  loadTrace,
  parseSavedSource,
  parseSource,
  savedOfPhase,
  shownPhase,
  sourceStatus,
  sourceStep,
  sourceTitle,
} from "#/obsidian/source-state.ts";

const SAVED: SavedSource = {
  owner: "cloud",
  ownerName: "Cloud",
  key: "K1",
  name: "paper.pdf",
};
const { ownerName: _, ...UNNAMED } = SAVED;

const SOURCE: DocumentSource = {
  kind: "ranged",
  key: "K1",
  name: "paper.pdf",
  owner: "cloud",
  size: 8,
  read: async (_offset, length) => new Uint8Array(length),
};

const RESTORE = { restored: true, subpath: null };
const HERE = { restored: true, subpath: "#page=3" };

const STALLS: readonly ReadStall[] = [
  "failed",
  "gone",
  "refused",
  "changed",
  "stalled",
];

const PHASES: {
  readonly [K in SourcePhase["kind"]]: readonly Extract<
    SourcePhase,
    { readonly kind: K }
  >[];
} = {
  waiting: [
    { kind: "waiting", saved: SAVED, mount: RESTORE },
    { kind: "waiting", saved: UNNAMED, mount: RESTORE },
  ],
  resolving: [
    { kind: "resolving", saved: SAVED, mount: RESTORE },
    { kind: "resolving", saved: UNNAMED, mount: RESTORE },
  ],
  refused: [
    { kind: "refused", saved: SAVED, message: "Sign in to open this PDF." },
    { kind: "refused", saved: SAVED, message: null },
  ],
  unreadable: [{ kind: "unreadable" }],
  shown: STALLS.map((stall) => ({
    kind: "shown",
    source: SOURCE,
    stall,
    from: null,
  })),
};

describe("sourceStatus", () => {
  it("shows a status in every phase but a shown source whose reads do not wait", () => {
    const silent = Object.values(PHASES)
      .flat()
      .filter((phase) => sourceStatus(phase) === null);
    expect(silent).toEqual([]);
    expect(
      sourceStatus({ kind: "shown", source: SOURCE, stall: null, from: null }),
    ).toBeNull();
  });

  it("names the plugin while the tab waits for it, and says what to do when it has no name", () => {
    expect(PHASES.waiting.map((phase) => sourceStatus(phase)?.text)).toEqual([
      { key: "pdf_reader_source_waiting_named", vars: { plugin: "Cloud" } },
      { key: "pdf_reader_source_waiting" },
    ]);
  });

  it("names no place while the owner looks for the file, as the owner's name is not where the file comes from", () => {
    expect(PHASES.resolving.map((phase) => sourceStatus(phase)?.text)).toEqual([
      { key: "pdf_reader_source_resolving" },
      { key: "pdf_reader_source_resolving" },
    ]);
  });

  it("names the place a load comes from with the bytes received, of the total when the owner knows it, and offers Stop until the first page is drawn", () => {
    const resolving: SourcePhase = {
      kind: "resolving",
      saved: SAVED,
      mount: RESTORE,
      progress: { from: "Cloud", received: 2_500_000, total: 13_000_000 },
    };
    const loading: SourcePhase = {
      kind: "shown",
      source: SOURCE,
      stall: null,
      from: null,
      beforeFirstPage: { reads: "device", received: 420_000, arrived: null },
    };
    const looks = [
      resolving,
      loading,
      {
        ...loading,
        beforeFirstPage: {
          reads: "network",
          from: "Cloud",
          received: 0,
        } as const,
      },
      { kind: "resolving", saved: SAVED, mount: RESTORE } as const,
    ].map((phase) => {
      const status = sourceStatus(phase);
      return status && [status.text, status.detail, status.stop];
    });
    expect(looks).toEqual([
      [
        { key: "pdf_reader_source_loading_from", vars: { source: "Cloud" } },
        {
          key: "pdf_reader_source_received_of",
          vars: { received: "2.50 MB", total: "13.00 MB" },
        },
        true,
      ],
      [
        { key: "pdf_reader_source_loading" },
        { key: "pdf_reader_source_received", vars: { received: "420 KB" } },
        true,
      ],
      [
        { key: "pdf_reader_source_connecting", vars: { source: "Cloud" } },
        null,
        true,
      ],
      [{ key: "pdf_reader_source_resolving" }, null, true],
    ]);
    expect(sourceStatus({ ...loading, stall: "failed" })?.stop).toBe(false);
  });

  it("names the connection while no byte of a load came, and the size of a whole download that has not come yet", () => {
    const resolving = (progress: SourceProgress): SourcePhase => ({
      kind: "resolving",
      saved: SAVED,
      mount: RESTORE,
      progress,
    });
    const shown = (beforeFirstPage: FirstPageLoad): SourcePhase =>
      shownPhase(SOURCE, beforeFirstPage);
    const looks = [
      resolving({ from: "Cloud", received: 0, total: null }),
      resolving({ from: "Cloud", received: 0, total: 13_000_000 }),
      shown({ reads: "network", from: "Cloud", received: 0 }),
      shown({ reads: "device", received: 0, arrived: null }),
    ].map((phase) => {
      const status = sourceStatus(phase);
      return status && [status.text, status.detail];
    });
    expect(looks).toEqual([
      [
        { key: "pdf_reader_source_connecting", vars: { source: "Cloud" } },
        null,
      ],
      [
        {
          key: "pdf_reader_source_downloading",
          vars: { source: "Cloud", size: "13.0 MB" },
        },
        null,
      ],
      [
        { key: "pdf_reader_source_connecting", vars: { source: "Cloud" } },
        null,
      ],
      [{ key: "pdf_reader_source_loading" }, null],
    ]);
  });

  it("offers Try again on a changed source only when an owner can give it again", () => {
    const { owner: _owner, ...unowned } = SOURCE;
    expect(
      [SOURCE, unowned].map(
        (source) =>
          sourceStatus({ kind: "shown", source, stall: "changed", from: null })
            ?.retry,
      ),
    ).toEqual([true, false]);
  });
});

const MESSAGES = Object.fromEntries(
  (["en", "zh-CN"] as const).map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../../../../messages/${locale}.json`, import.meta.url),
        "utf8",
      ),
    ) as Record<string, string>,
  ]),
);

function render(
  locale: "en" | "zh-CN",
  text: SourceStatus["text"] | null | undefined,
): string {
  if (!text) return "";
  if ("message" in text) return text.message;
  return Object.entries(text.vars ?? {}).reduce(
    (line, [name, value]) => line.replaceAll(`{${name}}`, value),
    MESSAGES[locale]![text.key]!,
  );
}

function tabLines(
  events: readonly SourceEvent[],
  locale: "en" | "zh-CN" = "en",
  saved: SavedSource = SAVED,
): string[] {
  const resolver: SourceResolver = {
    owner: "cloud",
    resolve: () => Promise.reject(new Error("unused")),
  };
  let phase: SourcePhase | null = null;
  return [{ kind: "pending", saved, subpath: null } as const, ...events].map(
    (event) => {
      const step = sourceStep(phase, event, () => resolver);
      if (step.kind === "show") phase = shownPhase(step.source, step.load);
      else if ("phase" in step) phase = step.phase;
      const status = sourceStatus(phase);
      return [render(locale, status?.text), render(locale, status?.detail)]
        .filter(Boolean)
        .join(" ");
    },
  );
}

const answered = (source: DocumentSource): SourceEvent => ({
  kind: "answered",
  answer: { kind: "source", source },
});

const WHOLE: DocumentSource = {
  kind: "whole",
  key: "K1",
  name: "paper.pdf",
  owner: "cloud",
  read: async () => new Uint8Array(8),
};

const progress = (
  received: number,
  total?: number,
  from = "Zotero storage",
): SourceEvent => ({
  kind: "progress",
  progress: { from, received, total: total ?? null },
});

const ON_DEVICE: SourceEvent = {
  kind: "progress",
  progress: { from: null, received: 0, total: null },
};

const received = (bytes: number): SourceEvent => ({ kind: "received", bytes });

function eventName(event: SourceEvent): string {
  switch (event.kind) {
    case "progress": {
      const { from, received, total } = event.progress;
      return `progress ${from ?? "-"} ${received}/${total ?? "-"}`;
    }
    case "received":
      return `received ${event.bytes}`;
    case "stalled":
      return `stalled ${event.stall ?? "-"}`;
    case "answered":
      return event.answer.kind === "source"
        ? `answered ${event.answer.source.kind ?? "whole"}`
        : "refused";
    default:
      return event.kind;
  }
}

const CLOUD = progress(0, undefined, "ZotLit Cloud");

const DOWNLOAD = [
  progress(0),
  progress(0, 1_500_000),
  progress(700_000, 1_500_000),
  progress(1_500_000, 1_500_000),
];

function tableOf(
  journeys: readonly (readonly [string, SourceEvent[], SavedSource?])[],
): string {
  return journeys
    .flatMap(([name, events, saved]) => {
      const [en, zh] = (["en", "zh-CN"] as const).map((locale) =>
        tabLines(events, locale, saved),
      );
      return ["pending", ...events.map(eventName)].map(
        (event, at) => `${name} | ${event} | ${en![at]} | ${zh![at]}`,
      );
    })
    .join("\n");
}

describe("the line of a tab that loads a PDF", () => {
  it("says where a whole download came from once all of it arrived, until page 1 is drawn", () => {
    expect([
      tabLines([...DOWNLOAD, answered(SOURCE)]).at(-1),
      tabLines([...DOWNLOAD, answered(WHOLE)]).at(-1),
    ]).toEqual([
      "Loading this PDF from Zotero storage… 1.50 MB of 1.50 MB",
      "Loading this PDF from Zotero storage… 1.50 MB of 1.50 MB",
    ]);
  });

  it("says Opening with no place until the owner asks a place for the file, then Connecting to that place until its answer, a refusal too", () => {
    expect(
      tableOf([
        [
          "refused",
          [
            CLOUD,
            {
              kind: "answered",
              answer: {
                kind: "refused",
                message:
                  "ZotLit Cloud does not hold the file of this attachment.",
              },
            },
          ],
          { ...SAVED, ownerName: "ZotLit" },
        ],
      ]),
    ).toMatchInlineSnapshot(`
      "refused | pending | Opening this PDF… | 正在打开此 PDF…
      refused | progress ZotLit Cloud 0/- | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      refused | refused | ZotLit Cloud does not hold the file of this attachment. | ZotLit Cloud does not hold the file of this attachment."
    `);
  });

  it("says Connecting to a ranged source only while its first read waits and no byte came", () => {
    expect(
      tableOf([
        [
          "ranged",
          [
            CLOUD,
            answered(SOURCE),
            received(222_000),
            received(1_000_000),
            { kind: "drawn" },
          ],
        ],
        [
          "ranged, a read fails",
          [CLOUD, answered(SOURCE), { kind: "stalled", stall: "failed" }],
        ],
        ["ranged, Stop", [CLOUD, answered(SOURCE), { kind: "closed" }]],
        [
          "ranged, no names",
          [ON_DEVICE, answered(SOURCE), received(222_000)],
          UNNAMED,
        ],
      ]),
    ).toMatchInlineSnapshot(`
      "ranged | pending | Opening this PDF… | 正在打开此 PDF…
      ranged | progress ZotLit Cloud 0/- | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged | answered ranged | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged | received 222000 | Loading this PDF from ZotLit Cloud… 222 KB received | 正在从 ZotLit Cloud 加载此 PDF… 已接收 222 KB
      ranged | received 1000000 | Loading this PDF from ZotLit Cloud… 1.22 MB received | 正在从 ZotLit Cloud 加载此 PDF… 已接收 1.22 MB
      ranged | drawn |  | 
      ranged, a read fails | pending | Opening this PDF… | 正在打开此 PDF…
      ranged, a read fails | progress ZotLit Cloud 0/- | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged, a read fails | answered ranged | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged, a read fails | stalled failed | Some pages could not be loaded. Check your internet connection and try again. | 部分页面无法加载。请检查网络连接，然后重试。
      ranged, Stop | pending | Opening this PDF… | 正在打开此 PDF…
      ranged, Stop | progress ZotLit Cloud 0/- | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged, Stop | answered ranged | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged, Stop | closed |  | 
      ranged, no names | pending | Opening this PDF… | 正在打开此 PDF…
      ranged, no names | progress - 0/- | Loading this PDF… | 正在加载此 PDF…
      ranged, no names | answered ranged | Loading this PDF… | 正在加载此 PDF…
      ranged, no names | received 222000 | Loading this PDF… 222 KB received | 正在加载此 PDF… 已接收 222 KB"
    `);
  });

  it("counts the bytes that the owner tells inside the reads of a ranged source, and names the place whose connection stopped, before and after page 1", () => {
    const arrived = (held: number): SourceEvent => ({
      kind: "progress",
      progress: { from: "ZotLit Cloud", received: held, total: null, held },
    });
    const stalled: SourceEvent = { kind: "stalled", stall: "stalled" };
    expect(
      tableOf([
        [
          "ranged, a long read",
          [
            CLOUD,
            answered(SOURCE),
            arrived(70_000),
            arrived(131_072),
            received(131_072),
            arrived(196_608),
            received(65_536),
            { kind: "drawn" },
          ],
        ],
        ["ranged, stops", [CLOUD, answered(SOURCE), arrived(70_000), stalled]],
        [
          "ranged, stops after page 1",
          [
            CLOUD,
            answered(SOURCE),
            received(65_536),
            { kind: "drawn" },
            stalled,
          ],
        ],
        [
          "ranged, stops, no names",
          [ON_DEVICE, answered(SOURCE), stalled],
          UNNAMED,
        ],
      ]),
    ).toMatchInlineSnapshot(`
      "ranged, a long read | pending | Opening this PDF… | 正在打开此 PDF…
      ranged, a long read | progress ZotLit Cloud 0/- | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged, a long read | answered ranged | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged, a long read | progress ZotLit Cloud 70000/- | Loading this PDF from ZotLit Cloud… 70 KB received | 正在从 ZotLit Cloud 加载此 PDF… 已接收 70 KB
      ranged, a long read | progress ZotLit Cloud 131072/- | Loading this PDF from ZotLit Cloud… 131 KB received | 正在从 ZotLit Cloud 加载此 PDF… 已接收 131 KB
      ranged, a long read | received 131072 | Loading this PDF from ZotLit Cloud… 131 KB received | 正在从 ZotLit Cloud 加载此 PDF… 已接收 131 KB
      ranged, a long read | progress ZotLit Cloud 196608/- | Loading this PDF from ZotLit Cloud… 197 KB received | 正在从 ZotLit Cloud 加载此 PDF… 已接收 197 KB
      ranged, a long read | received 65536 | Loading this PDF from ZotLit Cloud… 197 KB received | 正在从 ZotLit Cloud 加载此 PDF… 已接收 197 KB
      ranged, a long read | drawn |  | 
      ranged, stops | pending | Opening this PDF… | 正在打开此 PDF…
      ranged, stops | progress ZotLit Cloud 0/- | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged, stops | answered ranged | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged, stops | progress ZotLit Cloud 70000/- | Loading this PDF from ZotLit Cloud… 70 KB received | 正在从 ZotLit Cloud 加载此 PDF… 已接收 70 KB
      ranged, stops | stalled stalled | The connection to ZotLit Cloud stopped delivering this PDF. Try again. | 与 ZotLit Cloud 的连接已停止传输此 PDF。请重试。
      ranged, stops after page 1 | pending | Opening this PDF… | 正在打开此 PDF…
      ranged, stops after page 1 | progress ZotLit Cloud 0/- | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged, stops after page 1 | answered ranged | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      ranged, stops after page 1 | received 65536 | Loading this PDF from ZotLit Cloud… 66 KB received | 正在从 ZotLit Cloud 加载此 PDF… 已接收 66 KB
      ranged, stops after page 1 | drawn |  | 
      ranged, stops after page 1 | stalled stalled | The connection to ZotLit Cloud stopped delivering this PDF. Try again. | 与 ZotLit Cloud 的连接已停止传输此 PDF。请重试。
      ranged, stops, no names | pending | Opening this PDF… | 正在打开此 PDF…
      ranged, stops, no names | progress - 0/- | Loading this PDF… | 正在加载此 PDF…
      ranged, stops, no names | answered ranged | Loading this PDF… | 正在加载此 PDF…
      ranged, stops, no names | stalled stalled | The connection stopped delivering this PDF. Try again. | 连接已停止传输此 PDF。请重试。"
    `);
  });

  it("changes the count of a read at 50 KB/s each second, at every size up to the 20 MiB limit", () => {
    const lines: string[] = [];
    for (
      let received = 50_000;
      received <= 20 * 1024 * 1024;
      received += 50_000
    )
      lines.push(
        tabLines([
          CLOUD,
          answered(SOURCE),
          {
            kind: "progress",
            progress: {
              from: "ZotLit Cloud",
              received,
              total: null,
              held: received,
            },
          },
        ]).at(-1)!,
      );

    expect(lines.filter((line, at) => line === lines[at - 1])).toEqual([]);
  });

  it("never says Connecting while the bytes of the first reads are on the device: a whole download that arrived, a kept file, a stored part", () => {
    expect(
      tableOf([
        [
          "whole, stored copy",
          [...DOWNLOAD, answered(SOURCE), received(65_536), { kind: "drawn" }],
        ],
        ["whole, in memory", [...DOWNLOAD, answered(WHOLE), { kind: "drawn" }]],
        [
          "whole, a read fails",
          [...DOWNLOAD, answered(SOURCE), { kind: "stalled", stall: "failed" }],
        ],
        ["kept", [answered(SOURCE), received(65_536), { kind: "drawn" }]],
        [
          "partly stored, after ZotLit Cloud was asked",
          [CLOUD, ON_DEVICE, answered(SOURCE), received(65_536)],
        ],
        [
          "partly stored, a gap before page 1, a gap after",
          [
            answered(SOURCE),
            received(65_536),
            received(300_000),
            { kind: "drawn" },
            { kind: "stalled", stall: "failed" },
          ],
        ],
      ]),
    ).toMatchInlineSnapshot(`
      "whole, stored copy | pending | Opening this PDF… | 正在打开此 PDF…
      whole, stored copy | progress Zotero storage 0/- | Connecting to Zotero storage… | 正在连接 Zotero storage…
      whole, stored copy | progress Zotero storage 0/1500000 | Downloading this PDF (1.5 MB) from Zotero storage… | 正在从 Zotero storage 下载此 PDF（1.5 MB）…
      whole, stored copy | progress Zotero storage 700000/1500000 | Loading this PDF from Zotero storage… 700 KB of 1.50 MB | 正在从 Zotero storage 加载此 PDF… 700 KB / 1.50 MB
      whole, stored copy | progress Zotero storage 1500000/1500000 | Loading this PDF from Zotero storage… 1.50 MB of 1.50 MB | 正在从 Zotero storage 加载此 PDF… 1.50 MB / 1.50 MB
      whole, stored copy | answered ranged | Loading this PDF from Zotero storage… 1.50 MB of 1.50 MB | 正在从 Zotero storage 加载此 PDF… 1.50 MB / 1.50 MB
      whole, stored copy | received 65536 | Loading this PDF from Zotero storage… 1.50 MB of 1.50 MB | 正在从 Zotero storage 加载此 PDF… 1.50 MB / 1.50 MB
      whole, stored copy | drawn |  | 
      whole, in memory | pending | Opening this PDF… | 正在打开此 PDF…
      whole, in memory | progress Zotero storage 0/- | Connecting to Zotero storage… | 正在连接 Zotero storage…
      whole, in memory | progress Zotero storage 0/1500000 | Downloading this PDF (1.5 MB) from Zotero storage… | 正在从 Zotero storage 下载此 PDF（1.5 MB）…
      whole, in memory | progress Zotero storage 700000/1500000 | Loading this PDF from Zotero storage… 700 KB of 1.50 MB | 正在从 Zotero storage 加载此 PDF… 700 KB / 1.50 MB
      whole, in memory | progress Zotero storage 1500000/1500000 | Loading this PDF from Zotero storage… 1.50 MB of 1.50 MB | 正在从 Zotero storage 加载此 PDF… 1.50 MB / 1.50 MB
      whole, in memory | answered whole | Loading this PDF from Zotero storage… 1.50 MB of 1.50 MB | 正在从 Zotero storage 加载此 PDF… 1.50 MB / 1.50 MB
      whole, in memory | drawn |  | 
      whole, a read fails | pending | Opening this PDF… | 正在打开此 PDF…
      whole, a read fails | progress Zotero storage 0/- | Connecting to Zotero storage… | 正在连接 Zotero storage…
      whole, a read fails | progress Zotero storage 0/1500000 | Downloading this PDF (1.5 MB) from Zotero storage… | 正在从 Zotero storage 下载此 PDF（1.5 MB）…
      whole, a read fails | progress Zotero storage 700000/1500000 | Loading this PDF from Zotero storage… 700 KB of 1.50 MB | 正在从 Zotero storage 加载此 PDF… 700 KB / 1.50 MB
      whole, a read fails | progress Zotero storage 1500000/1500000 | Loading this PDF from Zotero storage… 1.50 MB of 1.50 MB | 正在从 Zotero storage 加载此 PDF… 1.50 MB / 1.50 MB
      whole, a read fails | answered ranged | Loading this PDF from Zotero storage… 1.50 MB of 1.50 MB | 正在从 Zotero storage 加载此 PDF… 1.50 MB / 1.50 MB
      whole, a read fails | stalled failed | Some pages could not be loaded. Check your internet connection and try again. | 部分页面无法加载。请检查网络连接，然后重试。
      kept | pending | Opening this PDF… | 正在打开此 PDF…
      kept | answered ranged | Loading this PDF… | 正在加载此 PDF…
      kept | received 65536 | Loading this PDF… 66 KB received | 正在加载此 PDF… 已接收 66 KB
      kept | drawn |  | 
      partly stored, after ZotLit Cloud was asked | pending | Opening this PDF… | 正在打开此 PDF…
      partly stored, after ZotLit Cloud was asked | progress ZotLit Cloud 0/- | Connecting to ZotLit Cloud… | 正在连接 ZotLit Cloud…
      partly stored, after ZotLit Cloud was asked | progress - 0/- | Loading this PDF… | 正在加载此 PDF…
      partly stored, after ZotLit Cloud was asked | answered ranged | Loading this PDF… | 正在加载此 PDF…
      partly stored, after ZotLit Cloud was asked | received 65536 | Loading this PDF… 66 KB received | 正在加载此 PDF… 已接收 66 KB
      partly stored, a gap before page 1, a gap after | pending | Opening this PDF… | 正在打开此 PDF…
      partly stored, a gap before page 1, a gap after | answered ranged | Loading this PDF… | 正在加载此 PDF…
      partly stored, a gap before page 1, a gap after | received 65536 | Loading this PDF… 66 KB received | 正在加载此 PDF… 已接收 66 KB
      partly stored, a gap before page 1, a gap after | received 300000 | Loading this PDF… 366 KB received | 正在加载此 PDF… 已接收 366 KB
      partly stored, a gap before page 1, a gap after | drawn |  | 
      partly stored, a gap before page 1, a gap after | stalled failed | Some pages could not be loaded. Check your internet connection and try again. | 部分页面无法加载。请检查网络连接，然后重试。"
    `);
  });
});

describe("parseSource", () => {
  it("reads no source from a value that is not one", () => {
    expect(
      [
        null,
        undefined,
        "paper.pdf",
        {},
        { key: "K1" },
        { key: "K1", name: "a.pdf" },
        { kind: "ranged", key: "K1", name: "a.pdf", read: () => {} },
        { kind: "ranged", key: "K1", name: "a.pdf", size: -1, read: () => {} },
        { kind: "other", key: "K1", name: "a.pdf", read: () => {} },
      ].map((value) => parseSource(value, "cloud")),
    ).toEqual(Array(9).fill(null));
  });

  it("gives the resolver's owner to its answer, cuts a long name, and reads through the answer", async () => {
    const answer = {
      kind: "whole",
      key: "K1",
      name: "x".repeat(10_000),
      ownerName: "Cloud",
      bytes: new Uint8Array([1, 2]),
      read(this: { readonly bytes: Uint8Array }) {
        return Promise.resolve(this.bytes);
      },
    };
    const source = parseSource(answer, "cloud");
    expect(source).toMatchObject({
      kind: "whole",
      key: "K1",
      owner: "cloud",
      ownerName: "Cloud",
    });
    expect(Array.from(source?.name ?? "")).toHaveLength(NAME_LIMIT);
    expect(
      source?.kind === "whole"
        ? await source.read(new AbortController().signal)
        : null,
    ).toEqual(new Uint8Array([1, 2]));
  });
});

describe("parseSavedSource", () => {
  it("reads owner, its name, key and name, and cuts a long name", () => {
    expect(parseSavedSource({ source: SAVED })).toEqual(SAVED);
    expect(parseSavedSource({ source: { owner: 1, key: "K1" } })).toBeNull();
    const long = parseSavedSource({
      source: { ...UNNAMED, name: "y".repeat(1_000) },
    });
    expect(long?.name).toHaveLength(NAME_LIMIT);
    expect(long).not.toHaveProperty("ownerName");
  });

  it("drops an owner name it cannot read and keeps the rest, and reads no source from a state that is no object", () => {
    expect(
      [5, "", null].map((ownerName) =>
        parseSavedSource({ source: { ...SAVED, ownerName, extra: true } }),
      ),
    ).toEqual(Array(3).fill(UNNAMED));
    expect(
      [
        null,
        "state",
        { source: "paper.pdf" },
        { source: { ...SAVED, key: "" } },
      ].map(parseSavedSource),
    ).toEqual(Array(4).fill(null));
  });
});

describe("askResolver", () => {
  const records: ReaderLogRecord[] = [];
  const ask = (resolve: (key: string) => unknown) =>
    askResolver({ owner: "cloud", resolve: resolve as never }, SAVED, {
      signal: new AbortController().signal,
      log: (record) => records.push(record),
    });

  it("reads a throw, a rejection and an answer that is no source as a refusal", async () => {
    expect(
      await Promise.all([
        ask(() => {
          throw new Error("boom");
        }),
        ask(() => Promise.reject(new Error("TypeError: Failed to fetch"))),
        ask(() =>
          Promise.reject(
            Object.assign(new Error("x"), {
              reason: "signed-out",
              message: "Sign in to open this PDF.",
            }),
          ),
        ),
        ask(async () => null),
        ask(() => undefined),
      ]),
    ).toEqual([
      { kind: "refused", message: null },
      { kind: "refused", message: null },
      { kind: "refused", message: "Sign in to open this PDF." },
      { kind: "refused", message: null },
      { kind: "refused", message: null },
    ]);
  });

  it("records why it read an answer as a refusal at debug, with the owner and no key, name or message", async () => {
    records.length = 0;
    await ask(() => {
      throw new TypeError("Failed to fetch https://example.com/K1");
    });
    await ask(() =>
      Promise.reject(
        Object.assign(new Error("x"), {
          reason: "signed-out",
          message: "Sign in to open this PDF.",
        }),
      ),
    );
    await ask(async () => null);
    const refusal = (fields: object) => ({
      level: "debug",
      area: "source",
      message: "The resolver gave no source",
      fields: { owner: "cloud", ...fields },
    });
    expect(records).toEqual([
      refusal({ reason: null, error: "TypeError" }),
      refusal({ reason: "signed-out", error: "Error" }),
      refusal({ reason: "no-source", error: null }),
    ]);
    expect(JSON.stringify(records)).not.toMatch(/K1|paper|example|Sign in/);
  });

  it("reads the progress a resolver reports, and drops what is no count", async () => {
    const reported: unknown[] = [];
    await askResolver(
      {
        owner: "cloud",
        resolve: async (_key, _signal, progress) => {
          progress?.({ from: "Cloud", received: 10, total: 20, held: 4 });
          if (progress)
            Reflect.apply(progress, undefined, [{ received: -1, total: "x" }]);
          return SOURCE;
        },
      },
      SAVED,
      {
        signal: new AbortController().signal,
        log: () => {},
        progress: (progress) => reported.push(progress),
      },
    );
    expect(reported).toEqual([
      { from: "Cloud", received: 10, total: 20, held: 4 },
      { from: null, received: 0, total: null },
    ]);
  });

  it("gives the source of an answer that is one", async () => {
    const answer = await ask(async () => SOURCE);
    expect(answer.kind === "source" && answer.source).toMatchObject({
      kind: "ranged",
      key: "K1",
      owner: "cloud",
      size: 8,
    });
  });
});

describe("sourceStep", () => {
  const RESOLVER: SourceResolver = {
    owner: "cloud",
    resolve: async () => SOURCE,
  };
  const withResolver = (owner: string) => (owner === "cloud" ? RESOLVER : null);
  const noResolver = () => null;
  const shown = (stall: ReadStall | null): SourcePhase => ({
    kind: "shown",
    source: SOURCE,
    stall,
    from: null,
  });
  const { owner: _owner, ...UNOWNED } = SOURCE;
  const waiting: SourcePhase = { kind: "waiting", saved: SAVED, mount: HERE };
  const resolving: SourcePhase = { ...waiting, kind: "resolving" };
  const refused: SourcePhase = { kind: "refused", saved: SAVED, message: null };
  const retry: SourceEvent = { kind: "retry", reopenAt: HERE };

  it("shows a source offered to its leaf at the place of its offer, and an offer that is no source as unreadable", () => {
    const step = sourceStep(
      shown("failed"),
      { kind: "offered", value: SOURCE, subpath: "#page=3" },
      noResolver,
    );
    expect(step).toMatchObject({
      kind: "show",
      source: { key: "K1", name: "paper.pdf" },
      mount: { restored: false, subpath: "#page=3" },
    });
    expect(
      sourceStep(
        null,
        { kind: "offered", value: { key: "K1" }, subpath: null },
        noResolver,
      ),
    ).toEqual({ kind: "end", phase: { kind: "unreadable" } });
  });

  it("restores a saved source from its owner's resolver, waits for one when there is none, and reads a source it cannot parse as unreadable", () => {
    const opened = (state: unknown): SourceEvent => ({ kind: "opened", state });
    expect(sourceStep(null, opened({ source: SAVED }), withResolver)).toEqual({
      kind: "ask",
      phase: { kind: "resolving", saved: SAVED, mount: RESTORE },
      resolver: RESOLVER,
    });
    expect(sourceStep(null, opened({ source: SAVED }), noResolver)).toEqual({
      kind: "wait",
      phase: { kind: "waiting", saved: SAVED, mount: RESTORE },
    });
    expect(
      sourceStep(null, opened({ source: { owner: 1 } }), withResolver),
    ).toEqual({ kind: "end", phase: { kind: "unreadable" } });
    expect(sourceStep(null, opened({}), withResolver)).toEqual({
      kind: "stay",
    });
    expect(
      sourceStep(shown(null), opened({ source: SAVED }), withResolver),
    ).toEqual({ kind: "stay" });
  });

  it("asks a resolver added for the owner it waits for, at the place it waited to open", () => {
    const added: SourceEvent = { kind: "resolver-added" };
    expect(sourceStep(waiting, added, withResolver)).toEqual({
      kind: "ask",
      phase: resolving,
      resolver: RESOLVER,
    });
    expect(sourceStep(waiting, added, noResolver)).toEqual({ kind: "stay" });
    expect(sourceStep(refused, added, withResolver)).toEqual({ kind: "stay" });
  });

  it("shows the source a resolver answers at the place it was asked for, and shows a refusal with its message", () => {
    expect(
      sourceStep(
        resolving,
        { kind: "answered", answer: { kind: "source", source: SOURCE } },
        noResolver,
      ),
    ).toEqual({
      kind: "show",
      source: SOURCE,
      mount: HERE,
      load: { reads: "device", received: 0, arrived: null },
    });
    const refusal: SourceEvent = {
      kind: "answered",
      answer: { kind: "refused", message: "Sign in to open this PDF." },
    };
    expect(sourceStep(resolving, refusal, noResolver)).toEqual({
      kind: "end",
      phase: {
        kind: "refused",
        saved: SAVED,
        message: "Sign in to open this PDF.",
      },
    });
    expect(sourceStep(waiting, refusal, noResolver)).toEqual({ kind: "stay" });
  });

  it("marks a stall of the reads of a shown source only", () => {
    const stalled: SourceEvent = { kind: "stalled", stall: "gone" };
    expect(sourceStep(shown(null), stalled, noResolver)).toEqual({
      kind: "mark",
      phase: shown("gone"),
    });
    expect(sourceStep(waiting, stalled, noResolver)).toEqual({ kind: "stay" });
  });

  it("asks the owner again at the current page when the source changed, and marks the change when no resolver can give it", () => {
    const changed: SourceEvent = { kind: "changed", reopenAt: HERE };
    expect(sourceStep(shown(null), changed, withResolver)).toEqual({
      kind: "ask",
      phase: {
        kind: "resolving",
        saved: { owner: "cloud", key: "K1", name: "paper.pdf" },
        mount: HERE,
      },
      resolver: RESOLVER,
    });
    expect(sourceStep(shown(null), changed, noResolver)).toEqual({
      kind: "mark",
      phase: shown("changed"),
    });
    expect(
      sourceStep(
        { kind: "shown", source: UNOWNED, stall: null, from: null },
        changed,
        withResolver,
      ),
    ).toEqual({
      kind: "mark",
      phase: { kind: "shown", source: UNOWNED, stall: "changed", from: null },
    });
  });

  it("on Try again restores a refused source from its start, rereads a failed read, and restores a changed source at the current page", () => {
    expect(sourceStep(refused, retry, noResolver)).toEqual({
      kind: "wait",
      phase: { kind: "waiting", saved: SAVED, mount: RESTORE },
    });
    expect(sourceStep(shown("failed"), retry, noResolver)).toEqual({
      kind: "reread",
      phase: shown(null),
    });
    expect(sourceStep(shown("changed"), retry, withResolver)).toMatchObject({
      kind: "ask",
      phase: { kind: "resolving", mount: HERE },
    });
    expect(
      [
        shown(null),
        {
          kind: "shown",
          source: UNOWNED,
          stall: "changed",
          from: null,
        } as const,
        waiting,
      ].map((phase) => sourceStep(phase, retry, withResolver)),
    ).toEqual(Array(3).fill({ kind: "stay" }));
  });

  it("opens a pending source at once and asks its owner for it, at the place it was opened at, also over a shown source", () => {
    const pending: SourceEvent = {
      kind: "pending",
      saved: SAVED,
      subpath: "#page=3",
    };
    const asked = {
      kind: "ask",
      phase: {
        kind: "resolving",
        saved: SAVED,
        mount: { restored: false, subpath: "#page=3" },
      },
      resolver: RESOLVER,
    };
    expect(
      [null, shown(null)].map((phase) =>
        sourceStep(phase, pending, withResolver),
      ),
    ).toEqual([asked, asked]);
    expect(sourceStep(null, pending, noResolver)).toMatchObject({
      kind: "wait",
    });
  });

  it("takes the page of a link, or the page and the mark of a return from Back or Forward, into the mount of a source it waits for or asks for", () => {
    const place = { pageIndex: 1, left: 0, top: 500, zoom: 1.6 } as const;
    const link = { kind: "aimed", subpath: "#page=2", place: null } as const;
    const back = { kind: "aimed", subpath: "#page=2", place } as const;
    expect(
      [waiting, resolving].flatMap((phase) =>
        [link, back].map((aimed) => sourceStep(phase, aimed, noResolver)),
      ),
    ).toEqual(
      [waiting, resolving].flatMap((phase) =>
        [null, place].map((at) => ({
          kind: "mark",
          phase: {
            ...phase,
            mount: { restored: true, subpath: "#page=2", place: at },
          },
        })),
      ),
    );
    expect(
      [shown(null), refused].map((phase) =>
        sourceStep(phase, back, noResolver),
      ),
    ).toEqual(Array(2).fill({ kind: "stay" }));
  });

  it("shows how far the owner has come while it is asked, and carries the place the bytes come from into the load of its answer", () => {
    const progress = { from: "Cloud", received: 2_500_000, total: 13_000_000 };
    const step = sourceStep(
      resolving,
      { kind: "progress", progress },
      noResolver,
    );
    expect(step).toEqual({ kind: "mark", phase: { ...resolving, progress } });
    const asking = step.kind === "mark" ? step.phase : resolving;
    expect(
      sourceStep(
        asking,
        { kind: "answered", answer: { kind: "source", source: SOURCE } },
        noResolver,
      ),
    ).toEqual({
      kind: "show",
      source: SOURCE,
      mount: HERE,
      load: { reads: "network", from: "Cloud", received: 0 },
    });
    expect(
      [waiting, shown(null)].map((phase) =>
        sourceStep(phase, { kind: "progress", progress }, noResolver),
      ),
    ).toEqual([
      { kind: "stay" },
      { kind: "mark", phase: { ...shown(null), from: "Cloud" } },
    ]);
  });

  it("shows after the answer the bytes the owner holds when it tells them, and else its own count, as with a ZotLit before Reader API 1.10", () => {
    const loading: SourcePhase = shownPhase(SOURCE, {
      reads: "network",
      from: "Cloud",
      received: 0,
    });
    const told = (received: number, held?: number): SourceEvent => ({
      kind: "progress",
      progress: {
        from: "Cloud",
        received,
        total: null,
        ...(held !== undefined && { held }),
      },
    });
    const steps: SourceEvent[] = [
      { kind: "received", bytes: 4_130_000 },
      told(131_072),
      { kind: "received", bytes: 65_536 },
      told(196_608, 4_260_000),
    ];
    const details: unknown[] = [];
    let phase: SourcePhase = loading;
    for (const event of steps) {
      const step = sourceStep(phase, event, noResolver);
      if (step.kind === "mark") phase = step.phase;
      details.push(sourceStatus(phase)?.detail);
    }
    expect(details).toEqual(
      ["4.13", "4.13", "4.20", "4.26"].map((megabytes) => ({
        key: "pdf_reader_source_received",
        vars: { received: `${megabytes}\u00A0MB` },
      })),
    );
  });

  it("counts the bytes a shown source loads until its first page is drawn, and then counts no more", () => {
    const loading: SourcePhase = shownPhase(SOURCE, {
      reads: "network",
      from: "Cloud",
      received: 0,
    });
    const steps: SourceEvent[] = [
      { kind: "received", bytes: 65_536 },
      { kind: "received", bytes: 65_536 },
      { kind: "drawn" },
      { kind: "received", bytes: 65_536 },
    ];
    const phases: SourcePhase[] = [];
    let phase: SourcePhase = loading;
    for (const event of steps) {
      const step = sourceStep(phase, event, noResolver);
      if (step.kind === "mark") phase = step.phase;
      phases.push(phase);
    }
    expect(
      phases.map((at) =>
        at.kind === "shown" ? at.beforeFirstPage : undefined,
      ),
    ).toEqual([
      { reads: "network", from: "Cloud", received: 65_536 },
      { reads: "network", from: "Cloud", received: 131_072 },
      undefined,
      undefined,
    ]);
  });

  it("ends every phase when the view closes", () => {
    expect(sourceStep(resolving, { kind: "closed" }, noResolver)).toEqual({
      kind: "end",
      phase: null,
    });
  });
});

describe("sourceTitle and savedOfPhase", () => {
  it("name the source of each phase that has one, and keep the owner's source in the view state", () => {
    const { owner: _owner, ...unowned } = SOURCE;
    const phases: (SourcePhase | null)[] = [
      null,
      { kind: "unreadable" },
      PHASES.waiting[0]!,
      PHASES.refused[0]!,
      { kind: "shown", source: SOURCE, stall: null, from: null },
      { kind: "shown", source: unowned, stall: null, from: null },
    ];
    expect(phases.map(sourceTitle)).toEqual([
      null,
      null,
      "paper.pdf",
      "paper.pdf",
      "paper.pdf",
      "paper.pdf",
    ]);
    expect(phases.map(savedOfPhase)).toEqual([
      null,
      null,
      SAVED,
      SAVED,
      { owner: "cloud", key: "K1", name: "paper.pdf" },
      null,
    ]);
  });
});

describe("loadTrace", () => {
  it("logs at info a pending tab, its loading at most once a second, the owner's answer and the first page, each with the time since the tab opened", () => {
    const records: ReaderLogRecord[] = [];
    let now = 1000;
    const trace = loadTrace(
      { log: (record) => records.push(record) },
      () => now,
    );
    const step = (ms: number, event: SourceEvent) => {
      now = 1000 + ms;
      trace(event, null);
    };
    step(0, { kind: "pending", saved: SAVED, subpath: null });
    step(200, {
      kind: "progress",
      progress: { from: "Cloud", received: 100, total: 400 },
    });
    step(1200, {
      kind: "progress",
      progress: { from: "Cloud", received: 300, total: 400 },
    });
    step(1300, {
      kind: "answered",
      answer: { kind: "source", source: SOURCE },
    });
    step(1400, { kind: "received", bytes: 8 });
    step(1500, { kind: "drawn" });
    step(1600, { kind: "closed" });
    expect(
      records.map(({ level, message, fields }) => [level, message, fields]),
    ).toEqual([
      ["info", "A source view opened before its file", { ms: 0 }],
      [
        "info",
        "A source view is loading its file",
        { ms: 1200, received: 300, total: 400, from: "Cloud" },
      ],
      [
        "info",
        "The owner answered a source view",
        { ms: 1300, answer: "source" },
      ],
      ["info", "A source view drew its first page", { ms: 1500, received: 8 }],
    ]);
  });
});
