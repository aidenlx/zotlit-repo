import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type { Blob } from "node:buffer";
import { resolveObjectURL } from "node:buffer";
import { afterEach, vi } from "vitest";

import { layerBrowserDownload } from "./download.ts";
import { HostFiles } from "./service.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.effect("gives the file to the system under its name", () =>
  Effect.gen(function* () {
    const downloads: { name: string; blob: Blob | undefined }[] = [];
    vi.stubGlobal("createEl", (_: "a", { href }: { href: string }) => ({
      download: "",
      hide() {},
      click() {
        downloads.push({ name: this.download, blob: resolveObjectURL(href) });
      },
      remove() {},
    }));
    vi.stubGlobal("activeDocument", { body: { append() {} } });
    const bytes = new Uint8Array([80, 75, 5, 6]);
    const files = yield* HostFiles;
    const outcome = yield* files.save({
      name: "log.zip",
      type: "application/zip",
      bytes,
    });
    expect(outcome).toEqual({ kind: "handed-over" });
    expect(downloads.map(({ name }) => name)).toEqual(["log.zip"]);
    const blob = downloads[0]!.blob!;
    expect(blob.type).toBe("application/zip");
    const given = yield* Effect.promise(() => blob.arrayBuffer());
    expect(new Uint8Array(given)).toEqual(bytes);
  }).pipe(Effect.provide(layerBrowserDownload)),
);
