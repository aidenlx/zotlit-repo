import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { strFromU8, unzipSync } from "fflate";
import { afterEach } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { layerVaultFrom, Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { FileNotFound } from "@zotlit/plugin-kernel/vault-errors.ts";

import { saveLogArchive } from "./settings-rows.ts";

const LOG = ".obsidian/plugins/zotlit/zotlit.log";

const failureOf = <E>(
  effect: Effect.Effect<void, E, Vault | Notifier>,
  vault: Partial<Vault["Service"]>,
) =>
  effect.pipe(
    Effect.provideService(Vault, stubService<Vault["Service"]>("Vault", vault)),
    Effect.provideService(Notifier, testNotifier().service),
    Effect.flip,
  );

afterEach(() => resetMockPlatform());

describe("log file actions", () => {
  it.effect("saves the log as a zip file in the vault root on mobile", () =>
    Effect.gen(function* () {
      setMockPlatform({ isMobile: true });
      const source = new MemoryVault();
      source.add(LOG, '{"message":"hello"}\n');
      const notifier = testNotifier();
      yield* saveLogArchive(LOG).pipe(
        Effect.provide([layerVaultFrom(source), notifier.layer]),
      );
      const names = [...source.binaries.keys()];
      expect(names).toEqual([
        expect.stringMatching(/^zotlit-logs-\d{8}-\d{6}\.zip$/),
      ]);
      const entries = unzipSync(
        new Uint8Array(source.binaries.get(names[0]!)!),
      );
      expect(Object.keys(entries)).toEqual(["zotlit.log.jsonl"]);
      expect(strFromU8(entries["zotlit.log.jsonl"]!)).toBe(
        '{"message":"hello"}\n',
      );
    }),
  );

  it.effect("fails the export with the log file it cannot read", () =>
    Effect.gen(function* () {
      const failure = yield* failureOf(saveLogArchive(LOG), {
        readPath: (path) =>
          Effect.fail(FileNotFound.make({ path, cause: null })),
      });
      expect(failure).toBeInstanceOf(FileNotFound);
      expect(failure).toMatchObject({ path: LOG });
    }),
  );
});
