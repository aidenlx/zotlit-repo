import { readFile } from "node:fs/promises";
import { obsidianPage } from "./held-device.mjs";
const [file, timeoutArg] = process.argv.slice(2);
const timer = setTimeout(() => { console.log("TIMEOUT"); process.exit(1); }, Number(timeoutArg ?? 120) * 1000);
const page = await obsidianPage().catch((error) => {
  console.log("ERROR " + error.message);
  process.exit(1);
});
const code = file === "-" ? await new Response(process.stdin).text() : await readFile(file, "utf8");
const socket = new WebSocket(page);
socket.addEventListener("open", () => socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: code, returnByValue: true, awaitPromise: true } })));
socket.addEventListener("message", ({ data }) => {
  const r = JSON.parse(data);
  if (r.id !== 1) return;
  clearTimeout(timer);
  const v = r.result?.result?.value;
  if (r.result?.exceptionDetails) process.exitCode = 1;
  console.log(r.result?.exceptionDetails ? "ERROR " + JSON.stringify(r.result.exceptionDetails).slice(0, 800) : typeof v === "string" ? v : JSON.stringify(v));
  socket.close();
});
