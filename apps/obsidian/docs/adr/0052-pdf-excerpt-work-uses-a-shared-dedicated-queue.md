# PDF excerpt work uses a shared dedicated queue

Loading, parsing and rendering a PDF for an Excerpt Image is expensive, and Literature Note batches, Imported Note batches and the Annotation View all ask for images. One queue of the shared Excerpt Image service runs this PDF work for all callers, with limits of its own, so a second batch does not multiply PDF work, and each note still completes when its own images do. Freshness and cache checks run before the queue, so a cached image does not wait behind an unrelated render.

## Considered Options

- **A queue for each batch**: each new batch adds PDF concurrency.
- **Priority for interactive work over batch work**: batch import and reading a PDF do not happen at the same time, so a priority rule gives nothing.
