import { listenForPass } from "../__fixtures__/search-pass/worker.ts";

listenForPass(() => performance.now());
