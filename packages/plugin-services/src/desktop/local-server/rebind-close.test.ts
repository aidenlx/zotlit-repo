import { Stream } from "effect";
import { EventEmitter } from "node:events";
import { Server } from "node:http";
import { expect, it, vi } from "vitest";

import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";

import { buildLocalServer } from "./__fixtures__/local-server.ts";

import { platformSettings } from "#__fixtures__/platform-settings.ts";

it("closing waits for a rebind that has started", async () => {
  const stack = new AsyncDisposableStack();
  const service = await buildLocalServer(
    {
      definition: platformSettings,
      overrides: { "server.enabled": true, "server.port": 0 },
    },
    stack,
  );
  await new Promise<void>((resolve) => {
    const off = subscribe(
      service.runtime,
      service.server.effectivePortChanges,
      (port) => {
        if (port === null) return;
        off();
        resolve();
      },
    );
  });

  const { promise: gate, resolve: release } = Promise.withResolvers<void>();
  const stopped = new Promise<void>((resolve) => {
    const off = subscribe(
      service.runtime,
      Stream.drop(service.server.effectivePortChanges, 1),
      (port) => {
        if (port !== null) return;
        off();
        resolve();
      },
    );
  });
  service.runtime.runSync(service.settings.update({ "server.enabled": false }));
  await stopped;
  const { promise: opened, resolve: onListening } =
    Promise.withResolvers<Server>();
  using listening = vi
    .spyOn(Server.prototype, "emit")
    .mockImplementation(function (
      this: Server,
      event: string | symbol,
      ...args: unknown[]
    ) {
      if (event === "listening") {
        onListening(this);
        void gate.then(() =>
          EventEmitter.prototype.emit.call(this, event, ...args),
        );
        return true;
      }
      return EventEmitter.prototype.emit.call(this, event, ...args);
    });
  service.runtime.runSync(service.settings.update({ "server.enabled": true }));
  const rebound = await opened;
  listening.mockRestore();

  const closing = stack.disposeAsync();
  release();
  await closing;
  expect(rebound.listening).toBe(false);
});
