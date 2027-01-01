/**
 * A process that appends lines to the device history as fast as it can.
 * Usage: node history-writer.ts <device dir> <name> <lines> <cap bytes>
 */
import { appendHistory } from "#device-history";

const [dir = "", name = "", lines = "0", cap = "0"] = process.argv.slice(2);
const at = "2027-01-02T12:00:00Z";

for (let index = 0; index < Number(lines); index++) {
  appendHistory(
    dir,
    {
      event: "left",
      token: `${name}-${String(index).padStart(3, "0")}`,
      wish: { kind: "class", platform: "ios" },
      command: "check.mjs",
      worktree: "/repo/zotlit-repo.fix-a",
      queuedAt: at,
      waitedFor: [name],
      leftAt: at,
      outcome: { kind: "deadline" },
    },
    Number(cap),
  );
}
