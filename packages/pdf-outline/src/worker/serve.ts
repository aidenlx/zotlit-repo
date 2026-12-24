import type { Network, OutlineModel } from "#model.ts";

import { decodeRecord } from "@zotlit/db/pdf-record";

import type { ChosenNetwork } from "./backend.ts";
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
  let chosen: ChosenNetwork | undefined;
  const answer = async (request: OutlineRequest): Promise<OutlineReply> => {
    if (request.kind === "load") {
      const { files } = request;
      const cpu = loadOutlineModel(files);
      chosen = chooseNetwork(cpu.network, () => startGpu(files.net));
      model = { ...cpu, network: chosen.network };
      return { ok: true, entries: [], backend: chosen.lastBackend() };
    }
    const parts = await Promise.all(request.parts.map(inflate));
    const entries = await generateOutline(decodeRecord(parts), model!);
    return { ok: true, entries, backend: chosen!.lastBackend() };
  };
  scope.onmessage = async ({ data }) => {
    const reply = await answer(data.request).catch(
      (error: unknown): OutlineReply => ({ ok: false, message: String(error) }),
    );
    data.reply.postMessage(reply);
  };
}
