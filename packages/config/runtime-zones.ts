export type Capability = "dom" | "obsidian" | "node" | "electron" | "capacitor";

const ES_LIB = [
  "es2025",
  "es2026.error",
  "es2026.array",
  "es2026.typedarrays",
  "esnext.disposable",
  "esnext.temporal",
  "esnext.date",
  "esnext.intl",
  "es2026.collection",
];

export interface Zone {
  readonly title: string;
  readonly runsIn: string;
  readonly capabilities: readonly Capability[];
  readonly lib: readonly string[];
  readonly typeCheck: boolean;
}

export const ZONES = {
  worker: {
    title: "Worker",
    runsIn: "a Web Worker on each host",
    capabilities: [],
    lib: [...ES_LIB, "webworker"],
    typeCheck: true,
  },
  "host-free": {
    title: "host-free",
    runsIn: "a renderer on each host",
    capabilities: ["dom"],
    lib: [...ES_LIB, "dom"],
    typeCheck: false,
  },
  obsidian: {
    title: "Obsidian",
    runsIn: "Obsidian on Mobile and desktop",
    capabilities: ["dom", "obsidian"],
    lib: [...ES_LIB, "dom"],
    typeCheck: false,
  },
  mobile: {
    title: "Mobile",
    runsIn: "Obsidian Mobile",
    capabilities: ["dom", "obsidian", "capacitor"],
    lib: [...ES_LIB, "dom"],
    typeCheck: false,
  },
  desktop: {
    title: "desktop",
    runsIn: "desktop Obsidian",
    capabilities: ["dom", "obsidian", "node", "electron"],
    lib: [...ES_LIB, "dom"],
    typeCheck: false,
  },
} as const satisfies Record<string, Zone>;

export type ZoneName = keyof typeof ZONES;

export const PLATFORM_MODULES: Readonly<
  Record<string, "obsidian" | "node" | "electron">
> = {
  obsidian: "obsidian",
  electron: "electron",
  "@electron/remote": "electron",
  "@effect/platform-node": "node",
};

export const FOLDER_ZONES: Record<string, ZoneName> = {
  worker: "worker",
  core: "host-free",
  obsidian: "obsidian",
  mobile: "mobile",
  desktop: "desktop",
};

export type FileZone = ZoneName | "test-support";

/** Tests and their fixtures, which no plugin program loads. */
export const TEST_SUPPORT =
  /\.(?:test|browser-test|bench)\.tsx?$|(?:^|\/)(?:__fixtures__(?:\/|\.tsx?$)|__mocks__\/)/;

/** The zones that a package.json states in its `zotlit` field. */
export interface PackageZones {
  readonly zone: FileZone | undefined;
  readonly layers: Readonly<Record<string, FileZone>>;
  /** The file that picks the body of the host. It has no zone, because it reaches the body of each. */
  readonly entry: string | undefined;
}

export function packageZones(manifest: {
  readonly zotlit?: {
    readonly layer?: FileZone;
    readonly layers?: Record<string, FileZone>;
    readonly entry?: string;
  };
}): PackageZones {
  return {
    zone: manifest.zotlit?.layer,
    layers: { ...FOLDER_ZONES, ...manifest.zotlit?.layers },
    entry: manifest.zotlit?.entry,
  };
}

/** The zone of a file, from its path in its package with "/" between the parts. */
export function zoneOfPath(pkg: PackageZones, path: string): FileZone | "none" {
  if (TEST_SUPPORT.test(path)) return "test-support";
  if (path === pkg.entry) return "none";
  const [top, folder, ...rest] = path.split("/");
  if (top === "src" && folder && rest.length > 0 && pkg.layers[folder])
    return pkg.layers[folder];
  return pkg.zone ?? "none";
}
