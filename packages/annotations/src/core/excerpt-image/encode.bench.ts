import { run as trial } from "./encode.browser-test.ts";

export const run = () => trial(() => performance.now());
