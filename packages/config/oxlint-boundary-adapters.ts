const boundaryAdapterModules = ["/packages/obsidian-desktop/src/reflink.ts"];

export function isBoundaryAdapter(resolvedPath: string): boolean {
  return boundaryAdapterModules.some((module) => resolvedPath.endsWith(module));
}
