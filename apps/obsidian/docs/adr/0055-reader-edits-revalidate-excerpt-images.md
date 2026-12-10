# Reader edits revalidate Excerpt Images

A saved Annotation edit that changes excerpt pixels makes its previous Excerpt Image stale and triggers revalidation for active excerpt consumers. During revalidation, a consumer can continue displaying the previous image for the same verified source and Annotation. A successful current render replaces that displayed image and publishes the new generated entry through the shared cache. Geometry changes and ink colour changes affect pixels; metadata changes that leave the pixels unchanged preserve cache validity.

Saved pixel-affecting edits also refresh affected excerpts already present in the derived cache when their cards are not visible. A persistent latest-image reference per verified Annotation supports stale display after reopening a view. Untouched, uncached Annotations remain on demand. A failed refresh retains the previous image for display with stale status recorded internally; a subsequent relevant request or saved edit retries revalidation.

TanStack Query (React Query) owns the SWR query lifecycle through the plugin's shared QueryClient, following [root ADR 0060](../../../../docs/adr/0060-held-reads-are-realized-on-tanstack-query-core.md). The existing implementation uses `@tanstack/query-core`; it supplies the shared engine for UI and service consumers. Excerpt queries retain the previous successful result during replacement, coordinate identical requests, and invalidate superseded work. Saved-edit handling explicitly schedules refresh for affected cached excerpts, including those without a mounted UI consumer. Invalidation alone is insufficient because the current service deliberately uses `refetchType: "none"`.

IndexedDB remains the device-local image store and persistent latest-image index. The dedicated PDF queue remains responsible for expensive document and render work. Query state and persisted image metadata distinguish a held stale result from a result validated for the requested fingerprint and PDF revision. Note operations verify that distinction when awaiting current results; the existing Held Read fallback-to-old-value behavior alone does not establish freshness for an import. Query retention must respect the agreed memory bounds rather than retaining a second unbounded copy of image payloads.

This refines the display behavior behind [ADR 0049](0049-excerpt-images-use-zotlits-cache-and-renderer-before-zoteros-cache.md). Stale display reuse is distinct from a validated cache hit: an image made from old rendering inputs retains its old identity and freshness. Stable Annotation identity locates the previous display image, while rendering inputs and PDF freshness identify the required replacement. A late render from a superseded edit must not replace the current displayed result or the current-image reference.

Both reader-backed and detached rendering follow [ADR 0054](0054-reader-and-detached-excerpts-share-cache-publication.md) and publish compatible entries. Draft edits retain the existing saved-Annotation authority boundary. Note operations retain their agreed completion rule: await the requested current outcome before finalizing an embed, with verified previous-asset retention on failure. Display revalidation does not automatically rewrite saved note assets.

On the first list read use persisted image fingerprints to detect edits made while ZotLit was closed.

For the first list in a session, use each persisted Excerpt Image outcome as the comparison baseline. An Annotation with no stored image has no baseline.

A Geometry Edit keeps the saved image until the confirmed record is available.

Only a saved snapshot at least as new as the recorded version can advance the latest demand. Zotero fallback or failed replacement leaves the latest reference in place, and evicted bytes or a store without references give no previous image.

### Live display demand

A slot can both seed from storage and run the fresh query. Wait for both because a stored fallback can arrive after fresh resolution fails.

A manual clear releases the Held Read and its displayed bytes even if the card stays mounted. Mounted cards can outlive Query Core's cache entry, so the next saved edit can seed from storage.

On manual clear, release the display reads before the store clears so a repaint cannot retain bytes the operation removed. A late storage fallback may still paint after a fresh read fails.
