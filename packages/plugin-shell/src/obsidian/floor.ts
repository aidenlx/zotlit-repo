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

/**
 * The newest API that the plugins call with no fill: iOS 26.2, Chromium 147 (MDN
 * browser-compat-data). The PDF viewer of Obsidian fills it on an older system.
 */
const atFloor = () =>
  String(Reflect.get(window.Math, "sumPrecise")).includes("[native code]");

export async function fillWindow(
  floor: Floor,
  piece: () => Promise<string>,
): Promise<boolean> {
  if (!atFloor()) return false;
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
