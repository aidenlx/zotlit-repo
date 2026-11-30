declare const __OPFS_WASM__: string;

export async function run(): Promise<unknown> {
  const { default: CapacityWorker } =
    await import("./opfs-capacity.worker.ts?worker&inline");
  const worker = new CapacityWorker();
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) =>
        data.error ? reject(new Error(data.error)) : resolve(data);
      worker.onerror = (error) => reject(new Error(error.message));
      worker.postMessage(
        Uint8Array.from(atob(__OPFS_WASM__), (c) => c.charCodeAt(0)),
      );
    });
  } finally {
    worker.terminate();
  }
}
