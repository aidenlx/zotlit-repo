import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BETTER_BIBTEX_XPI_ENV,
  DEFAULT_ZOTERO_VERSION,
  getManagedZoteroLayout,
  getZoteroBinary,
  installBetterBibtex,
  resolveZoteroApp,
  ZOTERO_APP_ENV,
} from "./paired-zotero.ts";

import { getWorkspaceRoot } from "#package-roots";

const originalOverride = process.env[ZOTERO_APP_ENV];

afterEach(() => {
  if (originalOverride === undefined) delete process.env[ZOTERO_APP_ENV];
  else process.env[ZOTERO_APP_ENV] = originalOverride;
});

describe("managed Better BibTeX", () => {
  const bytes = "fixture Better BibTeX XPI";
  let root: string;
  const layout = () => ({
    addonId: "better-bibtex@example.com",
    archivePath: join(root, "cache", "better-bibtex.xpi"),
    downloadUrl: "https://example.com/better-bibtex.xpi",
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  const installed = () =>
    readFile(
      join(root, "profile", "extensions", "better-bibtex@example.com.xpi"),
      "utf-8",
    );

  beforeEach(async () => {
    // The Run Container image sets the override.
    vi.stubEnv(BETTER_BIBTEX_XPI_ENV, undefined);
    const scratch = join(
      await getWorkspaceRoot(import.meta.dirname),
      ".scratch",
    );
    await mkdir(scratch, { recursive: true });
    root = await mkdtemp(join(scratch, "better-bibtex-test-"));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  });

  it("installs the verified XPI under the add-on id", async () => {
    await mkdir(join(root, "cache"));
    await writeFile(layout().archivePath, bytes);

    await installBetterBibtex(join(root, "profile"), layout());

    await expect(installed()).resolves.toBe(bytes);
  });

  it("installs the XPI of the override with no download", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const override = join(root, "image.xpi");
    await writeFile(override, bytes);
    vi.stubEnv(BETTER_BIBTEX_XPI_ENV, override);

    await installBetterBibtex(join(root, "profile"), layout());

    await expect(installed()).resolves.toBe(bytes);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("refuses an override that is not the pinned XPI, and leaves the file", async () => {
    const override = join(root, "image.xpi");
    await writeFile(override, "another version");
    vi.stubEnv(BETTER_BIBTEX_XPI_ENV, override);

    await expect(
      installBetterBibtex(join(root, "profile"), layout()),
    ).rejects.toThrow(`${BETTER_BIBTEX_XPI_ENV} names ${override}`);
    await expect(readFile(override, "utf-8")).resolves.toBe("another version");
  });
});

describe.skipIf(process.platform !== "win32")(
  "Paired Zotero on Windows",
  () => {
    it.each([["ia32", "win32"]] as const)(
      "selects the %s portable archive",
      (arch, target) => {
        const localAppData = "C:\\Users\\fixture\\AppData\\Local";
        const cacheDir = join(
          localAppData,
          "zotlit",
          "zotero",
          DEFAULT_ZOTERO_VERSION,
          target,
        );

        expect(
          getManagedZoteroLayout({
            arch,
            env: { LOCALAPPDATA: localAppData },
            home: "C:\\Users\\fixture",
            platform: "win32",
          }),
        ).toEqual({
          applicationDir: join(cacheDir, `Zotero_${target}`),
          archiveName: `Zotero-${DEFAULT_ZOTERO_VERSION}_${target}.zip`,
          cacheDir,
          downloadUrl: `https://download.zotero.org/client/release/${DEFAULT_ZOTERO_VERSION}/Zotero-${DEFAULT_ZOTERO_VERSION}_${target}.zip`,
        });
      },
    );

    it("resolves a portable ZOTERO_APP override", async () => {
      const root = await mkdtemp(join(tmpdir(), "zotlit-zotero-override-"));
      await using cleanup = new AsyncDisposableStack();
      cleanup.defer(() => rm(root, { recursive: true, force: true }));
      const applicationDir = join(root, "Zotero");
      await mkdir(applicationDir);
      await writeFile(join(applicationDir, "zotero.exe"), "");
      process.env[ZOTERO_APP_ENV] = applicationDir;

      expect(getZoteroBinary(applicationDir)).toBe(
        join(applicationDir, "zotero.exe"),
      );
      await expect(resolveZoteroApp()).resolves.toBe(applicationDir);
    });
  },
);

describe("Paired Zotero on Linux", () => {
  it.each([["x64", "linux-x86_64"]] as const)(
    "selects the %s tar archive and binary",
    (arch, target) => {
      const cacheDir = join(
        "/fixture/cache",
        "zotlit",
        "zotero",
        DEFAULT_ZOTERO_VERSION,
        target,
      );
      const applicationDir = join(cacheDir, `Zotero_${target}`);
      const archiveName = `Zotero-${DEFAULT_ZOTERO_VERSION}_${target}.tar.xz`;
      expect(
        getManagedZoteroLayout({
          arch,
          platform: "linux",
          home: "/fixture/home",
          env: { XDG_CACHE_HOME: "/fixture/cache" },
        }),
      ).toEqual({
        applicationDir,
        archiveName,
        cacheDir,
        downloadUrl: `https://download.zotero.org/client/release/${DEFAULT_ZOTERO_VERSION}/${archiveName}`,
      });
      expect(getZoteroBinary(applicationDir, "linux")).toBe(
        join(applicationDir, "zotero"),
      );
    },
  );
});
