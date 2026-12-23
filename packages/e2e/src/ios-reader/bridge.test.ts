import { expect, it, onTestFinished } from "vitest";

import type { Bridge } from "./bridge.ts";
import { startBridge } from "./bridge.ts";

interface Command {
  id: string;
  request: unknown;
}

async function bridge(): Promise<Bridge> {
  const started = await startBridge(async () => undefined);
  onTestFinished(() => started[Symbol.asyncDispose]());
  return started;
}

async function next(origin: string, channel: string): Promise<Command> {
  return (await (await fetch(`${origin}/poll/${channel}`)).json()) as Command;
}

async function answer(origin: string, id: string, value: unknown) {
  await fetch(`${origin}/answer/${id}`, {
    method: "POST",
    body: JSON.stringify({ value }),
  });
}

it("carries a question to the driver that waits, and one that comes before the driver asks", async () => {
  const { origin, ask } = await bridge();
  const polled = next(origin, "driver");
  const first = ask("driver", { tap: 1 }, 5_000);
  const { id, request } = await polled;
  expect(request).toEqual({ tap: 1 });
  await answer(origin, id, "tapped");
  expect(await first).toEqual({ value: "tapped" });

  const second = ask("driver", { tap: 2 }, 5_000);
  const queued = await next(origin, "driver");
  expect(queued.request).toEqual({ tap: 2 });
  await answer(origin, queued.id, "tapped again");
  expect(await second).toEqual({ value: "tapped again" });
});

it("sends the questions after an open only to the page of the new PDF", async () => {
  const { origin, ask } = await bridge();
  const opened = fetch(`${origin}/open`, {
    method: "POST",
    body: JSON.stringify({ pdf: "a b.pdf", timeoutMs: 5_000 }),
  });
  const leaving = await next(origin, "page-0");
  expect(leaving.request).toEqual({ open: "/?load=1&pdf=a+b.pdf" });
  await answer(origin, leaving.id, undefined);
  const ready = await next(origin, "page-1");
  await answer(origin, ready.id, null);
  expect((await opened).status).toBe(200);

  void next(origin, "page-0").catch(() => undefined);
  const asked = ask("page", "zoom", 5_000);
  const command = await next(origin, "page-1");
  expect(command.request).toBe("zoom");
  await answer(origin, command.id, 2);
  expect(await asked).toEqual({ value: 2 });
});

it("answers with the reason when the driver has ended, and names a question that got no answer", async () => {
  const { ask, fail } = await bridge();
  expect(await ask("driver", { tap: 1 }, 10)).toEqual({
    error: 'The simulator gave no answer in 10 ms: {"tap":1}',
  });
  const waiting = ask("driver", { tap: 2 }, 5_000);
  fail("The driver ended");
  expect(await waiting).toEqual({ error: "The driver ended" });
  expect(await ask("page", "zoom", 5_000)).toEqual({
    error: "The driver ended",
  });
});
