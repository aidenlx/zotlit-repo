Each endpoint follows the Zotero docs, https://www.zotero.org/support/dev/web_api/v3/local_api and https://www.zotero.org/support/dev/web_api/v3/write_requests, and the source they describe.
Cite the source line of each field, header and status that ZotLit reads in the `Source` annotation of its endpoint, as `<repo>@<tag|sha>:<path>:<line>`.
After you raise a version in `src/compat.ts`, diff each cited file between the old and the new tag, review each endpoint that cites it, and update its citations.
