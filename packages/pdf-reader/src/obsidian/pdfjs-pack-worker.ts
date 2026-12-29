import { decodeFileGroup } from "@zotlit/resource-pack/file-group.ts";
import type { PackFailure } from "@zotlit/resource-pack/format.ts";
import type { PackText } from "@zotlit/resource-pack/reader.ts";
import { decodePackText } from "@zotlit/resource-pack/reader.ts";

export interface PackRequest {
  readonly text: PackText;
  readonly worker: string;
  readonly data: string;
}

export type PackAnswer =
  | {
      readonly ok: true;
      readonly worker: Uint8Array<ArrayBuffer>;
      readonly files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
    }
  | { readonly ok: false; readonly failure: PackFailure };

async function answer({
  text,
  worker,
  data,
}: PackRequest): Promise<PackAnswer> {
  const read = await decodePackText(text);
  if (!read.ok) return read;
  try {
    return {
      ok: true,
      worker: read.entries.get(worker)!.bytes,
      files: decodeFileGroup(read.entries.get(data)!.bytes),
    };
  } catch (error) {
    return {
      ok: false,
      failure: {
        kind: "entry-damaged",
        name: data,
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
