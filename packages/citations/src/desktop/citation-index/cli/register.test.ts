import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { expect } from "vitest";

import { fakeCliHost } from "@zotlit/obsidian-kit/__fixtures__/cli-host.ts";
import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { layerTestVaultDisk } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault-disk.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { layerCitationsCli } from "./register.ts";

import { CitationIndex } from "#obsidian/citation-index/service.ts";

it.effect("publishes the citation commands", () =>
  Effect.gen(function* () {
    const { host, commands } = fakeCliHost();
    yield* Layer.build(
      layerCitationsCli.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerTestVaultDisk(),
            layerTestObsidianEnv(),
            Layer.succeed(
              PluginHost,
              stubService<PluginHost["Service"]>("PluginHost", host),
            ),
            Layer.mock(CitationIndex, {}),
            Layer.mock(ZoteroReads, {
              reads: stubService<ZoteroReads["Service"]["reads"]>(
                "ZoteroReadsApi",
                {},
              ),
            }),
          ),
        ),
      ),
    );
    expect(commands.size).toBe(4);
  }).pipe(Effect.scoped),
);
