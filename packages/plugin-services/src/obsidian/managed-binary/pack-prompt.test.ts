import { expect, it } from "vitest";

import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";

import type { PackInstallState } from "./pack-install.ts";
import type { PackButton } from "./pack-prompt.ts";
import { packPrompt } from "./pack-prompt.ts";

it.each<
  [PackBinaryStatus | null, PackInstallState, PackButton["does"] | undefined]
>([
  [{ kind: "pack-absent" }, "idle", "install"],
  [{ kind: "pack-outdated" }, "idle", "install"],
  [{ kind: "pack-damaged" }, "idle", "install"],
  [{ kind: "plugin-outdated" }, "idle", "open-plugin-page"],
  [{ kind: "ready", version: "1.0.0" }, "idle", "open-pack-page"],
  [{ kind: "ready", version: "1.0.0" }, "installing", "open-pack-page"],
  [{ kind: "pack-absent" }, "installing", undefined],
  [{ kind: "pack-absent" }, "failed", "install"],
  [null, "failed", "install"],
  [null, "idle", undefined],
])(
  "for %o while the install is %s, the button does %s",
  (status, install, does) => {
    expect(packPrompt(status, install).button?.does).toBe(does);
  },
);
