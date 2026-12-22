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
import { layerVaultFrom } from "@zotlit/obsidian-kit/obsidian-vault.ts";

import { reportClearLogFile, saveLogArchive } from "./settings-rows.ts";

const LOG = ".obsidian/plugins/zotlit/zotlit.log";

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

  it.effect(
    "keeps the log file and shows no notice when the clear is cancelled",
    () =>
      Effect.gen(function* () {
        const file = { text: '{"message":"kept"}\n' };
        const notifier = testNotifier();
        yield* reportClearLogFile(
          {
            write: async (_path, data) => {
              file.text = data;
            },
          },
          LOG,
          Effect.succeed(false),
        ).pipe(Effect.provide(notifier.layer));
        expect(file.text).toBe('{"message":"kept"}\n');
        expect(notifier.notices).toEqual([]);
      }),
  );
});
