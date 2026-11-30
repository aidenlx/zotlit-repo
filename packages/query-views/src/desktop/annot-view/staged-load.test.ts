import { describe, expect, it } from "vitest";

import type { StagedLoadState } from "./staged-load.ts";
import {
  attachmentQueryAction,
  bindStagedLoad,
  publishStagedLoad,
  settledAttachmentReadAction,
  stageTimedOut,
} from "./staged-load.ts";

interface Patch {
  item: string;
  attachment: string | null;
}

const stage = (): StagedLoadState<Patch, string> => ({
  patch: { item: "old", attachment: "OLDPDF" },
  bound: null,
  late: false,
});

describe("a staged Annotation View load", () => {
  it("clears the query until an Attachment and its selection memory are bound", () => {
    expect(attachmentQueryAction(null, "ITEMAAAA")).toEqual({ kind: "clear" });
    expect(attachmentQueryAction("PDFAAAAA", null)).toEqual({ kind: "clear" });
    expect(attachmentQueryAction("PDFAAAAA", "ITEMAAAA")).toEqual({
      kind: "follow",
      attachmentKey: "PDFAAAAA",
      memoryKey: "ITEMAAAA",
    });
  });

  it("ignores a pending Attachment read after its view closes", () => {
    expect(settledAttachmentReadAction(false, false)).toBe("ignore");
    expect(settledAttachmentReadAction(true, false)).toBe("clear");
    expect(settledAttachmentReadAction(true, true)).toBe("apply");
  });

  it("publishes the next Item whole when its query rows arrive before the loading delay", () => {
    const staged = stage();
    expect(
      bindStagedLoad(
        staged,
        { item: "next", attachment: "NEXTPDF" },
        "NEXTPDF",
      ),
    ).toBe(false);
    expect(publishStagedLoad(staged)).toEqual({
      item: "next",
      attachment: "NEXTPDF",
    });
  });

  it("publishes the next Item as loading when the delay expires after its Attachment is bound", () => {
    const staged = stage();
    bindStagedLoad(staged, { item: "next", attachment: "NEXTPDF" }, "NEXTPDF");
    expect(stageTimedOut(staged)).toBe(true);
    expect(publishStagedLoad(staged)).toEqual({
      item: "next",
      attachment: "NEXTPDF",
    });
  });

  it("waits for a slow Attachment list after the delay, then publishes it as loading", () => {
    const staged = stage();
    expect(stageTimedOut(staged)).toBe(false);
    expect(
      bindStagedLoad(
        staged,
        { item: "next", attachment: "NEXTPDF" },
        "NEXTPDF",
      ),
    ).toBe(true);
  });

  it("publishes a next Item over a failed previous run when the next run settles", () => {
    const staged = stage();
    bindStagedLoad(staged, { item: "next", attachment: "NEXTPDF" }, "NEXTPDF");
    expect(publishStagedLoad(staged)).toEqual({
      item: "next",
      attachment: "NEXTPDF",
    });
  });
});
