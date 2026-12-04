export function dedicatedDesktop(): boolean {
  return Boolean(
    process.env.ZOTLIT_RUN_CONTAINER || process.env.ZOTLIT_E2E_NATIVE_OBSIDIAN,
  );
}
