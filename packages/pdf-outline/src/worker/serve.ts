import type { GeneratedEntry } from "#decode.ts";
import type { OutlineModel } from "#model.ts";

import { decodeRecord } from "@zotlit/db/pdf-record";

import type {
  OutlineMessage,
  OutlineReply,
  OutlineRequest,
} from "./protocol.ts";

import { generateOutline } from "#index.ts";
import { loadOutlineModel } from "#model.ts";

const inflate = (part: Uint8Array<ArrayBuffer>): Promise<string> =>
  new Response(
    new Blob([part])
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw")),
  ).text();

export function serveOutlines(scope: {
  onmessage: ((event: MessageEvent<OutlineMessage>) => unknown) | null;
}): void {
  let model: OutlineModel | undefined;
  const answer = async (
    request: OutlineRequest,
  ): Promise<readonly GeneratedEntry[]> => {
    if (request.kind === "load") {
      model = loadOutlineModel(request.files);
      return [];
    }
    const parts = await Promise.all(request.parts.map(inflate));
    return generateOutline(decodeRecord(parts), model!);
  };
  scope.onmessage = async ({ data }) => {
    const reply = await answer(data.request).then(
      (entries): OutlineReply => ({ ok: true, entries }),
      (error: unknown): OutlineReply => ({ ok: false, message: String(error) }),
    );
    data.reply.postMessage(reply);
  };
}
