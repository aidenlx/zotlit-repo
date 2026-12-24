import { deflateRawSync } from "node:zlib";
import { expect, it } from "vitest";

import { encodeRecord } from "@zotlit/db/pdf-record";

import type {
  OutlineMessage,
  OutlineReply,
  OutlineRequest,
} from "./protocol.ts";
import { serveOutlines } from "./serve.ts";

import { MODEL_FILES } from "#__fixtures__/model-files.ts";
import { denseRecord } from "#__fixtures__/records.ts";
import { loadOutlineModel } from "#model.ts";

function pdfOf(pageCount: number, linesPerPage: number): OutlineRequest {
  const record = denseRecord(linesPerPage);
  const pages = Array.from({ length: pageCount }, () => record.pages[0]!);
  return {
    kind: "outline",
    parts: encodeRecord({ ...record, pages }).map(
      (part) => new Uint8Array(deflateRawSync(part)),
    ),
  };
}

it("starts the GPU one time, after the PDFs together have 8000 lines, and tells which one computed each PDF", async () => {
  const scope: Parameters<typeof serveOutlines>[0] = { onmessage: null };
  let starts = 0;
  serveOutlines(scope, async () => {
    starts++;
    return loadOutlineModel(MODEL_FILES).network;
  });
  const ask = (request: OutlineRequest) => {
    const { port1, port2 } = new MessageChannel();
    const { promise, resolve } = Promise.withResolvers<OutlineReply>();
    port1.onmessage = ({ data }: MessageEvent<OutlineReply>) => {
      port1.close();
      resolve(data);
    };
    scope.onmessage!(
      new MessageEvent<OutlineMessage>("message", {
        data: { request, reply: port2 },
      }),
    );
    return promise;
  };
  await ask({ kind: "load", files: MODEL_FILES });

  const overlappingWindows = await ask(pdfOf(22, 300));
  expect([overlappingWindows, starts]).toMatchObject([
    { ok: true, backend: { kind: "cpu" } },
    0,
  ]);
  await ask(pdfOf(1, 1300));
  const paper = await ask(pdfOf(1, 200));
  const onlyTrees = await ask(pdfOf(1, 1100));
  expect([paper, onlyTrees, starts]).toMatchObject([
    { ok: true, backend: { kind: "gpu" } },
    { ok: true, backend: { kind: "cpu" } },
    1,
  ]);
});
