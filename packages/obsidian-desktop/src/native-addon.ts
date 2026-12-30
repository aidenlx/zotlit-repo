import { getSystemErrorName } from "node:util";

export interface NativeAddonExports {
  readonly cloneFile: (source: string, target: string) => Promise<void>;
}

interface AddonFailure extends Error {
  readonly errno: number;
}

function fileSystemError(
  cause: AddonFailure,
  call: {
    readonly syscall: string;
    readonly path: string;
    readonly dest: string;
  },
): NodeJS.ErrnoException {
  const { errno, message } = cause;
  const code = getSystemErrorName(-errno);
  const { syscall, path, dest } = call;
  return Object.assign(
    new Error(`${code}: ${message}, ${syscall} '${path}' -> '${dest}'`, {
      cause,
    }),
    { errno, code, ...call },
  );
}

/** C reads a path only up to its first null byte. */
function refuseNullBytes(name: string, path: string): void {
  if (!path.includes("\0")) return;
  throw Object.assign(
    new TypeError(
      `The argument '${name}' must be a string without null bytes. Received ${JSON.stringify(path)}`,
    ),
    { code: "ERR_INVALID_ARG_VALUE" },
  );
}

export function loadNativeAddon(library: string): NativeAddonExports {
  const module = { exports: {} };
  process.dlopen(module, library);
  const addon = module.exports as NativeAddonExports;
  return {
    cloneFile: async (source, target) => {
      refuseNullBytes("source", source);
      refuseNullBytes("target", target);
      await addon.cloneFile(source, target).catch((failure: AddonFailure) => {
        throw fileSystemError(failure, {
          syscall: "clonefile",
          path: source,
          dest: target,
        });
      });
    },
  };
}
