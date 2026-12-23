#!/usr/bin/env node
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";

import { cli, EXIT_USAGE, fail, heldDevice, serveFolder } from "./phone.mjs";

const EXIT_NO_COMMAND = 127;

const { values, positionals } = cli({
  usage: "serve.mjs --dir <folder> -- <command...>",
  options: { dir: { type: "string" } },
  positionals: [1, Infinity],
  help: `
Serves a folder of the Mac to the Obsidian page of the held phone while
<command> runs, and then stops. The command gets the address that the page
uses in PHONE_SERVER_URL (it ends in /). Run it inside
pnpm device-slot run --device pixel|iphone|ipad.

  Android: a server on 127.0.0.1 and adb reverse of its port, removed at the
           end. The Pixel could not reach the Mac's LAN address (2026-12-11).
  iPhone:  a server on the Mac's LAN address. On the first request, iOS asks
           for Local Network access for Obsidian, and the macOS firewall asks
           to let node accept incoming connections; until the owner allows
           both, requests fail as offline.

The server answers GET and HEAD with Access-Control-Allow-Origin: *, so the
page can use requestUrl or fetch. Pass the address to page code with
eval.mjs --env PHONE_SERVER_URL.

Example:
  pnpm device-slot run --device iphone -- node .agents/skills/obsidian-debug-mobile/scripts/serve.mjs \\
    --dir .scratch/files -- node .agents/skills/obsidian-debug-mobile/scripts/eval.mjs \\
    --env PHONE_SERVER_URL .scratch/fetch.js

To put files in the vault, use vault.mjs push. To install a plugin build, use
install.mjs.`,
  exits: {
    "<n>": "the exit code of <command>",
    1: "the server could not start",
    [EXIT_NO_COMMAND]: "<command> is not a program on this Mac",
  },
});

if (!values.dir || !(await stat(values.dir).catch(() => null))?.isDirectory()) fail("--dir <folder> must name a folder of the Mac", EXIT_USAGE);
const device = await heldDevice();
let code;
{
  await using server = await serveFolder(device, values.dir);
  console.error("serving " + values.dir + " at " + server.url);
  process.env.PHONE_SERVER_URL = server.url;
  const [command, ...args] = positionals;
  const child = spawn(command, args, { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  const ended = await new Promise((done) => {
    child.on("error", (error) => done({ error }));
    child.on("close", (exit, signal) => done({ exit, signal }));
  });
  if (ended.error) {
    console.error("serve.mjs: " + command + " is not a program on this Mac (" + ended.error.code + "): after --, give a program on PATH or the path of one");
    code = EXIT_NO_COMMAND;
  } else {
    code = ended.exit ?? 128 + ({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1 }[ended.signal] ?? 0);
  }
}
process.exitCode = code;
