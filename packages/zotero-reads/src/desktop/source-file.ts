interface FileStat {
  readonly ino: bigint;
  readonly birthtimeNs: bigint;
}

/**
 * Names the Zotero database file that a read copy came from. Linux cannot set
 * the birth time of a file, so each new file there has a new one, and its FAT32
 * and exFAT drivers give a file another inode number after each mount and after
 * the kernel drops the file from its cache. On Linux the inode names the file
 * only where the birth time is 0.
 */
export function sourceFile(
  file: FileStat,
  localUserKey: string | null,
  platform: NodeJS.Platform = process.platform,
): string {
  const inode =
    platform === "linux" && file.birthtimeNs !== 0n ? null : String(file.ino);
  return JSON.stringify([inode, String(file.birthtimeNs), localUserKey]);
}
