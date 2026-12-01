import { findWorkspaceDir } from "@pnpm/find-workspace-dir";
import { findPackageJSON } from "node:module";
import { dirname } from "node:path";

const WINDOWS_LONG_PATH_PREFIX = "\\\\?\\";

export function getPackageRoot(callerModulePath: string): string {
  const packageJsonPath = findPackageJSON("./", callerModulePath);
  if (!packageJsonPath)
    throw new Error(`Could not find package.json above ${callerModulePath}.`);
  return dirname(
    packageJsonPath.startsWith(WINDOWS_LONG_PATH_PREFIX)
      ? packageJsonPath.slice(WINDOWS_LONG_PATH_PREFIX.length)
      : packageJsonPath,
  );
}

export async function getWorkspaceRoot(cwd: string): Promise<string> {
  const workspaceRoot = await findWorkspaceDir(cwd);
  if (!workspaceRoot)
    throw new Error("Could not find the pnpm workspace root.");
  return workspaceRoot;
}
