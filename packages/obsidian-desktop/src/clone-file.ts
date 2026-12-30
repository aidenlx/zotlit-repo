import type { PlatformError } from "effect";
import { Effect, Schema } from "effect";
import { constants, copyFile } from "node:fs/promises";

import { isErrno, nodeFileSystemCall } from "@zotlit/plugin-kernel/errno.ts";
import type { NativeAddonStatus } from "@zotlit/plugin-kernel/worker/native-addon-status.ts";

import type { NativeAddonExports } from "./native-addon.ts";
import { loadNativeAddon } from "./native-addon.ts";

const UNSUPPORTED_FILESYSTEM = {
  addon: ["ENOTSUP", "EOPNOTSUPP"],
  // A file system without reflinks can also answer EINVAL or EBADF (ioctl_ficlone(2)), or ENOTTY (ioctl(2)).
  ficlone: ["ENOTSUP", "EOPNOTSUPP", "EINVAL", "ENOTTY", "EBADF"],
} as const;

export const CloneRefusalSchema = Schema.Union([
  Schema.Struct({
    reason: Schema.Literal("unsupported-filesystem"),
    code: Schema.Literals(UNSUPPORTED_FILESYSTEM.ficlone),
  }),
  Schema.Struct({
    reason: Schema.Literal("cross-device"),
    code: Schema.Literal("EXDEV"),
  }),
  Schema.Struct({
    reason: Schema.Literal("unsupported-platform"),
    platform: Schema.String,
  }),
  Schema.Struct({
    reason: Schema.Literal("addon-unavailable"),
    detail: Schema.String,
  }),
]);
export type CloneRefusal = typeof CloneRefusalSchema.Type;

export const refusalFacts = (refusal: CloneRefusal) => ({
  reason: refusal.reason,
  ...("code" in refusal && { code: refusal.code }),
});

function refusalText(refusal: CloneRefusal): string {
  switch (refusal.reason) {
    case "unsupported-filesystem":
      return `${refusal.code}: the file system cannot clone files`;
    case "cross-device":
      return `${refusal.code}: the source and the target are on different volumes`;
    case "unsupported-platform":
      return `ZotLit cannot clone files on ${refusal.platform}`;
    case "addon-unavailable":
      return `the ZotLit Native Addon is not available: ${refusal.detail}`;
  }
}

export class CloneUnsupported extends Schema.TaggedError<
  CloneUnsupported,
  { readonly brand: unique symbol }
>()("CloneUnsupported", {
  refusal: CloneRefusalSchema,
  source: Schema.String,
  target: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `${refusalText(this.refusal)}, clone '${this.source}' -> '${this.target}'`;
  }
}

export type CloneMethod =
  | { readonly kind: "addon"; readonly addon: NativeAddonExports }
  | { readonly kind: "ficlone" }
  | { readonly kind: "refused"; readonly refusal: CloneRefusal };

export function cloneMethod(
  status: NativeAddonStatus,
  os: string = process.platform,
): CloneMethod {
  if (os === "linux") return { kind: "ficlone" };
  switch (status.kind) {
    case "ready":
      return { kind: "addon", addon: loadNativeAddon(status.library) };
    case "unsupported-platform":
      return {
        kind: "refused",
        refusal: { reason: "unsupported-platform", platform: status.platform },
      };
    case "failed":
      return {
        kind: "refused",
        refusal: { reason: "addon-unavailable", detail: status.detail },
      };
  }
}

function refusalOf(
  cause: unknown,
  method: keyof typeof UNSUPPORTED_FILESYSTEM,
): CloneRefusal | undefined {
  if (isErrno(cause, "EXDEV")) return { reason: "cross-device", code: "EXDEV" };
  const code = UNSUPPORTED_FILESYSTEM[method].find((candidate) =>
    isErrno(cause, candidate),
  );
  return code && { reason: "unsupported-filesystem", code };
}

export function cloneFile(
  source: string,
  newTarget: string,
  method: CloneMethod,
): Effect.Effect<void, CloneUnsupported | PlatformError.PlatformError> {
  const paths = { source, target: newTarget };
  if (method.kind === "refused")
    return Effect.fail(
      CloneUnsupported.make({ ...paths, refusal: method.refusal }),
    );
  return nodeFileSystemCall("cloneFile", source, () =>
    method.kind === "addon"
      ? method.addon.cloneFile(source, newTarget)
      : copyFile(
          source,
          newTarget,
          constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL,
        ),
  ).pipe(
    Effect.mapError((error) => {
      const { cause } = error;
      const refusal = refusalOf(cause, method.kind);
      return refusal
        ? CloneUnsupported.make({ ...paths, refusal, cause })
        : error;
    }),
  );
}
