import { deriveDevVersion } from "./host-build.ts";
import type { PublishedPlugin } from "./plugins.ts";

export const packRelease = (
  { repository }: Pick<PublishedPlugin, "repository">,
  { version, mainBytes }: { version: string; mainBytes: number },
  { dev }: { dev: boolean },
) => ({
  repo: repository,
  version: dev ? deriveDevVersion(version) : version,
  bytes: mainBytes,
});
