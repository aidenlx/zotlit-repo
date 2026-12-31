import { around } from "monkey-around";
import type { GraphColor, GraphData } from "obsidian";

import { disposable } from "@zotlit/obsidian-kit/disposables.ts";
import { themeProperty } from "@zotlit/plugin-kernel/theme-hooks.ts";

import type { GraphCitationAdditions } from "./adapter.ts";
import type { GraphLeafMembers } from "./install.ts";
import type { ThemeColorRole } from "./theme-color.ts";
import { isDarkTheme, readThemeColor } from "./theme-color.ts";

const ROLE = {
  citedWorkNode: {
    property: themeProperty.graphCitedWorkNode,
    fallback: "--text-faint",
  },
} as const satisfies Record<string, ThemeColorRole>;

export interface NodeColors {
  citedWorkNode: GraphColor | null;
}

export class GraphNodeColors {
  #current: NodeColors | null = null;

  current(): NodeColors {
    return (this.#current ??= readNodeColors());
  }

  literatureNoteGroupColor(): GraphColor {
    return readLiteratureNoteGroupColor();
  }

  invalidate(): void {
    this.#current = null;
  }
}

export function readNodeColors(): NodeColors {
  return {
    citedWorkNode: readThemeColor(ROLE.citedWorkNode),
  };
}

function readLiteratureNoteGroupColor(): GraphColor {
  const rgb = isDarkTheme() ? 0xf0793f : 0xe8622c;
  return (
    readThemeColor({
      property: themeProperty.graphLiteratureNote,
      fallback: `#${rgb.toString(16)}`,
    }) ?? { a: 1, rgb }
  );
}

export function stampNodeColors(
  data: GraphData,
  additions: GraphCitationAdditions,
  colors: NodeColors,
): void {
  for (const [id, node] of Object.entries(data.nodes)) {
    if (node.color) continue;
    const color = additions.citedWorkNodes.has(id)
      ? colors.citedWorkNode
      : null;
    if (color) node.color = color;
  }
}

export function installNodeColors(
  renderer: GraphLeafMembers["renderer"],
  installation: {
    readonly additions: GraphCitationAdditions;
    handedOff?(data: GraphData): void;
  },
  colors: GraphNodeColors,
): Disposable {
  return disposable(
    around(renderer, {
      setData: (setData) => (data) => {
        stampNodeColors(data, installation.additions, colors.current());
        const result = setData.call(renderer, data);
        installation.handedOff?.(data);
        return result;
      },
    }),
  );
}
