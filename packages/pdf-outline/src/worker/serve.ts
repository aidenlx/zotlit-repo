import type { Network, OutlineModel } from "#model.ts";

import { decodeRecord } from "@zotlit/db/pdf-record";

import type { NetworkOfPdf } from "./backend.ts";
import { chooseNetwork } from "./backend.ts";
import type {
  OutlineMessage,
  OutlineReply,
  OutlineRequest,
} from "./protocol.ts";

import { startGpuNetwork } from "#gpu/network.ts";
import { generateOutline } from "#index.ts";
import { loadOutlineModel } from "#model.ts";

const inflate = (part: Uint8Array<ArrayBuffer>): Promise<string> =>
  new Response(
    new Blob([part])
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw")),
  ).text();

export function serveOutlines(
  scope: {
    onmessage: ((event: MessageEvent<OutlineMessage>) => unknown) | null;
  },
  startGpu: (net: Uint8Array) => Promise<Network> = startGpuNetwork,
): void {
  let model: OutlineModel | undefined;
  let networkOf: ((linesOfPdf: number) => NetworkOfPdf) | undefined;
  const answer = async (request: OutlineRequest): Promise<OutlineReply> => {
    if (request.kind === "load") {
      const { files } = request;
      model = loadOutlineModel(files);
      networkOf = chooseNetwork(model.network, () => startGpu(files.net));
      return { ok: true, entries: [], backend: { kind: "cpu" } };
    }
    const parts = await Promise.all(request.parts.map(inflate));
    const record = decodeRecord(parts);
    const lines = record.pages.reduce(
      (sum, page) => sum + (page.status === "read" ? page.lines.length : 0),
      0,
    );
    const { network, backend } = networkOf!(lines);
    const entries = await generateOutline(record, { ...model!, network });
    return { ok: true, entries, backend: backend() };
  };
  scope.onmessage = async ({ data }) => {
    const reply = await answer(data.request).catch(
      (error: unknown): OutlineReply => ({ ok: false, message: String(error) }),
    );
    data.reply.postMessage(reply);
  };
}
