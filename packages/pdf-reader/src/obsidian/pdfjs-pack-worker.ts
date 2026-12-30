import { decodeFileGroup } from "@zotlit/resource-pack/file-group.ts";
import type { PackFailure } from "@zotlit/resource-pack/format.ts";
import { entryBytes } from "@zotlit/resource-pack/reader.ts";

import { PDFJS_PACK_ENTRIES } from "#/pack-entries.ts";

export interface PackRequest {
  readonly packedWorker: Uint8Array<ArrayBuffer>;
  readonly packedData: Uint8Array<ArrayBuffer>;
}

export type PackAnswer =
  | {
      readonly ok: true;
      readonly worker: Uint8Array<ArrayBuffer>;
      readonly files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
    }
  | { readonly ok: false; readonly failure: PackFailure };

async function answer({
  packedWorker,
  packedData,
}: PackRequest): Promise<PackAnswer> {
  try {
    return {
      ok: true,
      worker: await entryBytes(packedWorker),
      files: decodeFileGroup(await entryBytes(packedData)),
    };
  } catch (error) {
    return {
      ok: false,
      failure: {
        kind: "entry-damaged",
        name: PDFJS_PACK_ENTRIES.data,
        detail: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

addEventListener("message", (event: MessageEvent<PackRequest>) => {
  void answer(event.data).then((reply) =>
    postMessage(reply, {
      transfer: reply.ok
        ? [
            reply.worker.buffer,
            ...[...reply.files.values()].map((file) => file.buffer),
          ]
        : [],
    }),
  );
});
