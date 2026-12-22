// Maintained ZotLit subset; credit: the Obsidian and CodeMirror teams.
// Source/version: Obsidian 1.15.1; see README.md for source locations.

import "@codemirror/language";

declare module "@codemirror/language" {
  export const tokenClassNodeProp: import("@lezer/common").NodeProp<string>;
  export const lineClassNodeProp: import("@lezer/common").NodeProp<string>;
}
