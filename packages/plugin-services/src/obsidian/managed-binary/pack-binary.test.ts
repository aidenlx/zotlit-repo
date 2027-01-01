import { it } from "@effect/vitest";
import { Effect, Option, Stream } from "effect";
import { describe, expect } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { PACK_COMPAT } from "@zotlit/resource-pack/format.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";

import {
  acceptedPins,
  PACK_ENTRY_VERSION,
  packBinary,
  packDevice,
  packFile,
} from "./__fixtures__/managed-binary.ts";
import type { PackBinary, PackBinaryApi } from "./pack-binary.ts";
import { packPrompt } from "./pack-prompt.ts";

const BINARY = new Uint8Array(new TextEncoder().encode("test binary bytes"));
const OTHER = new Uint8Array([1, 2, 3]);
const PINS = await acceptedPins({ "test-binary": BINARY });

interface Started extends Disposable {
  readonly bytes: Uint8Array;
}

const TEST_BINARY: PackBinary<Started> = {
  id: "test-binary",
  label: "Test binary",
  logCategory: ["managed-binary", "test-binary"],
  createEngine: (bytes) =>
    Promise.resolve({ bytes, [Symbol.dispose]: () => undefined }),
};

const NO_START: PackBinary<Started> = {
  ...TEST_BINARY,
  createEngine: () => Promise.reject(new Error("Not a wasm module")),
};

const pack = (
  entries: Readonly<Record<string, Uint8Array<ArrayBuffer>>>,
  compat?: number,
) => Effect.promise(() => packFile(entries, compat));

const textOf = (kind: Exclude<PackBinaryStatus["kind"], "ready" | "failed">) =>
  packPrompt({ kind }, "idle").text;

const read = Effect.fnUntraced(function* (file: Uint8Array | null) {
  const service = yield* packBinary(
    TEST_BINARY,
    packDevice(file, "1.2.0", PINS),
  );
  const status = yield* service.check;
  const engine = yield* service.getEngine.pipe(
    Effect.map((started) => started && [...started.bytes]),
    Effect.catch((error) => Effect.succeed(error.message)),
  );
  return { status, engine };
}, Effect.scoped);

const nextStatus = (
  service: Pick<PackBinaryApi<Started>, "changes">,
  kind: PackBinaryStatus["kind"],
  version?: string,
) =>
  Stream.runHead(
    Stream.filter(
      service.changes,
      (status) =>
        status.kind === kind &&
        (version === undefined ||
          (status.kind === "ready" && status.version === version)),
    ),
  ).pipe(Effect.map((found) => Option.getOrThrow(found)));

describe("a Managed Binary from an installed pack", () => {
  it.effect("is ready from an installed pack and starts from its bytes", () =>
    Effect.gen(function* () {
      const file = yield* pack({ "test-binary": BINARY });

      const readout = yield* read(file);
      expect(readout).toEqual({
        status: { kind: "ready", version: "1.2.0" },
        engine: [...BINARY],
      });
    }),
  );

  it.effect("reports no installed pack as pack-absent", () =>
    Effect.gen(function* () {
      const readout = yield* read(null);
      expect(readout).toEqual({
        status: { kind: "pack-absent" },
        engine: textOf("pack-absent"),
      });
    }),
  );

  it.effect(
    "reports a pack below its compatibility integer as pack-outdated",
    () =>
      Effect.gen(function* () {
        const file = yield* pack({ "test-binary": BINARY }, PACK_COMPAT - 1);

        const readout = yield* read(file);
        expect(readout).toEqual({
          status: { kind: "pack-outdated" },
          engine: textOf("pack-outdated"),
        });
      }),
  );

  it.effect("reports a pack without the entry as pack-outdated", () =>
    Effect.gen(function* () {
      const file = yield* pack({ "other-binary": BINARY });

      expect((yield* read(file)).status).toEqual({
        kind: "pack-outdated",
      });
    }),
  );

  it.effect(
    "reports a pack above its compatibility integer as plugin-outdated",
    () =>
      Effect.gen(function* () {
        const file = yield* pack({ "test-binary": BINARY }, PACK_COMPAT + 1);

        const readout = yield* read(file);
        expect(readout).toEqual({
          status: { kind: "plugin-outdated" },
          engine: textOf("plugin-outdated"),
        });
      }),
  );

  it.effect("reports a pack with a changed entry byte as pack-damaged", () =>
    Effect.gen(function* () {
      const file = yield* pack({ "test-binary": BINARY });
      const at = file.length - 8;
      file[at] = file[at] === 0x41 ? 0x42 : 0x41;

      const readout = yield* read(file);
      expect(readout).toEqual({
        status: { kind: "pack-damaged" },
        engine: textOf("pack-damaged"),
      });
    }),
  );

  it.effect.each([
    ["the accepted version", PACK_ENTRY_VERSION, "pack-damaged"],
    ["an older version", "0.9.0", "pack-outdated"],
    ["a newer version", "1.10.0", "plugin-outdated"],
  ] as const)(
    "refuses an entry without the accepted hash that states %s as %s",
    ([, upstreamVersion, kind]) =>
      Effect.gen(function* () {
        const file = yield* Effect.promise(async () =>
          writePack({
            entries: [
              {
                name: "test-binary",
                bytes: OTHER,
                sha256: await sha256Hex(OTHER),
                upstreamVersion,
              },
            ],
          }),
        );

        const readout = yield* read(file);
        expect(readout).toEqual({
          status: { kind },
          engine: textOf(kind),
        });
      }),
  );

  it.effect("reports a file that is no pack as pack-damaged", () =>
    Effect.gen(function* () {
      const file = new TextEncoder().encode("module.exports = {};\n");

      expect((yield* read(file)).status).toEqual({
        kind: "pack-damaged",
      });
    }),
  );
});

describe("a Managed Binary of the Pandoc pack", () => {
  it.effect("needs each entry that its engine starts from", () =>
    Effect.gen(function* () {
      const entries = { "test-binary": BINARY, "test-script": OTHER };
      const pins = yield* Effect.promise(() => acceptedPins(entries));
      const partial = yield* pack({ "test-binary": BINARY });
      const device = packDevice(partial, "1.0.0", pins);
      const started: Uint8Array[][] = [];
      const service = yield* packBinary(
        {
          ...TEST_BINARY,
          companions: ["test-script"],
          createEngine: (...files) => {
            started.push(files);
            return TEST_BINARY.createEngine(...files);
          },
        },
        device,
      );

      const refused = yield* Effect.flip(service.getEngine);
      expect(refused.status).toEqual({
        kind: "pack-outdated",
      });
      const whole = yield* pack(entries);
      device.put(whole);
      yield* service.getEngine;
      expect(started).toEqual([[BINARY, OTHER]]);
    }).pipe(Effect.scoped),
  );

  it.effect("releases the engine when its last borrow ends", () =>
    Effect.gen(function* () {
      const file = yield* pack({ "test-binary": BINARY });
      let released = 0;
      const service = yield* packBinary(
        {
          ...TEST_BINARY,
          createEngine: (bytes) =>
            Promise.resolve({
              bytes,
              [Symbol.dispose]: () => {
                released += 1;
              },
            }),
        },
        packDevice(file, "1.0.0", PINS),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const first = yield* service.getEngine;
          const second = yield* Effect.scoped(service.getEngine);
          expect(second).toBe(first);
          expect(released).toBe(0);
        }),
      );
      expect(released).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("reports a verified binary that does not start as failed", () =>
    Effect.gen(function* () {
      const file = yield* pack({ "test-binary": BINARY });
      const service = yield* packBinary(
        NO_START,
        packDevice(file, "1.0.0", PINS),
      );

      const error = yield* Effect.flip(service.getEngine);
      expect(error.message).toContain("Not a wasm module");
      expect(error.status).toEqual({
        kind: "failed",
        detail: "Not a wasm module",
        restartable: true,
      });
      const head = yield* Stream.runHead(service.changes);
      expect(head).toMatchObject({
        value: { kind: "failed", detail: "Not a wasm module" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect.each([["no pack", null, { kind: "pack-absent" }]] as const)(
    "fails a borrow with the status of the refusal for %s",
    ([, file, status]) =>
      Effect.gen(function* () {
        const service = yield* packBinary(
          TEST_BINARY,
          packDevice(file, "1.0.0", PINS),
        );

        expect((yield* Effect.flip(service.getEngine)).status).toEqual(status);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a failed start as the status of the accepted bytes in a later status read, until the pack gives no accepted bytes",
    () =>
      Effect.gen(function* () {
        const packResult = yield* pack({ "test-binary": BINARY });
        const device = packDevice(packResult, "1.0.0", PINS);
        const service = yield* packBinary(
          {
            ...TEST_BINARY,
            createEngine: () => Promise.reject(new Error("Not a wasm module")),
          },
          device,
        );
        const failed = {
          kind: "failed",
          detail: "Not a wasm module",
          restartable: true,
        };

        yield* Effect.flip(service.getEngine);
        const checkResult = yield* service.check;
        expect(checkResult).toEqual(failed);
        const current = yield* service.current;
        expect(current).toEqual(failed);

        const samePack = yield* pack({ "test-binary": BINARY });
        device.put(samePack, "1.3.0");
        const samePackCheck = yield* service.check;
        expect(samePackCheck).toEqual(failed);
        const otherPack = yield* pack({ "test-binary": OTHER });
        device.put(otherPack, "1.3.0");
        const otherPackCheck = yield* service.check;
        expect(otherPackCheck).toEqual({ kind: "pack-damaged" });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "joins status reads that run at the same time into one read of the pack",
    () =>
      Effect.gen(function* () {
        const packResult = yield* pack({ "test-binary": BINARY });
        const device = packDevice(packResult, "1.0.0", PINS);
        let reads = 0;
        const service = yield* packBinary(TEST_BINARY, {
          ...device,
          open: (path) => {
            const range = device.open(path);
            return (offset, length) => {
              if (offset === 0) reads += 1;
              return range(offset, length);
            };
          },
        });

        const statuses = yield* Effect.all(
          [service.check, service.check, service.check],
          { concurrency: "unbounded" },
        );

        expect(statuses).toEqual(
          Array.from({ length: 3 }, () => ({
            kind: "ready",
            version: "1.0.0",
          })),
        );
        expect(reads).toBe(1);
        yield* service.check;
        expect(reads).toBe(2);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "states where the binary stands with no read of the pack file",
    () =>
      Effect.gen(function* () {
        const device = packDevice(null, "1.0.0", PINS);
        let reads = 0;
        const service = yield* packBinary(TEST_BINARY, {
          ...device,
          open: (path) => {
            reads += 1;
            return device.open(path);
          },
        });

        const current = yield* service.current;
        expect(current).toEqual({ kind: "pack-absent" });
        const head = yield* Stream.runHead(service.changes);
        expect(head).toMatchObject({
          value: { kind: "pack-absent" },
        });
        const packResult = yield* pack({ "test-binary": BINARY });
        device.put(packResult, "1.3.0");
        const beforeRead = yield* service.current;
        expect(beforeRead).toBeNull();
        expect(reads).toBe(0);

        yield* service.getEngine;
        const afterRead = yield* service.current;
        expect(afterRead).toEqual({
          kind: "ready",
          version: "1.3.0",
        });
        expect(reads).toBe(1);
        device.put(null);
        const afterUninstall = yield* service.current;
        expect(afterUninstall).toEqual({ kind: "pack-absent" });
      }).pipe(Effect.scoped),
  );

  it.effect("keeps the refusal of the last read until the next read", () =>
    Effect.gen(function* () {
      const packResult = yield* pack(
        { "test-binary": BINARY },
        PACK_COMPAT - 1,
      );
      const device = packDevice(packResult, "1.0.0", PINS);
      const service = yield* packBinary(TEST_BINARY, device);

      const current = yield* service.current;
      expect(current).toBeNull();
      yield* Effect.flip(service.getEngine);
      const afterRefusal = yield* service.current;
      expect(afterRefusal).toEqual({ kind: "pack-outdated" });
      const acceptedPack = yield* pack({ "test-binary": BINARY });
      device.put(acceptedPack);
      const afterInstall = yield* service.current;
      expect(afterInstall).toEqual({ kind: "pack-outdated" });
      yield* service.check;
      const afterCheck = yield* service.current;
      expect(afterCheck).toEqual({
        kind: "ready",
        version: "1.0.0",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("follows a pack that Obsidian installs during the session", () =>
    Effect.gen(function* () {
      const device = packDevice(null, "1.0.0", PINS);
      const service = yield* packBinary(TEST_BINARY, device);
      const current = yield* service.current;
      expect(current).toEqual({ kind: "pack-absent" });

      const packResult = yield* pack({ "test-binary": BINARY });
      device.put(packResult, "1.3.0");
      device.announce();

      const nextStatusResult = yield* nextStatus(service, "ready");
      expect(nextStatusResult).toEqual({
        kind: "ready",
        version: "1.3.0",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("closes each notice of the pack when the pack is ready", () =>
    Effect.gen(function* () {
      const device = packDevice(null, "1.0.0", PINS);
      const notifier = testNotifier();
      const service = yield* packBinary(TEST_BINARY, device, notifier);
      const hidden = () => notifier.notices.map((notice) => notice.hidden);
      yield* service.showNotice({ kind: "pack-absent" }, "Export");
      yield* service.install;
      yield* service.check;
      expect(hidden()).toEqual([false, false]);

      const packResult = yield* pack({ "test-binary": BINARY });
      device.put(packResult);
      device.announce();
      yield* nextStatus(service, "ready");

      expect(hidden()).toEqual([true, true]);
    }).pipe(Effect.scoped),
  );

  it.effect("follows a pack that Obsidian removes during the session", () =>
    Effect.gen(function* () {
      const packResult = yield* pack({ "test-binary": BINARY });
      const device = packDevice(packResult, "1.0.0", PINS);
      const service = yield* packBinary(TEST_BINARY, device);
      yield* service.check;

      device.put(null);
      device.announce();

      const nextStatusResult = yield* nextStatus(service, "pack-absent");
      expect(nextStatusResult).toEqual({
        kind: "pack-absent",
      });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "states the status of a pack that Obsidian replaces before any read",
    () =>
      Effect.gen(function* () {
        const packResult = yield* pack({ "test-binary": BINARY });
        const device = packDevice(packResult, "1.0.0", PINS);
        const service = yield* packBinary(TEST_BINARY, device);

        const newerPack = yield* pack(
          { "test-binary": BINARY },
          PACK_COMPAT + 1,
        );
        device.put(newerPack);
        device.announce();

        const nextStatusResult = yield* nextStatus(service, "plugin-outdated");
        expect(nextStatusResult).toEqual({
          kind: "plugin-outdated",
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "starts the next borrow from the pack that replaced the one its engine started from",
    () =>
      Effect.gen(function* () {
        const packResult = yield* pack({ "test-binary": BINARY });
        const device = packDevice(packResult, "1.0.0", PINS);
        const service = yield* packBinary(TEST_BINARY, device);
        const first = yield* service.getEngine;

        const replacementPack = yield* pack({ "test-binary": BINARY });
        device.put(replacementPack, "1.3.0");
        device.announce();
        yield* nextStatus(service, "ready", "1.3.0");

        const next = yield* service.getEngine;
        expect(next).not.toBe(first);
        expect([...(next?.bytes ?? [])]).toEqual([...BINARY]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "logs an engine that does not release, and starts an engine for the next borrow",
    () =>
      Effect.gen(function* () {
        const logs = yield* Effect.acquireRelease(
          Effect.sync(() => captureLogRecords()),
          (captured) => Effect.sync(captured.release),
        );
        const packResult = yield* pack({ "test-binary": BINARY });
        const device = packDevice(packResult, "1.0.0", PINS);
        const service = yield* packBinary(
          {
            ...TEST_BINARY,
            createEngine: (bytes) =>
              Promise.resolve({
                bytes,
                [Symbol.dispose]: () => {
                  throw new Error("The engine holds a lock");
                },
              }),
          },
          device,
        );
        yield* Effect.scoped(service.getEngine);

        expect(
          logs.records
            .filter(({ level }) => level === "error")
            .map(({ rawMessage, properties }) => ({
              rawMessage,
              error: (properties["error"] as Error).message,
            })),
        ).toEqual([
          {
            rawMessage: "Could not release the binary engine",
            error: "The engine holds a lock",
          },
        ]);
        expect([
          ...((yield* Effect.scoped(service.getEngine))?.bytes ?? []),
        ]).toEqual([...BINARY]);
      }).pipe(Effect.scoped),
  );
});
