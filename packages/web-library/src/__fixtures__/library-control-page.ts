import { LIBRARY_CHANGE_PATH, LIBRARY_STATE_PATH } from "./library-changes.ts";

export function libraryControlPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fixture library changes</title>
<style>
body { font: 1rem system-ui, sans-serif; max-width: 48rem; margin: 2rem auto; padding: 0 1rem; }
label { display: block; margin: 1rem 0; }
input, select, textarea, button { font: inherit; }
input, select, textarea { display: block; width: 100%; box-sizing: border-box; margin-top: .25rem; }
textarea { font-family: monospace; }
button { margin: .25rem; padding: .5rem; }
</style>
</head>
<body>
<h1>Fixture library changes</h1>
<p>Change the served library, then sync ZotLit. Each successful change makes one write.</p>
<form id="change">
  <label>Library <select name="library" required></select></label>
  <p id="version"></p>
  <label>Object key <input name="key" list="keys" required value="NEWBOOK1"></label>
  <datalist id="keys"></datalist>
  <label>Fields (JSON) <textarea name="fields" rows="10">{
  "itemType": "book",
  "title": "A new research book",
  "dateAdded": "2026-01-05T10:00:00Z",
  "dateModified": "2026-01-05T10:00:00Z"
}</textarea></label>
  <p>For a child Note use itemType "note", parentItem (Item key), and note. For an Annotation use itemType "annotation", parentItem (Attachment key), annotationType and the Annotation fields. For an edit enter only the fields to change. Trash, restore and delete use only the key.</p>
  <fieldset><legend>Items, Notes and Annotations</legend>
    <button name="operation" value="add-item">Add item</button>
    <button name="operation" value="edit-item">Edit item</button>
    <button name="operation" value="trash-item">Trash item</button>
    <button name="operation" value="restore-item">Restore item</button>
    <button name="operation" value="delete-item">Delete item and children</button>
  </fieldset>
  <fieldset><legend>Collections</legend>
    <p>Fields: name and, for a subcollection, parentCollection (Collection key).</p>
    <button name="operation" value="add-collection">Add collection</button>
    <button name="operation" value="edit-collection">Edit collection</button>
    <button name="operation" value="delete-collection">Delete collection</button>
  </fieldset>
</form>
<p id="status" role="status"></p>
<script>
const form = document.getElementById('change');
const select = form.elements.library;
const keys = document.getElementById('keys');
const version = document.getElementById('version');
const status = document.getElementById('status');
let libraries = [];
const showLibrary = () => {
  const library = libraries[Number(select.value)];
  if (!library) return;
  version.textContent = 'Library version: ' + library.version;
  keys.replaceChildren(...[...library.items, ...library.collections].map(({ key, label }) => {
    const option = document.createElement('option');
    option.value = key;
    option.label = label;
    return option;
  }));
};
const refresh = async () => {
  const selected = select.value;
  const response = await fetch('${LIBRARY_STATE_PATH}');
  if (!response.ok) throw new Error(await response.text());
  libraries = await response.json();
  select.replaceChildren(...libraries.map(({ name, ref }, index) => new Option(name + ' (' + ref.type + ' ' + ref.id + ')', index)));
  if (selected !== '') select.value = selected;
  showLibrary();
};
select.addEventListener('change', showLibrary);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const operation = event.submitter.value;
  try {
    const fields = operation.startsWith('add-') || operation.startsWith('edit-') ? JSON.parse(form.elements.fields.value) : {};
    const response = await fetch('${LIBRARY_CHANGE_PATH}', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ library: libraries[Number(select.value)].ref, key: form.elements.key.value, operation, fields })
    });
    if (!response.ok) throw new Error(await response.text());
    const result = await response.json();
    status.textContent = 'Change saved. Library version: ' + result.version;
    await refresh();
  } catch (error) {
    status.textContent = error.message;
  }
});
refresh().catch((error) => { status.textContent = error.message; });
</script>
</body>
</html>`;
}
