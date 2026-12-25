import {
  createReadStream,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { loadavg } from "node:os";
import { join, resolve } from "node:path";

// Runs the bundled arms in Chromium with the storage of the online library (opfs-sahpool), in turns.
// Usage: node run-chromium.mjs <plan.json> <out.json>
// Plan: { profile, data, keys, turns, runs: [{ name, bundle, library, mode, rounds, textStart, kinds?, prepare?, levers? }] }
import { args, print } from "./script.ts";

const [planFile, OUT] = args("<plan> <out>");
const plan = JSON.parse(readFileSync(planFile, "utf8"));
const repo = resolve(import.meta.dirname, "../../../..");
const { chromium } = createRequire(join(repo, "apps/obsidian/package.json"))(
  "playwright-core",
);
const TYPES = {
  js: "text/javascript",
  wasm: "application/wasm",
  html: "text/html",
};
const server = createServer((request, response) => {
  const url = decodeURIComponent(new URL(request.url, "http://x").pathname);
  const [, area, ...rest] = url.split("/");
  const path =
    area === "data"
      ? join(plan.data, ...rest)
      : area === "arm"
        ? join(plan.bundles, ...rest)
        : null;
  const headers = {
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
    "cache-control": "no-store",
  };
  if (url === "/")
    return response
      .writeHead(200, { ...headers, "content-type": "text/html" })
      .end("<title>probe</title>");
  if (path === null || !existsSync(path))
    return response.writeHead(404, headers).end();
  response.writeHead(200, {
    ...headers,
    "content-type": TYPES[path.split(".").at(-1)] ?? "application/octet-stream",
    "content-length": statSync(path).size,
  });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${plan.port ?? 41873}`;
server.close();
await new Promise((done) => setTimeout(done, 50));
server.listen(plan.port ?? 41873, "127.0.0.1");
const context = await chromium.launchPersistentContext(plan.profile, {
  headless: true,
});
const keysOf = (file) => JSON.parse(readFileSync(file, "utf8"));
const results = [];
try {
  for (let turn = 0; turn < plan.turns; turn++)
    for (const run of turn % 2 === 0 ? plan.runs : plan.runs.toReversed()) {
      const page = await context.newPage();
      await page.goto(origin);
      const load = loadavg()[0];
      const { name, bundle, keys = plan.keys, ...ask } = run;
      const answer = await page.evaluate(
        ({ bundle, ask }) =>
          new Promise((done, fail) => {
            const worker = new Worker(`/arm/${bundle}/worker.js`, {
              type: "module",
            });
            worker.onerror = (event) => fail(new Error(event.message));
            worker.onmessage = ({ data }) => {
              worker.terminate();
              if (data.error) fail(new Error(data.error));
              else done(data.result);
            };
            worker.postMessage({
              ...ask,
              engine: `/arm/${bundle}/engine.wasm`,
            });
          }),
        { bundle, ask: { ...ask, keys: keysOf(keys) } },
      );
      await page.close();
      results.push({ name, turn, load: [load, loadavg()[0]], ...answer });
      const ms = answer.rows
        .map(
          (row) =>
            row.ms.toSorted((a, b) => a - b)[Math.floor(row.ms.length / 2)],
        )
        .toSorted((a, b) => a - b);
      const at = (p) =>
        ms[Math.min(ms.length - 1, Math.floor(p * ms.length))].toFixed(1);
      print(
        name,
        "turn",
        turn,
        "keys",
        ms.length,
        "p50",
        at(0.5),
        "p95",
        at(0.95),
        "max",
        at(1),
        "peak MiB",
        (Math.max(...answer.rows.map((row) => row.peak)) / 2 ** 20).toFixed(2),
        "load",
        load.toFixed(1),
        loadavg()[0].toFixed(1),
        "import ms",
        Math.round(answer.imported),
      );
      writeFileSync(OUT, JSON.stringify(results));
    }
} finally {
  await context.close();
  server.close();
}
