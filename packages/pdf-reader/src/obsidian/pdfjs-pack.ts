import type { PdfjsData } from "#/core/index.ts";
import type { PackAnswer, PackRequest } from "#/obsidian/pdfjs-pack-worker.ts";

import type { PackFailure } from "@zotlit/resource-pack/format.ts";
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { ReadRange } from "@zotlit/resource-pack/reader.ts";
import { readPackText } from "@zotlit/resource-pack/reader.ts";

import packWorkerSource from "#/generated/pack-worker-source.ts";
import { PDFJS_PACK_ENTRIES } from "#/pack-entries.ts";

export type PdfjsPackRead =
  | { readonly ok: true; readonly data: PdfjsData }
  | { readonly ok: false; readonly failure: PackFailure };

function accepted(pins: PackPins, name: string) {
  const pin = pins[name];
  if (!pin) throw new Error(`ZotLit Reader pins no "${name}" entry`);
  return { name, ...pin };
}

/** Reads the PDF.js worker and data entries of the Reader Pack, and decodes them in a Worker of its own, which stops after that. */
export async function readPdfjsPack(
  read: ReadRange,
  pins: PackPins,
): Promise<PdfjsPackRead> {
  const { worker: workerName, data: dataName } = PDFJS_PACK_ENTRIES;
  const packed = await readPackText(read, [
    accepted(pins, workerName),
    accepted(pins, dataName),
  ]);
  if (!packed.ok) return packed;
  const request: PackRequest = {
    text: packed.text,
    worker: workerName,
    data: dataName,
  };
  const script = URL.createObjectURL(
    new Blob([packWorkerSource], { type: "text/javascript" }),
  );
  const worker = new Worker(script, { name: "zpr-resource-pack" });
  try {
    const answered = Promise.withResolvers<PackAnswer>();
    worker.addEventListener("message", (event: MessageEvent<PackAnswer>) =>
      answered.resolve(event.data),
    );
    worker.addEventListener("error", (event) =>
      answered.reject(
        new Error(event.message || "The Reader Pack worker failed"),
      ),
    );
    worker.postMessage(request, [request.text.bytes.buffer]);
    const reply = await answered.promise;
    return reply.ok
      ? { ok: true, data: { worker: reply.worker, files: reply.files } }
      : reply;
  } catch (error) {
    return {
      ok: false,
      failure: {
        kind: "pack-unreadable",
        detail: error instanceof Error ? error.message : String(error),
      },
    };
  } finally {
    worker.terminate();
    URL.revokeObjectURL(script);
  }
}
