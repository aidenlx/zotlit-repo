export type Capability = "dom" | "obsidian" | "node" | "electron";

const ES_LIB = [
  "es2025",
  "esnext.error",
  "esnext.array",
  "esnext.disposable",
  "esnext.temporal",
  "esnext.date",
  "esnext.intl",
  "esnext.collection",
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
  desktop: {
    title: "desktop",
    runsIn: "desktop Obsidian",
    capabilities: ["dom", "obsidian", "node", "electron"],
    lib: [...ES_LIB, "dom"],
    typeCheck: false,
  },
} as const satisfies Record<string, Zone>;

export type ZoneName = keyof typeof ZONES;

export const FOLDER_ZONES: Record<string, ZoneName> = {
  worker: "worker",
  core: "host-free",
  obsidian: "obsidian",
  desktop: "desktop",
};
