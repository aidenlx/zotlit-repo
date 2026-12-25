import { Cause } from "effect";
import { afterEach, expect, it, vi } from "vitest";

import { Notice } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { communityUrl } from "@zotlit/obsidian-kit/docs-url.ts";

import { reportStartupFailure } from "./startup-notice.ts";

import { ServiceStartupFailed } from "#core/startup-failure.ts";

afterEach(() => vi.unstubAllGlobals());

it("copies what failed for a help request, and opens the community page", async () => {
  const open = vi.fn();
  const written = Promise.resolve();
  const writeText = vi.fn((_text: string) => written);
  vi.stubGlobal("open", open);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const failure = new ServiceStartupFailed(
    "NoteIndex",
    Cause.die(new Error("The index is locked")),
  );
  const shown = Notice.instances.length;

  expect(() =>
    reportStartupFailure(failure, { name: "ZotLit", version: "3.0.0" }),
  ).toThrow(failure);

  const [copy, help] = Notice.instances[shown]!.buttons;
  copy!.callback({} as MouseEvent);
  await written;
  const details = writeText.mock.calls[0]![0];
  expect(details).toContain("ZotLit 3.0.0");
  expect(details).toContain("NoteIndex");
  expect(details).toContain("The index is locked");
  help!.callback({} as MouseEvent);
  expect(open.mock.calls).toEqual([[communityUrl()]]);
});
