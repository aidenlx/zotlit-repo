import childProcess from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// ZOTLIT_TEST_PRESSURE holds "<pressure level> [<compressor pages> [<free swap MiB>]]" of a Mac with 32 GiB and 16 KiB pages.
const MEMSIZE = 32 * 1024 ** 3;

function reading(command: string): string {
  const [level = "1", compressorPages = "0", swapFreeMiB = "4096"] = readFileSync(process.env.ZOTLIT_TEST_PRESSURE!, "utf8").trim().split(" ");
  if (command === "vm_stat")
    return `Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages occupied by compressor:            ${compressorPages}.\n`;
  if (level === "1" && process.env.ZOTLIT_TEST_PROBES)
    appendFileSync(process.env.ZOTLIT_TEST_PROBES, `${process.pid}\n`);
  return `${level}\n${MEMSIZE}\ntotal = 7168.00M  used = 0.00M  free = ${swapFreeMiB}.00M  (encrypted)\n`;
}

Object.defineProperty(process, "platform", { value: "darwin" });
childProcess.execFile = new Proxy(childProcess.execFile, {
  apply(target, receiver, args: Parameters<typeof childProcess.execFile>) {
    if (args[0] !== "sysctl" && args[0] !== "vm_stat") return Reflect.apply(target, receiver, args);
    const stdout = reading(args[0]);
    queueMicrotask(() => args[3]?.(null, stdout, ""));
    return new childProcess.ChildProcess();
  },
});
syncBuiltinESMExports();
