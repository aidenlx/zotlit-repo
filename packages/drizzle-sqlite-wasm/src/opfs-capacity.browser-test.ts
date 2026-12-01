declare const __OPFS_WASM__: string;

function isFailure(data: unknown): data is { error: string } {
  return (
    typeof data === "object" &&
    data !== null &&
    "error" in data &&
    typeof data.error === "string"
  );
}

export async function run(): Promise<unknown> {
  const { default: CapacityWorker } =
    await import("./opfs-capacity.worker.ts?worker&inline");
  const worker = new CapacityWorker();
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<unknown>) =>
        isFailure(data) ? reject(new Error(data.error)) : resolve(data);
      worker.onerror = (error) => reject(new Error(error.message));
      worker.postMessage(
        Uint8Array.from(atob(__OPFS_WASM__), (c) => c.charCodeAt(0)),
      );
    });
  } finally {
    worker.terminate();
  }
}
