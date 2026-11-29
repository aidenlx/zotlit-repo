import { describe, expect, it } from "vitest";

import {
  elfRequirements,
  linuxFailures,
  peImports,
  windowsFailures,
} from "./requirements.ts";

const OURS_X64 = `
Dynamic Section:
  NEEDED       libgcc_s.so.1
  NEEDED       libc.so.6
  INIT         0x0000000000001000

Version References:
  required from libgcc_s.so.1:
    0x0b792650 0x00 04 GCC_3.0
  required from libc.so.6:
    0x06969194 0x00 03 GLIBC_2.14
    0x09691a75 0x00 02 GLIBC_2.2.5
`;

const ELECTRON = {
  needed: ["libm.so.6", "libgcc_s.so.1", "libc.so.6"],
  versions: { GLIBC: "2.25", GCC: "4.2.0" },
};

describe("the Linux requirements", () => {
  it("reads the needed libraries and the highest version of each family", () => {
    expect(elfRequirements(OURS_X64)).toEqual({
      needed: ["libgcc_s.so.1", "libc.so.6"],
      versions: { GCC: "3.0", GLIBC: "2.14" },
    });
  });

  it("accepts a library within what Electron needs", () => {
    expect(linuxFailures(elfRequirements(OURS_X64), ELECTRON)).toEqual([]);
  });

  it("refuses a library that Electron does not need", () => {
    const ours = { needed: ["libc.so.6", "libstdc++.so.6"], versions: {} };
    expect(linuxFailures(ours, ELECTRON)).toEqual([
      "needs libstdc++.so.6, which Electron does not need",
    ]);
  });

  it("refuses a glibc version above Electron's", () => {
    const ours = { needed: ["libc.so.6"], versions: { GLIBC: "2.29" } };
    expect(linuxFailures(ours, ELECTRON)).toEqual([
      "needs GLIBC_2.29, above the GLIBC_2.25 that Electron needs",
    ]);
  });

  it("refuses a version family that Electron does not need", () => {
    const ours = { needed: ["libc.so.6"], versions: { GLIBCXX: "3.4" } };
    expect(linuxFailures(ours, ELECTRON)).toEqual([
      "needs GLIBCXX_3.4, and Electron needs no GLIBCXX version",
    ]);
  });

  it("compares versions by number, not by text", () => {
    const ours = { needed: ["libc.so.6"], versions: { GLIBC: "2.3" } };
    expect(
      linuxFailures(ours, {
        needed: ["libc.so.6"],
        versions: { GLIBC: "2.25" },
      }),
    ).toEqual([]);
  });
});

describe("the Windows requirements", () => {
  const READOBJ = `
File: electron.exe
Import {
  Name: KERNEL32.dll
  ImportLookupTableRVA: 0x1
}
DelayImport {
  Name: USER32.dll
  Attributes: 0x1
}
Import {
  Name: KERNEL32.dll
}
`;

  it("reads the imports and the delay-load imports once each", () => {
    expect(peImports(READOBJ)).toEqual(["KERNEL32.dll", "USER32.dll"]);
  });

  it("accepts imports that electron.exe has, in any case", () => {
    expect(windowsFailures(["kernel32.dll"], ["KERNEL32.dll"])).toEqual([]);
  });

  it("refuses the Visual C++ runtime when electron.exe does not import it", () => {
    expect(
      windowsFailures(["KERNEL32.dll", "VCRUNTIME140.dll"], ["KERNEL32.dll"]),
    ).toEqual(["imports VCRUNTIME140.dll, which electron.exe does not import"]);
  });
});
