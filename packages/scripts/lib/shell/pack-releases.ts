import { deriveDevVersion } from "./host-build.ts";
import type { PublishedPlugin } from "./plugins.ts";

/** The release of a pack that a build of ZotLit or ZotLit Reader installs. A development build names the version of the development pack. */
export const packRelease = (
  { repository }: Pick<PublishedPlugin, "repository">,
  { version, mainBytes }: { version: string; mainBytes: number },
  { dev }: { dev: boolean },
) => ({
  repo: repository,
  version: dev ? deriveDevVersion(version) : version,
  bytes: mainBytes,
});
