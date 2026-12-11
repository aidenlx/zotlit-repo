#!/usr/bin/env node
import { spawn } from "node:child_process";
import { once } from "node:events";
import { stat } from "node:fs/promises";

import { cli, fail, heldDevice, serveFolder } from "./phone.mjs";

const { values, positionals } = cli({
  usage: "serve.mjs --dir <folder> -- <command...>",
  options: { dir: { type: "string" } },
  positionals: [1, Infinity],
  help: `
Serves a folder of the Mac to the Obsidian page of the held phone while
<command> runs, and then stops. The command gets the address that the page
uses in PHONE_SERVER_URL (it ends in /). Run it inside
pnpm device-slot run --device pixel|iphone.

  Android: a server on 127.0.0.1 and adb reverse of its port, removed at the
           end. The Pixel could not reach the Mac's LAN address (2026-12-11).
  iPhone:  a server on the Mac's LAN address. iOS asks once for Local Network
           access; until the owner allows it, requests fail as offline.

The server answers GET and HEAD with Access-Control-Allow-Origin: *, so the
page can use requestUrl or fetch. Pass the address to page code with
eval.mjs --env PHONE_SERVER_URL.

Example:
  pnpm device-slot run --device iphone -- node .agents/skills/obsidian-debug-mobile/scripts/serve.mjs \\
    --dir .scratch/files -- node .agents/skills/obsidian-debug-mobile/scripts/eval.mjs \\
    --env PHONE_SERVER_URL .scratch/fetch.js

To put files in the vault, use vault.mjs push. To install a plugin build, use
install.mjs.

Exit codes: the command's code; 1 the server could not start; 2 usage error;
5 no hold.`,
});

if (!values.dir || !(await stat(values.dir).catch(() => null))?.isDirectory()) fail("--dir <folder> must name a folder of the Mac", 2);
const device = heldDevice();
let code;
{
  await using server = await serveFolder(device, values.dir).catch((error) => fail("serve.mjs: " + error.message));
  console.error("serving " + values.dir + " at " + server.url);
  process.env.PHONE_SERVER_URL = server.url;
  const [command, ...args] = positionals;
  const child = spawn(command, args, { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  const [exit, signal] = await once(child, "close");
  code = exit ?? 128 + ({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1 }[signal] ?? 0);
}
process.exitCode = code;
