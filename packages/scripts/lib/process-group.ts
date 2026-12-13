import { isErrnoException } from "#errno";

/** Sends SIGKILL to each process of a group that this process started. A group that is gone is no error: the kernel answers ESRCH, and macOS answers EPERM while the processes of the group have exited and are not yet reaped. */
export function killGroup(pgid: number): void {
  try {
    process.kill(-pgid, "SIGKILL");
  } catch (error) {
    if (!isErrnoException(error, "ESRCH") && !isErrnoException(error, "EPERM"))
      throw error;
  }
}
