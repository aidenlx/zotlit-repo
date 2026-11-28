import { Effect, Layer, Option } from "effect";

import { VaultDisk, VaultDiskOption } from "#obsidian-vault-disk.ts";

export interface TestVaultDiskOptions {
  readonly basePath?: string;
}

export function testVaultDisk(
  options: TestVaultDiskOptions = {},
): VaultDisk["Service"] {
  const basePath = options.basePath ?? "/vault";
  return VaultDisk.of({
    basePath,
    fullPath: (path) => Effect.succeed(`${basePath}/${path}`),
    reconcileFile: () => Effect.void,
  });
}

export function layerTestVaultDisk(
  options?: TestVaultDiskOptions,
): Layer.Layer<VaultDisk | VaultDiskOption> {
  const disk = testVaultDisk(options);
  return Layer.merge(
    Layer.succeed(VaultDisk, disk),
    Layer.succeed(VaultDiskOption, Option.some(disk)),
  );
}

export const layerNoVaultDisk: Layer.Layer<VaultDiskOption> = Layer.succeed(
  VaultDiskOption,
  Option.none(),
);
