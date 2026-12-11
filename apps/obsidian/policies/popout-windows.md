# Pop-out windows

- Use `node.doc` for window-local DOM; use `activeDocument` only when focus owns the operation.
- Rebind migrated renderers with `onWindowMigrated`; move roots and overlay portals to the destination document.
- Verify window-sensitive behavior in both the main window and a pop-out. See [Obsidian's pop-out guide](https://obsidian.md/blog/how-to-update-plugins-to-support-pop-out-windows/).
