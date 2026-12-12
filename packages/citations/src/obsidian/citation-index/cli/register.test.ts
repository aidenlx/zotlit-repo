import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { expect } from "vitest";

import { fakeCliHost } from "@zotlit/obsidian-kit/__fixtures__/cli-host.ts";
import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import {
  layerNoVaultDisk,
  layerTestVaultDisk,
} from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault-disk.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { layerCitationsCli, registerCitationsCli } from "./register.ts";

import { CitationIndex } from "#obsidian/citation-index/service.ts";

it.effect("publishes all citation commands and their parameter help", () =>
  Effect.gen(function* () {
    const { host, command, commands } = fakeCliHost();
    type RegistrationDeps = Parameters<typeof registerCitationsCli>[1];
    registerCitationsCli(host, {
      vaultName: "Test Vault",
      vaultDisk: stubService<RegistrationDeps["vaultDisk"]>("VaultDisk", {}),
      citationIndex: stubService<RegistrationDeps["citationIndex"]>(
        "CitationIndex",
        {},
      ),
      readSource: Effect.succeed(null),
    });
    expect([...commands.keys()]).toEqual([
      "zotlit:annotation-uses",
      "zotlit:cited-by",
      "zotlit:references",
      "zotlit:citations-guide",
    ]);
    expect(command("zotlit:references").flags).toMatchObject({
      file: { required: true, value: "<vault-path>" },
    });
    expect(command("zotlit:annotation-uses").flags).toMatchObject({
      key: { required: true, value: "<annotation-key>" },
    });
    expect(command("zotlit:cited-by").flags).toHaveProperty("citekey");
    const handler = yield* command("zotlit:citations-guide").handler(
      cliInput({}),
    );
    expect(handler).toContain("ZOTLIT-CITATIONS(1)");
  }),
);

const commandsRegisteredOver = (disk: typeof layerNoVaultDisk) =>
  Effect.gen(function* () {
    const { host, commands } = fakeCliHost();
    yield* Layer.build(
      layerCitationsCli.pipe(
        Layer.provide(
          Layer.mergeAll(
            disk,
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
    return [...commands.keys()];
  }).pipe(Effect.scoped);

it.effect(
  "publishes the citation commands where the vault has a folder on disk",
  () =>
    Effect.gen(function* () {
      const commandsRegisteredOverResult =
        yield* commandsRegisteredOver(layerTestVaultDisk());
      expect(commandsRegisteredOverResult).toHaveLength(4);
    }),
);

it.effect(
  "publishes no citation command where the vault has no folder on disk",
  () =>
    Effect.gen(function* () {
      const commandsRegisteredOverResult =
        yield* commandsRegisteredOver(layerNoVaultDisk);
      expect(commandsRegisteredOverResult).toEqual([]);
    }),
);
