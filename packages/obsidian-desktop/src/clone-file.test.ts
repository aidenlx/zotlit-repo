import { it } from "@effect/vitest";
import { Effect } from "effect";
import { constants, copyFile } from "node:fs/promises";
import { beforeEach, describe, expect, vi } from "vitest";

import { clonedBy } from "./__fixtures__/clone-file.ts";
import type { CloneMethod, CloneRefusal } from "./clone-file.ts";
import { cloneFile, cloneMethod } from "./clone-file.ts";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  copyFile: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

const SOURCE = "/zotero/storage/IMG12345/paper.pdf";
const TARGET = "/vault/Attachments/paper.pdf";

const systemError = (code: string) =>
  Object.assign(new Error(`${code}: from the system`), { code });

const failing = (code: string): CloneMethod =>
  clonedBy(() => Promise.reject(systemError(code)));

const failureOf = (method: CloneMethod) =>
  Effect.flip(cloneFile(SOURCE, TARGET, method));

describe("cloneFile", () => {
  it.effect.each<[string, CloneRefusal]>([
    ["ENOTSUP", { reason: "unsupported-filesystem", code: "ENOTSUP" }],
    ["EOPNOTSUPP", { reason: "unsupported-filesystem", code: "EOPNOTSUPP" }],
    ["EXDEV", { reason: "cross-device", code: "EXDEV" }],
  ])("names %s of the Native Addon as the refusal", ([code, refusal]) =>
    Effect.gen(function* () {
      const error = yield* failureOf(failing(code));
      expect(error).toMatchObject({
        _tag: "CloneUnsupported",
        refusal,
        source: SOURCE,
        target: TARGET,
        cause: { code },
      });
      expect(error.message).toContain(code);
      expect(error.message).toContain(`'${SOURCE}' -> '${TARGET}'`);
    }),
  );

  it.effect.each<[string, string]>([
    ["EEXIST", "AlreadyExists"],
    ["ENOENT", "NotFound"],
    ["EACCES", "PermissionDenied"],
    ["ENOSPC", "Unknown"],
    ["EINVAL", "Unknown"],
  ])("gives %s of the Native Addon as the system's error", ([code, reason]) =>
    Effect.gen(function* () {
      const error = yield* failureOf(failing(code));
      expect(error).toMatchObject({
        _tag: "PlatformError",
        reason: { _tag: reason },
        cause: { code },
      });
    }),
  );

  it.effect.each(["ENOTSUP", "EOPNOTSUPP", "EINVAL", "ENOTTY", "EBADF"])(
    "takes %s of a forced clone on Linux as a file system without clones",
    (code) =>
      Effect.gen(function* () {
        vi.mocked(copyFile).mockRejectedValueOnce(systemError(code));
        const error = yield* failureOf({ kind: "ficlone" });
        expect(error).toMatchObject({
          _tag: "CloneUnsupported",
          refusal: { reason: "unsupported-filesystem", code },
        });
        expect(copyFile).toHaveBeenCalledExactlyOnceWith(
          SOURCE,
          TARGET,
          constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL,
        );
      }),
  );
});

describe("cloneMethod", () => {
  it.each([
    [
      "a platform without an addon",
      { kind: "unsupported-platform", platform: "Windows x64" },
      { reason: "unsupported-platform", platform: "Windows x64" },
    ],
    [
      "an addon that did not load",
      { kind: "failed", detail: "code signature invalid" },
      { reason: "addon-unavailable", detail: "code signature invalid" },
    ],
  ] as const)("refuses with the cause for %s", (_case, status, refusal) => {
    expect(cloneMethod(status, "darwin")).toEqual({ kind: "refused", refusal });
  });

  it("clones with the system call of Node on Linux", () => {
    expect(
      cloneMethod(
        { kind: "unsupported-platform", platform: "Linux x64" },
        "linux",
      ),
    ).toEqual({ kind: "ficlone" });
  });
});
