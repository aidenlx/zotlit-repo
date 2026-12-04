import { parentPort, workerData } from "node:worker_threads";

import { nodeReplicaDriver } from "#desktop/replica-driver-node.ts";

const { folder, file, write } = workerData as {
  folder: string;
  file: string;
  write: string;
};
const handle = nodeReplicaDriver(folder).open(file);
handle.exec("begin immediate");
handle.db.run(write);
parentPort?.on("message", () => undefined);
parentPort?.postMessage("applying");
