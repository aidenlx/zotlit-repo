import { run as trial } from "./queue-chromium.browser-test.ts";

export const run = () => trial(() => performance.now());
