import {
  fillMissing,
  missingFloorApis,
} from "@zotlit/plugin-kernel/worker/fills.ts";

function runScript(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.addEventListener("load", () => {
      script.remove();
      resolve();
    });
    script.addEventListener("error", () => {
      script.remove();
      reject(new Error("The floor piece did not load"));
    });
    document.head.append(script);
  });
}

function inflatesRaw(): boolean {
  try {
    new DecompressionStream("deflate-raw");
    return true;
  } catch {
    return false;
  }
}

export async function fillWindow(): Promise<boolean> {
  if (!inflatesRaw()) return false;
  await fillMissing(window, {
    floor: async () => {
      const [{ inflateEmbedded }, piece] = await Promise.all([
        import("./zotero-reads/embedded-text.ts"),
        import("virtual:floor-piece"),
      ]);
      const url = URL.createObjectURL(await inflateEmbedded(piece.default()));
      try {
        await runScript(url);
      } finally {
        URL.revokeObjectURL(url);
      }
    },
  });
  return missingFloorApis(window).length === 0;
}
