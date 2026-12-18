import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { ViewStateReport } from "./view.browser-test.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

const entry = resolve(import.meta.dirname, "view.browser-test.ts");

it.skipIf(!testElectron)(
  "keeps a tab's kept values in the view state it saves, through an open of the same file, and drops them for another file",
  async () => {
    const report = (await runInElectron({
      entry,
      name: "pdfReaderViewStateTrial",
      marker: "PDF_READER_VIEW_STATE_RESULT",
      plugins: [binaryAssets, obsidianSetup(entry)],
      alias: { ...readerAlias, ...obsidianStandIn },
      timeoutMs: 90_000,
    })) as ViewStateReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    const kept = { "zotlit-attachment": "SHRDKEY2" };
    expect(report.restored).toMatchObject({ kept });
    expect(report.sameFile).toMatchObject({ kept });
    expect(report.otherFile).not.toHaveProperty("kept");
  },
  120_000,
);

let viewStateRun: Promise<ViewStateReport> | null = null;

const trial = async () => {
  viewStateRun ??= runInElectron({
    entry,
    name: "pdfReaderViewStateTrial",
    marker: "PDF_READER_VIEW_STATE_RESULT",
    plugins: [binaryAssets, obsidianSetup(entry)],
    alias: { ...readerAlias, ...obsidianStandIn },
    timeoutMs: 90_000,
  }) as Promise<ViewStateReport>;
  const report = await viewStateRun;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  return report;
};

it.skipIf(!testElectron)(
  "shows the source offered to its leaf, keeps it through a state with no offer, replaces it on a new offer, and closes a leaf that has no source",
  async () => {
    const report = await trial();

    expect(report.source).toEqual({
      offered: {
        title: "first.pdf",
        header: "first.pdf",
        close: false,
        shown: "first.pdf",
        log: ["mount:first.pdf"],
      },
      kept: {
        title: "first.pdf",
        header: "first.pdf",
        close: false,
        shown: "first.pdf",
        log: [],
      },
      replaced: {
        title: "second.pdf",
        header: "second.pdf",
        close: false,
        shown: "second.pdf",
        log: ["release:first.pdf", "mount:second.pdf"],
      },
      fresh: {
        title: "PDF",
        header: "",
        close: true,
        shown: null,
        log: [],
      },
    });
  },
  120_000,
);

const SAVED = {
  owner: "cloud",
  ownerName: "Cloud",
  key: "cloud/K1",
  name: "paper.pdf",
};

it.skipIf(!testElectron)(
  "restores a saved source tab through its owner's resolver: at once, after waiting for a resolver, and after a refusal with Try again; names the owner while it waits; saves only owner, its name, key and name; drops a late answer after close",
  async () => {
    const { restore } = await trial();
    expect(restore.withResolver).toEqual({
      close: false,
      before: {
        title: "paper.pdf",
        shown: null,
        status: {
          phase: "resolving",
          reason: null,
          role: "status",
          text: "pdf_reader_source_resolving",
          button: "pdf_reader_source_stop",
        },
        log: [],
      },
      after: {
        title: "paper.pdf",
        shown: "paper.pdf",
        status: null,
        log: ["mount:paper.pdf:restored=true:null"],
      },
      asked: ["cloud/K1"],
      state: { source: SAVED },
    });
    expect(restore.lateResolver).toEqual({
      close: false,
      waiting: {
        title: "paper.pdf",
        shown: null,
        status: {
          phase: "waiting",
          reason: null,
          role: "status",
          text: "pdf_reader_source_waiting_named:Cloud",
          button: null,
        },
        log: [],
      },
      state: { source: SAVED },
      shown: {
        title: "paper.pdf",
        shown: "paper.pdf",
        status: null,
        log: ["mount:paper.pdf:restored=true:null"],
      },
    });
    const refusal = {
      phase: "refused",
      reason: null,
      role: "alert",
      button: "pdf_reader_source_retry",
    };
    expect(restore.refusing).toEqual({
      refused: {
        title: "paper.pdf",
        shown: null,
        status: { ...refusal, text: "Renew ZotLit Cloud to open this PDF." },
        log: [],
      },
      retried: {
        title: "paper.pdf",
        shown: "paper.pdf",
        status: null,
        log: ["mount:paper.pdf:restored=true:null"],
      },
      plainError: {
        title: "paper.pdf",
        shown: null,
        status: { ...refusal, text: "pdf_reader_source_refused" },
        log: [],
      },
    });
    expect(restore.states).toEqual({ owned: { source: SAVED }, unowned: {} });
    expect(restore.closedWhileResolving).toEqual({
      aborted: true,
      afterLateAnswer: { title: "PDF", shown: null, status: null, log: [] },
    });
    expect(restore.unreadable).toEqual({
      close: false,
      shot: {
        title: "PDF",
        shown: null,
        status: {
          phase: "unreadable",
          reason: null,
          role: "status",
          text: "pdf_reader_source_refused",
          button: null,
        },
        log: [],
      },
    });
  },
  120_000,
);

it.skipIf(!testElectron)(
  "asks the resolver again when a read fails with changed and mounts the new source as a return to the current place; with no resolver, and after a read that keeps failing, shows a stall with Try again; Try again on changed asks the resolver and reads no more of the old file",
  async () => {
    const { reads } = await trial();
    expect(reads.corrupt).toEqual(
      Array(2).fill({
        closed: {
          title: "paper.pdf",
          shown: null,
          status: {
            phase: "refused",
            reason: null,
            role: "alert",
            button: "pdf_reader_source_retry",
            text: "pdf_reader_source_corrupt",
          },
          log: ["release:paper.pdf"],
        },
        reopened: {
          title: "fresh.pdf",
          shown: "fresh.pdf",
          status: null,
          log: ["mount:fresh.pdf:restored=true:null"],
        },
        asked: 1,
      }),
    );
    expect(reads.changed).toEqual({
      asked: ["cloud/K1"],
      after: {
        title: "paper-v2.pdf",
        shown: "paper-v2.pdf",
        status: null,
        log: [
          "release:paper.pdf",
          "mount:paper-v2.pdf:restored=true:#page=3:place=2,-20,500,1.6",
        ],
      },
    });
    const stall = {
      phase: "shown",
      role: "alert",
      button: "pdf_reader_source_retry",
    };
    expect(reads.changedNoResolver).toEqual({
      title: "paper.pdf",
      shown: "paper.pdf",
      status: {
        ...stall,
        reason: "changed",
        text: "pdf_reader_source_changed",
      },
      log: [],
    });
    expect(reads.changedRetry).toEqual({
      asked: ["cloud/K1"],
      oldReads: 0,
      after: {
        title: "paper-v2.pdf",
        shown: "paper-v2.pdf",
        status: null,
        log: [
          "release:paper.pdf",
          "mount:paper-v2.pdf:restored=true:#page=3:place=2,-20,500,1.6",
        ],
      },
    });
    expect(reads.failed).toEqual({
      stalled: {
        title: "paper.pdf",
        shown: "paper.pdf",
        status: {
          ...stall,
          reason: "failed",
          text: "pdf_reader_source_failed",
        },
        log: [],
      },
      retried: {
        title: "paper.pdf",
        shown: "paper.pdf",
        status: null,
        log: [],
      },
      delivered: 8,
    });
  },
  120_000,
);

it.skipIf(!testElectron)(
  "is a view of a tab's history: names its page for Back and Forward as a return, hands a return or a link's page to the reader it mounts after it waited for its owner, moves a shown reader to the page of a return, records the source it leaves for another, and hands its Stop to the owner, closing the tab only when the owner takes no Stop",
  async () => {
    const { navigation } = await trial();
    expect(navigation).toEqual({
      navigable: true,
      shownPage: {
        subpath: "#page=3",
        place: { pageIndex: 2, left: -20, top: 500, zoom: 1.6 },
      },
      returnedWhileShown: ['navigate:"#page=2"'],
      aimedWhileResolving: ["mount:paper.pdf:restored=true:#page=2"],
      returnedWhileResolving: [
        "mount:paper.pdf:restored=true:#page=2:place=1,-20,500,1.6",
      ],
      switched: {
        history: true,
        asked: ["cloud/K2"],
        after: {
          title: "other.pdf",
          shown: "other.pdf",
          status: null,
          log: ["release:paper.pdf", "mount:other.pdf:restored=true:null"],
        },
        state: { source: { ...SAVED, key: "cloud/K2", name: "other.pdf" } },
      },
      stopToOwner: { stopped: ["cloud/K1:this view"], log: [] },
      stopWithNoOwnerStop: ["detach"],
    });
  },
  120_000,
);
