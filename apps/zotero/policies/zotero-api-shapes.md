# Zotero 9 / 10 API shapes

Both majors are supported, so code that touches an API they shape differently tests for the **presence of the Zotero 10 name** and falls through to the Zotero 9 one.

- `src/menus/collection-scope.ts` holds the pattern.
