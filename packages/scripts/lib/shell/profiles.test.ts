import { describe, expect, it } from "vitest";

import type { PublishedPlugin } from "./plugins.ts";
import { PUBLISHED_PLUGINS } from "./plugins.ts";

describe("the profile of a published plugin", () => {
  it.each(Object.entries<PublishedPlugin>(PUBLISHED_PLUGINS))(
    "%s: the bundle package publishes each file the shell's build writes",
    (_name, { profile }) => {
      expect(profile.builtFiles).toContain("main.js");
      expect(profile.bundlePackage.files).toEqual(
        expect.arrayContaining([...profile.builtFiles]),
      );
    },
  );
});
