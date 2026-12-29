import childProcess from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const MEMSIZE = 32 * 1024 ** 3;
const TOP = "Processes: 3 total\n\nCOMMAND          MEM\ncom.apple.Virtua 5716M\nnode             1181M\nnode             498M\n";

function reading(command: string): string {
  const [level = "1", compressorPages = "0", freePercent = "50", swapUsedMb = "0"] = readFileSync(process.env.ZOTLIT_TEST_PRESSURE!, "utf8").trim().split(" ");
  if (command === "vm_stat")
    return `Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages occupied by compressor:            ${compressorPages}.\n`;
  if (level === "1" && process.env.ZOTLIT_TEST_PROBES)
    appendFileSync(process.env.ZOTLIT_TEST_PROBES, `${process.pid}\n`);
  return `${level}\n${freePercent}\n${MEMSIZE}\ntotal = 45056.00M  used = ${swapUsedMb}.00M  free = 0.00M  (encrypted)\n`;
}

function subtree(ps: string, root: number): string {
  const lines = ps.split("\n").filter((line) => line.trim());
  const parents = new Map(lines.map((line) => {
    const [pid = "", ppid = ""] = line.trim().split(/\s+/);
    return [Number(pid), Number(ppid)] as const;
  }));
  const inTree = (pid: number): boolean => pid === root || (pid > 1 && parents.has(pid) && inTree(parents.get(pid)!));
  return `${lines.filter((line) => inTree(Number(line.trim().split(/\s+/)[0]))).join("\n")}\n`;
}

const faked = (command: unknown): command is "sysctl" | "vm_stat" => command === "sysctl" || command === "vm_stat";

Object.defineProperty(process, "platform", { value: "darwin" });
childProcess.execFile = new Proxy(childProcess.execFile, {
  apply(target, receiver, args: Parameters<typeof childProcess.execFile>) {
    if (!faked(args[0])) return Reflect.apply(target, receiver, args);
    const stdout = reading(args[0]);
    queueMicrotask(() => args[3]?.(null, stdout, ""));
    return new childProcess.ChildProcess();
  },
});
childProcess.execFileSync = new Proxy(childProcess.execFileSync, {
  apply(target, receiver, args: Parameters<typeof childProcess.execFileSync>) {
    if (faked(args[0])) return reading(args[0]);
    const root = process.env.ZOTLIT_TEST_PS_ROOT;
    if (args[0] === "ps" && args[1]?.[0] === "-axo" && root) {
      const delayMs = Number(process.env.ZOTLIT_TEST_PS_DELAY_MS ?? 0);
      if (delayMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
      return subtree(String(Reflect.apply(target, receiver, args)), Number(root));
    }
    if (args[0] !== "top") return Reflect.apply(target, receiver, args);
    if (process.env.ZOTLIT_TEST_NO_TOP) throw new Error("top failed");
    return TOP;
  },
});
syncBuiltinESMExports();
