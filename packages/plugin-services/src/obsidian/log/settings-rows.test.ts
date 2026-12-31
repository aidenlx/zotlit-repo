import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { strFromU8, unzipSync } from "fflate";

import { savedFiles } from "@zotlit/host-files/__fixtures__/host-files.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { layerVaultFrom } from "@zotlit/obsidian-kit/obsidian-vault.ts";

import { reportClearLogFile, saveLogArchive } from "./settings-rows.ts";

const LOG = ".obsidian/plugins/zotlit/zotlit.log";

describe("log file actions", () => {
  it.effect("saves the log as a zip file", () =>
    Effect.gen(function* () {
      const source = new MemoryVault();
      source.add(LOG, '{"message":"hello"}\n');
      const saved = savedFiles();
      yield* saveLogArchive(LOG).pipe(
        Effect.provide([layerVaultFrom(source), saved.layer]),
      );
      expect(saved.files.map(({ name }) => name)).toEqual([
        expect.stringMatching(/^zotlit-logs-\d{8}-\d{6}\.zip$/),
      ]);
      const entries = unzipSync(saved.files[0]!.bytes);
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
