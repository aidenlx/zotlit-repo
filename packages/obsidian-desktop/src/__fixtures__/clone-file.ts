import type { CloneMethod, CloneRefusal } from "#clone-file.ts";
import type { NativeAddonExports } from "#native-addon.ts";
import { constants, copyFile } from "node:fs/promises";

export const NO_ADDON: CloneRefusal = {
  reason: "addon-unavailable",
  detail: "no addon in this test",
};

export const refusedClone: CloneMethod = { kind: "refused", refusal: NO_ADDON };

export const clonedBy = (
  cloneFile: NativeAddonExports["cloneFile"],
): CloneMethod => ({ kind: "addon", addon: { cloneFile } });

export const cloneByCopy: CloneMethod = clonedBy((source, target) =>
  copyFile(source, target, constants.COPYFILE_EXCL),
);
