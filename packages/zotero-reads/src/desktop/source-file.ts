interface FileStat {
  readonly ino: bigint;
  readonly birthtimeNs: bigint;
  readonly ctimeNs: bigint;
}

/**
 * Names the Zotero database file that a read copy came from, by stat values
 * and the localUserKey of the database (key). A stat value is a part of the
 * name only where a run showed it stable for the same file.
 *
 * | System | Parts | Run that shows each part stable |
 * | --- | --- | --- |
 * | macOS | inode, birth time, key | APFS, FAT32, exFAT: a new process, a write, VACUUM, a remount |
 * | Windows | inode, birth time, key | NTFS in CI: a second read and a write; a remount not run |
 * | Linux | birth time, key | ext4, tmpfs, overlayfs, ntfs3, FAT32 and exFAT of kernel 7.0: a write, VACUUM, a remount. The inode of FAT32 and exFAT changes at each mount (172, 180, 181). On overlayfs a database in a lower layer gets a new birth time at its first open for write (one build) |
 * | Linux, birth time 0 or equal to the change time | key | FAT32 before kernel 6.0, exfat-fuse, ntfs-3g and ext4 with 128-byte inodes give 0. Where Linux refuses statx, Node gives the change time, which changes at each write. A new file whose birth time equals its change time (each cp on btrfs and XFS, which clones the file; a copy that ends within 10 ms on exFAT) has the key alone as its name until its first write or, on exFAT, its next mount; then the index builds one more time |
 */
export function sourceFile(
  file: FileStat,
  localUserKey: string | null,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== "linux")
    return JSON.stringify([
      String(file.ino),
      String(file.birthtimeNs),
      localUserKey,
    ]);
  const born = file.birthtimeNs !== 0n && file.birthtimeNs !== file.ctimeNs;
  return JSON.stringify(
    born ? [String(file.birthtimeNs), localUserKey] : [localUserKey],
  );
}
