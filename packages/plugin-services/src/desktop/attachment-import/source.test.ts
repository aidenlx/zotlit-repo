import type {
  CanonicalRoots,
  SourceOrigin,
} from "#obsidian/attachment-import/tag.ts";
import { describe, expect, it } from "vitest";

import { NO_ROOTS, trustedRootOf } from "./source.ts";

const STORAGE = "/zotero/storage";
const BASE = "/home/me/Papers";
const APPROVED = "/home/me/Scans";

function roots(overrides?: Partial<CanonicalRoots>): CanonicalRoots {
  return {
    storage: { declared: STORAGE, canonical: STORAGE },
    base: { declared: BASE, canonical: BASE },
    approved: [{ declared: APPROVED, canonical: APPROVED }],
    caseInsensitive: false,
    ...overrides,
  };
}

function decide(path: string, origin: SourceOrigin, snapshot = roots()) {
  return trustedRootOf(path, origin, snapshot);
}

describe("trustedRootOf", () => {
  it("approves a linked file inside the base attachment directory", () => {
    expect(decide(`${BASE}/2024/paper.pdf`, "linked-base")).toBe(BASE);
  });

  it("blocks an absolute linked file outside every root", () => {
    expect(decide("/etc/passwd", "linked-absolute")).toBeUndefined();
  });

  it("approves an absolute linked file inside an approved folder", () => {
    expect(decide(`${APPROVED}/scan.pdf`, "linked-absolute")).toBe(APPROVED);
  });

  it("blocks a base-directory linked file when the base preference is unset", () => {
    expect(
      decide(`${BASE}/paper.pdf`, "linked-base", roots({ base: null })),
    ).toBeUndefined();
  });

  it("blocks a path that only shares a prefix with a root", () => {
    expect(decide(`${STORAGE}-evil/paper.pdf`, "storage")).toBeUndefined();
  });

  it("blocks the root directory itself", () => {
    expect(decide(STORAGE, "storage")).toBeUndefined();
  });

  it("blocks a path that escapes its root through a parent segment", () => {
    expect(decide(`${STORAGE}/../../etc/passwd`, "storage")).toBeUndefined();
  });

  it("keeps origins apart: a file of the base folder is not one of the storage", () => {
    expect(decide(`${BASE}/a.png`, "storage")).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")(
    "blocks a case-differing path on a case-sensitive filesystem",
    () => {
      expect(
        decide("/ZOTERO/storage/IMG/paper.pdf", "storage"),
      ).toBeUndefined();
    },
  );

  it("approves a case-differing path on a case-insensitive filesystem", () => {
    expect(
      decide(
        "/ZOTERO/Storage/IMG/paper.pdf",
        "storage",
        roots({ caseInsensitive: true }),
      ),
    ).toBe(STORAGE);
  });

  it("blocks every origin against an empty snapshot", () => {
    const origins: SourceOrigin[] = [
      "storage",
      "linked-base",
      "linked-absolute",
    ];
    for (const origin of origins) {
      expect(
        decide(`${STORAGE}/IMG/paper.pdf`, origin, NO_ROOTS),
      ).toBeUndefined();
    }
  });
});
