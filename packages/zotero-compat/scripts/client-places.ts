import type { Port } from "#provenance.ts";
import { matchesGlob } from "node:path";

import { regex } from "@zotlit/config/regex";

import { PROVENANCE } from "#provenance.ts";

const PLACE_SUFFIX = regex("(?::\\d+)?(?: \\(.+\\))?$");

const pathOf = (place: string): string => place.replace(PLACE_SUFFIX, "");

export interface PortToCompare {
  readonly port: Port;
  readonly paths: readonly string[];
}

/** The ports with a client place or a Zotero test among `changed`, the paths of zotero/zotero that changed between two commits. */
export function portsToCompare(
  changed: readonly string[],
): readonly PortToCompare[] {
  return Object.entries(PROVENANCE).flatMap(([port, row]) => {
    const places = [
      ...row.client,
      ...(row.cases === "hand-derived" ? [] : row.cases),
    ];
    const paths = [...new Set(places.map(pathOf))].filter((path) =>
      changed.some((file) => file === path || matchesGlob(file, path)),
    );
    return paths.length === 0 ? [] : [{ port: port as Port, paths }];
  });
}
