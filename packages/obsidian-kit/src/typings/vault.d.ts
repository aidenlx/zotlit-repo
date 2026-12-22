import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.15.1; see README.md for source locations and guards.

declare module "obsidian" {
  interface FileSystemAdapter {
    /** Run it for a file written directly to disk, before a link to it is used. */
    reconcileInternalFile(normalizedPath: string): Promise<void>;
  }
  interface TextFileView {
    /** `dirty` and `lastSavedData` are the boundaries of a three-way merge. */
    dirty: boolean;
    lastSavedData: string | null;
    loadFileInternal(file: TFile, clear: boolean): Promise<void>;
  }
  interface FileView {
    /** Lets a draft keep its view open before the first vault write. */
    allowNoFile: boolean;
  }
  interface Vault {
    getConfig(key: "readableLineLength"): boolean;
    /** The setting "Default location for new attachments": "/", "./", "./<folder>" or a folder path. */
    getConfig(key: "attachmentFolderPath"): string;
    /** Tries the exact path first, as the native folder creation does. */
    getAbstractFileByPathInsensitive(path: string): TAbstractFile | null;
  }
}
