# The window delivers a ZotLit Query answer, and the Worker runs and encodes it

The Query Job in the ZoteroReads Worker ran the ZotLit Query, encoded the answer and delivered it. Delivery belongs to other owners: the inline limit is a limit of the command reply, and a file is a capability of the host. Because each Worker root carried its own "can write a file" flag, a query with `output` answered `export-unavailable` with the Zotero online library on a desktop that can write files (#372). The Worker now runs and encodes the answer, a stream RPC carries it to the window as UTF-8 chunks of about 256 KiB, and one delivery module in the window gives it inline or writes it through a file port that the host composition fills. [ADR 0066](0066-item-query-is-a-deep-module-with-two-operations.md) had kept the write in the Worker so that a large value would not block the renderer; #309 measured 400 MiB in 256 KiB chunks with the renderer writing the file and got a largest timer gap of 6.6 ms, against 5.2 ms with the Worker writing and 5.7 ms idle, inside the limits of 16 ms at p99 and 32 ms at most.

## Considered Options

- **The Worker writes through a file port of each Worker root**: the smallest change, but delivery then has three places, and the capability still follows the Worker root. It stays the fallback, as one more adapter of the file port.
- **The Worker stages, publishes and removes the file alone**: a cancel that arrives after the link can answer "cancelled" while the file exists, and a Worker that the host ends leaves its staging file.
- **The complete answer as one value to the renderer**: ADR 0066 rejected it, and that stays.

## Consequences

- Each file adapter keeps one contract: the file appears complete or not at all, an existing file stays, and a failed or interrupted document leaves no file.
- The desktop adapter creates the staging file with exclusive access and owner-only permissions (`wx`, `0o600`); the export is a hard link of it, so on macOS and Linux only the researcher's account can read the export; on Windows, Node applies only the write bit of the mode, and the export has the permissions that it inherits from its folder.
- A process that stops during an export leaves its staging file, which has a name until the commit on every platform. A later export into the same folder sweeps it, and until then its name (`<output>.<pid>-<uuid>.zotlit-partial`) tells the researcher what it is.
