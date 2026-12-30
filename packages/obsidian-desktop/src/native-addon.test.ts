import { constants } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NativeAddonExports } from "./native-addon.ts";
import { loadNativeAddon } from "./native-addon.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

function loadedWith(
  cloneFile: NativeAddonExports["cloneFile"],
): NativeAddonExports {
  vi.spyOn(process, "dlopen").mockImplementation((module) => {
    Object.assign(module, { exports: { cloneFile } });
  });
  return loadNativeAddon("/bin/addon.node");
}

describe("cloneFile of the Native Addon", () => {
  it("rejects with the shape of a file system error of Node", async () => {
    const errno = constants.errno.EEXIST;
    const { cloneFile } = loadedWith(() =>
      Promise.reject(Object.assign(new Error("File exists"), { errno })),
    );
    await expect(cloneFile("/a.pdf", "/b.pdf")).rejects.toMatchObject({
      message: "EEXIST: File exists, clonefile '/a.pdf' -> '/b.pdf'",
      errno,
      code: "EEXIST",
      syscall: "clonefile",
      path: "/a.pdf",
      dest: "/b.pdf",
    });
  });

  it("names an errno that libuv has no name for", async () => {
    const errno = constants.errno.EDEADLK;
    const { cloneFile } = loadedWith(() =>
      Promise.reject(
        Object.assign(new Error("Resource deadlock avoided"), { errno }),
      ),
    );
    await expect(cloneFile("/a.pdf", "/b.pdf")).rejects.toMatchObject({
      code: "EDEADLK",
    });
  });

  it("refuses a path with a null byte as Node does, and creates no file", async () => {
    const created: string[] = [];
    const { cloneFile } = loadedWith(async (_source, target) => {
      created.push(target);
    });
    for (const [source, target] of [
      ["/a.pdf\0.txt", "/b.pdf"],
      ["/a.pdf", "/b.pdf\0.txt"],
    ] as const) {
      const refused = cloneFile(source, target);
      await expect(refused).rejects.toBeInstanceOf(TypeError);
      await expect(refused).rejects.toMatchObject({
        code: "ERR_INVALID_ARG_VALUE",
      });
    }
    expect(created).toEqual([]);
  });
});
