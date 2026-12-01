import type { RebuildStop } from "#__fixtures__/replica-rebuild-opfs.worker.ts";

declare const __OPFS_WASM__: string;

const STOPS = [3, 5, 6, 7] as const;
const HANDLE_RELEASE_TRIES = 50;

async function inWorker(
  message: RebuildStop,
  { stops }: { readonly stops: boolean },
): Promise<unknown> {
  const { default: RebuildWorker } =
    await import("#__fixtures__/replica-rebuild-opfs.worker.ts?worker&inline");
  const worker = new RebuildWorker();
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({
        data,
      }: MessageEvent<{
        readonly error?: string;
        readonly stopped?: boolean;
        readonly result?: unknown;
      }>) => {
        if (data.error) reject(new Error(data.error));
        else if (data.stopped && stops) resolve(null);
        else if (!data.stopped) resolve(data.result);
      };
      worker.onerror = (error) => reject(new Error(error.message));
      worker.postMessage(message);
    });
  } finally {
    worker.terminate();
  }
}

async function restart(message: RebuildStop): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await inWorker(message, { stops: false });
    } catch (error) {
      if (
        attempt === HANDLE_RELEASE_TRIES ||
        !String(error).includes("Access Handles cannot be created")
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

export async function run(): Promise<unknown> {
  const wasm = Uint8Array.from(atob(__OPFS_WASM__), (c) => c.charCodeAt(0));
  const restarted: Record<number, unknown> = {};
  for (const stop of STOPS) {
    await inWorker({ wasm, stop, phase: "stop" }, { stops: true });
    restarted[stop] = await restart({ wasm, stop, phase: "restart" });
  }
  return restarted;
}
