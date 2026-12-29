import type { DataAdapter } from "obsidian";

/** The members of the desktop adapter that read a file through Node, over the files that `bytesOf` gives by path. */
export function nodeAdapter(
  bytesOf: (path: string) => Uint8Array | undefined,
): Partial<DataAdapter> &
  Readonly<Record<"fsPromises" | "getFullPath", unknown>> {
  return {
    getFullPath: (path: string) => path,
    fsPromises: {
      open: async (path: string) => {
        const bytes = bytesOf(path);
        if (!bytes)
          throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
        return {
          read: async (
            ...[into, offset, length, position]: [
              Uint8Array,
              number,
              number,
              number,
            ]
          ) => {
            const part = bytes.subarray(position, position + length);
            into.set(part, offset);
            return { bytesRead: part.length };
          },
          close: async () => {},
        };
      },
    },
  };
}
