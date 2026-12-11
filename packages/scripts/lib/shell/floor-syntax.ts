import type { ESTree, Plugin } from "vite";
import { parseSync, Visitor } from "vite";

export function aboveFloorSyntax(program: ESTree.Program): string[] {
  const found: string[] = [];
  new Visitor({
    VariableDeclaration(node) {
      if (node.kind === "using" || node.kind === "await using")
        found.push(`\`${node.kind}\` declaration at offset ${node.start}`);
    },
  }).visit(program);
  return found;
}

export function floorSyntaxError(
  file: string,
  found: readonly string[],
): string {
  return [
    `${file} holds syntax that the Mobile floor cannot parse:`,
    ...found,
    "Build it with the Mobile floor as its target (mobileFloorTargets), so the bundler lowers these declarations. If that is its target already, the resolved Rolldown does not lower them: run `pnpm why rolldown` and keep Vite on a version whose Rolldown is 1.3 or later.",
  ].join("\n");
}

export function floorSyntax(): Plugin {
  return {
    name: "floor-syntax",
    apply: "build",
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        const found = aboveFloorSyntax(
          parseSync(chunk.fileName, chunk.code).program,
        );
        if (found.length > 0)
          this.error(floorSyntaxError(chunk.fileName, found));
      }
    },
  };
}
