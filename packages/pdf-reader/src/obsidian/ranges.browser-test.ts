import { Schema } from "effect";
import { TFile } from "obsidian";

import { PdfLoadError } from "#/core/engine/error.ts";
import { makeLayer } from "#/obsidian/layer.ts";
import { WHOLE_READ_LIMIT } from "#/obsidian/source.ts";
import { testEngine } from "#test/reader.ts";
import { trialApp } from "#test/trial-host.ts";

export async function run() {
  const app = trialApp();
  const size = WHOLE_READ_LIMIT - 1024;
  const file = Object.assign(new TFile(), {
    path: "book.pdf",
    name: "book.pdf",
  });
  app.vault.adapter.stat = async () => ({
    type: "file",
    size,
    ctime: 0,
    mtime: 1,
  });
  app.vault.getResourcePath = () => file.path;
  using engine = testEngine();
  using layer = makeLayer({
    app,
    engine,
    viewType: "trial-vault",
    displayName: "PDF",
    icon: "lucide-file-text",
    extensions: [],
    t: (key) => key,
    report: () => {},
    log: () => {},
    foundOpen: new Set(),
  });
  const signal = new AbortController().signal;
  const original = globalThis.fetch;
  const attempt = async (ranged: boolean) => {
    const asked: string[] = [];
    globalThis.fetch = async (_, init) => {
      const range = new Headers(init?.headers).get("Range") ?? "";
      asked.push(range);
      if (!ranged) return new Response(null, { status: 200 });
      const start = range === "bytes=0-2047" ? 0 : 1024;
      const bytes = Uint8Array.from(
        { length: 2048 - start },
        (_, i) => (start + i) % 251,
      );
      return new Response(bytes, {
        status: 206,
        headers: { "Content-Range": `bytes ${start}-2047/${size}` },
      });
    };
    try {
      const picked = await layer.vaultSource(file).pick!(signal, {
        large: false,
      });
      if (picked.kind === "ranged") await picked.read(0, size, signal);
      return { asked, reason: "allowed" };
    } catch (error) {
      return {
        asked,
        reason: Schema.is(PdfLoadError)(error) ? error.reason : "failed",
      };
    }
  };
  try {
    return { ranged: await attempt(true), whole: await attempt(false) };
  } finally {
    globalThis.fetch = original;
  }
}
