import { describe, expect, it } from "vitest";

import type { ReaderSessionTarget } from "./session.ts";
import { ReaderSessionHost } from "./session.ts";

const PAPER: ReaderSessionTarget = {
  attachmentKey: "ATCH2345",
  itemKey: "ITEM2345",
};
const STANDALONE: ReaderSessionTarget = {
  attachmentKey: "LSTAND23",
  itemKey: null,
};

function watch(session: ReaderSessionHost) {
  const targets: (ReaderSessionTarget | null)[] = [];
  const selections: readonly string[][] = [];
  session.on("target-changed", (target) => targets.push(target));
  session.on("selection-changed", (selected) =>
    (selections as string[][]).push([...selected]),
  );
  return { targets, selections };
}

function host(select?: (keys: readonly string[]) => void) {
  const navigated: string[] = [];
  const asked: readonly string[][] = [];
  const session = new ReaderSessionHost({
    source: "obsidian-pdf",
    navigate: (key) => navigated.push(key),
    select: (keys) => {
      (asked as string[][]).push([...keys]);
      select?.(keys);
    },
  });
  return { session, navigated, asked };
}

describe("ReaderSessionHost", () => {
  it("announces a target only when it moves", () => {
    const { session } = host();
    const seen = watch(session);

    session.setTarget(PAPER);
    session.setTarget({ ...PAPER });
    session.setTarget(STANDALONE);
    session.setTarget(null);
    session.setTarget(null);
    session.setTarget(PAPER);
    session.setTarget(null);

    expect(seen.targets).toEqual([PAPER, STANDALONE, null, PAPER, null]);
    expect(session.target).toBe(null);
  });

  it("starts a replacement subscription on the next target change", () => {
    const { session } = host();
    const targets: (ReaderSessionTarget | null)[] = [];
    const listener = (target: ReaderSessionTarget | null) => {
      targets.push(target);
      if (targets.length !== 1) return;
      unsubscribe();
      unsubscribe = session.on("target-changed", listener);
    };
    let unsubscribe = session.on("target-changed", listener);

    session.setTarget(PAPER);
    expect(targets).toEqual([PAPER]);
    session.setTarget(STANDALONE);
    expect(targets).toEqual([PAPER, STANDALONE]);
    unsubscribe();
  });

  it("drops the selection when the Attachment changes", () => {
    const { session } = host();
    session.setTarget(PAPER);
    session.reportSelection(["ANNO2345"]);
    const seen = watch(session);

    session.setTarget(STANDALONE);

    expect(seen.selections).toEqual([[]]);
    expect(seen.targets).toEqual([STANDALONE]);
    expect(session.selected).toEqual([]);
  });

  it("announces a selection only when the keys move", () => {
    const { session } = host();
    const seen = watch(session);

    session.reportSelection(["A2345678", "B2345678"]);
    session.reportSelection(["A2345678", "B2345678"]);
    session.reportSelection(["B2345678", "A2345678"]);
    session.reportSelection([]);
    session.reportSelection([]);
    session.reportSelection(["A2345678"]);
    session.reportSelection([]);

    expect(seen.selections).toEqual([
      ["A2345678", "B2345678"],
      ["B2345678", "A2345678"],
      [],
      ["A2345678"],
      [],
    ]);
  });

  it("holds the selection a reader answers with, and no other", () => {
    const deaf = host();
    deaf.session.setSelectedAnnotations(["ANNO2345"]);
    expect(deaf.session.selected).toEqual([]);

    const echo: ReaderSessionHost = new ReaderSessionHost({
      source: "obsidian-pdf",
      navigate: () => undefined,
      select: (keys) => echo.reportSelection(keys),
    });
    echo.setSelectedAnnotations(["ANNO2345"]);
    expect(echo.selected).toEqual(["ANNO2345"]);
  });

  it("announces nothing after disposal", () => {
    const { session } = host();
    const seen = watch(session);
    session[Symbol.dispose]();
    session.setTarget(PAPER);
    expect(seen.targets).toEqual([]);
  });
});
