import { fetchRange } from "@zotlit/resource-pack/fetch-range.ts";
import { decodeFileGroup } from "@zotlit/resource-pack/file-group.ts";
import type { PackFailure } from "@zotlit/resource-pack/format.ts";
import type { AcceptedEntry } from "@zotlit/resource-pack/pins.ts";
import { readPackEntries } from "@zotlit/resource-pack/reader.ts";

export interface PackRequest {
  readonly url: string;
  readonly worker: AcceptedEntry;
  readonly data: AcceptedEntry;
}

export type PackAnswer =
  | {
      readonly ok: true;
      readonly worker: Uint8Array<ArrayBuffer>;
      readonly files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
    }
  | { readonly ok: false; readonly failure: PackFailure };

async function answer({ url, worker, data }: PackRequest): Promise<PackAnswer> {
  const read = await readPackEntries(fetchRange(url), [worker, data]);
  if (!read.ok) return read;
  try {
    return {
      ok: true,
      worker: read.entries.get(worker.name)!.bytes,
      files: decodeFileGroup(read.entries.get(data.name)!.bytes),
    };
  } catch (error) {
    return {
      ok: false,
      failure: {
        kind: "entry-damaged",
        name: data.name,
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
