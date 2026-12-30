import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { fileUrlLink } from "./markdown-link.ts";

const ASCII = Array.from({ length: 127 }, (_, i) => String.fromCharCode(i + 1));

const NAMES = [
  ...ASCII.filter((char) => char !== "/"),
  "Müller 文献 🙂",
  "50%20 done",
  "./a/../b/c",
];

describe("fileUrlLink", () => {
  it.each([
    { root: "/Users//me/", windows: false },
    { root: "C:\\Users\\me\\", windows: true },
    { root: "D:/Zotero/", windows: true },
    { root: "\\\\server\\share\\", windows: true },
  ])(
    "links a file below $root to the URL that Node gives",
    ({ root, windows }) => {
      for (const name of NAMES) {
        const path = `${root}a${name}b.pdf`;
        expect(fileUrlLink(path, "PDF")()).toBe(
          `[PDF](${pathToFileURL(path, { windows }).href})`,
        );
      }
    },
  );
});
