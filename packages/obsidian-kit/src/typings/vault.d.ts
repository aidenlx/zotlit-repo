import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.16.2; see README.md for source locations and guards.

declare module "obsidian" {
  interface FileSystemAdapter {
    /** Run it for a file written directly to disk, before a link to it is used. */
    reconcileInternalFile(normalizedPath: string): Promise<void>;
  }
  interface FileManager {
    /** Keeps `text` in the File recovery core plugin when it is on. */
    storeTextFileBackup?(path: string, text: string): Promise<void>;
  }
  interface TAbstractFile {
    deleted?: boolean;
  }
  interface TextFileView {
    /** `dirty` and `lastSavedData` are the boundaries of a three-way merge. */
    dirty: boolean;
    lastSavedData: string | null;
    loadFileInternal(file: TFile, clear: boolean): Promise<void>;
  }
  interface Vault {
    getConfig(key: "readableLineLength"): boolean;
    /** The setting "Default location for new attachments": "/", "./", "./<folder>" or a folder path. */
    getConfig(key: "attachmentFolderPath"): string;
    getConfig(key: "newLinkFormat"): "shortest" | "relative" | "absolute";
    /** Tries the exact path first, as the native folder creation does. */
    getAbstractFileByPathInsensitive(path: string): TAbstractFile | null;
  }
}
