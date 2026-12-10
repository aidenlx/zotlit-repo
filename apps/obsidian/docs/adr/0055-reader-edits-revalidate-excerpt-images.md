# Reader edits revalidate Excerpt Images

A saved Annotation edit that changes the pixels of an excerpt makes its Excerpt Image stale. The view keeps showing the previous image of the same Annotation until a current render replaces it, and a saved edit also refreshes the cached images of cards that are not visible. A stale image that is shown keeps its old identity: it is never a validated cache hit for the new inputs.

## Consequences

- A refresh for display does not rewrite the images that notes already saved; a note gets a new image only when it is updated or imported again.
