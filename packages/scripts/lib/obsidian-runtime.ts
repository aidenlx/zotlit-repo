export const OBSIDIAN_RUNTIME_VERSION = "1.16.2";

export const missingObsidianRuntime = (path: string) =>
  `No extracted Obsidian ${OBSIDIAN_RUNTIME_VERSION} runtime at ${path}. Run: mise run init`;
