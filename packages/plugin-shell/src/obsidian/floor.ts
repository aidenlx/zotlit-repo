import { inflateEmbedded } from "@zotlit/plugin-kernel/worker/embedded-text.ts";
import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";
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

export async function fillWindow(
  floor: Floor,
  piece: () => Promise<string>,
): Promise<boolean> {
  if (!inflatesRaw()) return false;
  await fillMissing(window, floor, {
    floor: async () => {
      const url = URL.createObjectURL(await inflateEmbedded(await piece()));
      try {
        await runScript(url);
      } finally {
        URL.revokeObjectURL(url);
      }
    },
  });
  return missingFloorApis(window, floor).length === 0;
}
