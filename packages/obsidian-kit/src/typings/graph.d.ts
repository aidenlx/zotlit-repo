import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.16.2; see README.md for source locations and guards.

declare module "obsidian" {
  interface GraphView extends ItemView {
    onOptionsChange?(): void;
    renderer?: GraphRenderer;
    dataEngine?: GraphEngine;
  }
  interface LocalGraphView extends FileView {
    renderer?: GraphRenderer;
    engine?: GraphEngine;
  }
  interface GraphEngine {
    app?: App;
    render?(): unknown;
    options?: GraphOptions;
    filterOptions?: GraphControlSection;
    colorGroupOptions?: GraphColorGroupSection;
    displayOptions?: GraphControlSection;
    setOptions?(options: GraphOptions): void;
    getOptions?(): GraphOptions;
    onOptionsChange?(): void;
    hoverPopover?: HoverPopover | null;
    lastHoverLink?: string | null;
  }
  type GraphOptions = Record<string, unknown>;
  interface GraphControlSection {
    childrenEl: HTMLElement;
    optionListeners: Record<string, GraphOptionListener>;
    setDefaultOptions(): void;
  }
  interface GraphColorGroupSection {
    childrenEl: HTMLElement;
    getColoredQueries(): GraphColorGroup[];
    setColorQueries(queries: GraphColorGroup[]): void;
  }
  interface GraphColorGroup {
    query: string;
    color: GraphColor | null;
  }
  type GraphOptionListener = (value?: unknown) => unknown;
  interface GraphRenderer {
    nodes?: GraphDrawnNode[];
    onNodeClick?: GraphNodeCallback;
    onNodeRightClick?: GraphNodeCallback;
    setData?(data: GraphData): void;
    onNodeHover?: GraphNodeCallback;
    onNodeUnhover?: () => void;
    changed?(): void;
    containerEl?: HTMLElement;
    nodeLookup?: Record<string, { x: number; y: number } | undefined>;
    scale?: number;
    fTextShowMult?: number;
    panX?: number;
    panY?: number;
    links?: GraphLink[];
    getHighlightNode?(): GraphDrawnNode | null;
  }
  interface GraphLink {
    source: GraphDrawnNode;
    target: GraphDrawnNode;
    line?: GraphLinkSprite | null;
  }
  interface GraphDrawnNode {
    id: string;
    initGraphics?(): boolean;
    clearGraphics?(): void;
    getTextStyle?(): GraphTextStyle;
    text?: GraphTextDisplay | null;
  }
  interface GraphTextStyle {
    fontFamily: string | string[];
    fontSize: number;
    fontWeight?: string;
    fill: number | string;
    wordWrap?: boolean;
    align?: string;
  }
  interface GraphTextDisplay {
    x: number;
    y: number;
    alpha: number;
    visible: boolean;
    zIndex: number;
    eventMode: string;
    scale: { x: number; y: number; set(x: number, y?: number): void };
    parent: GraphTextContainer | null;
    destroy(options?: object): void;
    style?: GraphTextStyle;
  }
  interface GraphTextContainer extends GraphTextDisplay {
    updateTransform?(): void;
    addChild(child: GraphTextDisplay): unknown;
    removeChild(child: GraphTextDisplay): unknown;
  }
  interface GraphLinkSprite {
    tint: number;
  }
  type GraphNodeCallback = (evt: MouseEvent, id: string, type: string) => void;
  interface GraphData {
    nodes: Record<string, GraphDataNode>;
  }
  interface GraphDataNode {
    type: string;
    color?: GraphColor | null;
  }
  interface GraphColor {
    a: number;
    rgb: number;
  }
}
