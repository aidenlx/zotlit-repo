import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

import {
  listObsidianWindows,
  openCdpSession,
} from "@zotlit/scripts/obsidian-cdp";

export async function raiseMainWindow(vaultId: string): Promise<void> {
  const windows = await listObsidianWindows();
  const main = windows.find(
    (window) => window.vault === vaultId && window.kind === "main",
  );
  if (!main) return;
  using session = await openCdpSession(main.webSocketDebuggerUrl);
  const reply = (await session.send("Runtime.evaluate", {
    expression: `(() => {
      const win = require("@electron/remote").getCurrentWindow();
      return win.getNativeWindowHandle().readUInt32LE(0);
    })()`,
    returnByValue: true,
  })) as { result?: { value?: number } };
  const id = reply.result?.value;
  if (typeof id !== "number" || id === 0) return;
  execFileSync("herbstclient", ["jumpto", `0x${id.toString(16)}`]);
  await delay(120);
}
