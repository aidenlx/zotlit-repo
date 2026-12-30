import { Effect } from "effect";

import type {
  Conversion,
  ConversionResult,
  PandocMessage,
  PandocReply,
  PandocRequest,
  PandocResults,
} from "@zotlit/pandoc-pack/worker/protocol.ts";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";

export interface PandocWorker extends Disposable {
  convert(conversion: Conversion): Promise<ConversionResult>;
}

export type PandocWorkerPort = Pick<
  Worker,
  "postMessage" | "onerror" | "terminate"
>;

export interface PandocWorkerFiles {
  readonly binary: Uint8Array<ArrayBuffer>;
  readonly script: Uint8Array<ArrayBuffer>;
}

export async function startPandocWorker(
  { binary, script }: PandocWorkerFiles,
  spawn: (url: string) => PandocWorkerPort = (url) =>
    new Worker(url, { name: "zotlit-pandoc-export" }),
): Promise<PandocWorker> {
  const url = URL.createObjectURL(
    new Blob([script], { type: "text/javascript" }),
  );
  const worker = spawn(url);
  const ended = Promise.withResolvers<never>();
  ended.promise.catch(() => undefined);
  worker.onerror = ({ message }) => ended.reject(new Error(message));
  const ask = async <Kind extends keyof PandocResults>(
    request: Extract<PandocRequest, { kind: Kind }>,
    transfer: readonly ArrayBuffer[] = [],
  ): Promise<PandocResults[Kind]> => {
    const { port1, port2 } = new MessageChannel();
    using _port = { [Symbol.dispose]: () => port1.close() };
    const replied = Promise.withResolvers<PandocReply<Kind>>();
    port1.onmessage = ({ data }: MessageEvent<PandocReply<Kind>>) =>
      replied.resolve(data);
    const message: PandocMessage = { request, reply: port2 };
    worker.postMessage(message, [port2, ...transfer]);
    const reply = await Promise.race([ended.promise, replied.promise]);
    logLines(reply.outputLines);
    if (!reply.ok) throw new Error(reply.message);
    return reply.result;
  };
  const stop = () => {
    worker.terminate();
    ended.reject(new Error("The Pandoc worker ended"));
  };
  try {
    await ask<"load">({ kind: "load", binary }, [binary.buffer]);
  } catch (error) {
    stop();
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
  return {
    convert: (conversion) => ask<"convert">({ kind: "convert", conversion }),
    [Symbol.dispose]: stop,
  };
}

function logLines(lines: readonly string[]): void {
  if (lines.length === 0) return;
  Effect.runSyncWith(logServices)(
    Effect.logDebug("Pandoc wrote to its output").pipe(
      Effect.annotateLogs({ lines }),
      withLogCategory("pandoc"),
    ),
  );
}
