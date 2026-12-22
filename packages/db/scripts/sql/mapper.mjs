/** Starts the mapper with the compile cache of Node, which also keeps the stripped TypeScript. */
import { enableCompileCache } from "node:module";

enableCompileCache();
await import("./mapper.ts");
