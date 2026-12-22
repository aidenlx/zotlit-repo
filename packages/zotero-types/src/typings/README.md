# Companion host declarations

Import `@zotlit/zotero-types/host` through the Companion tsconfig. This directory owns only the API surface the Companion uses. It does not declare the PDF.js engine; that remains `@zotlit/pdfjs`.

Source baseline: Zotero 9.0.3, commit `451d96a8240bbb607a220f949673d6bc704bb58d`. Source paths below are relative to Zotero. Copyright Corporation for Digital Scholarship, AGPL-3.0-or-later. Firefox platform interfaces credit Mozilla contributors, MPL-2.0. The members that only Zotero 11 has come from commit `05bb14227d2a85edd805d1e2cab2faa2fdda7c6b` (11.0) and name their version.

| Capability | Implementation and symbols                                                                                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| library    | `chrome/content/zotero/xpcom/data/{item,items,libraries,groups}.js`, `collectionTreeRow.js`: Item, Items.get, Libraries.get, Groups.getGroupIDFromLibraryID, CollectionTreeRow; `db.js`: queryAsync                                        |
| reader     | `chrome/content/zotero/xpcom/reader.js`: ReaderInstance, getByTabID, registerEventListener, unregisterEventListener; `notifier.js`: registerObserver, unregisterObserver, notify                                                           |
| menus      | `chrome/content/zotero/xpcom/pluginAPI/{menuManager,itemTreeManager}.js`: MenuData, MenuOptions, context setters, register/unregister, column callbacks                                                                                    |
| host       | `chrome/content/zotero/xpcom/{zotero,prefs,file,http,progressWindow,preferencePanes,utilities_internal}.js`: named Zotero globals and methods                                                                                              |
| extensions | `chrome/content/zotero/xpcom/sync/syncRunner.js`, `storage/{storageLocal,webdav}.js`, `preferences/preferences_sync.jsx`: storage controller and sync pane; `reader.js` and pluginAPI/menuManager.js: private reader hook and menu context |
| platform   | Firefox 140 ESR XPIDL window mediator, docshell, login manager, observer, DNS, focus, URI/security interfaces; Zotero's uses in the above implementations establish the consumed subset                                                    |

The reader submodule pinned by Zotero 9.0.3 is `zotero/reader@9375b4f2bb89b4187adcb6eca209119a1dedf81a`. Its `src/common/reader.js` defines `_state.selectedAnnotationIDs` and `_updateState(state, init)`; these are private integration points and must be rechecked when upgrading Zotero. Zotero 10's optional OSKeyStore supports encrypted login storage; `xpcom/osKeyStore.js` and `xpcom/storage/webdav.js` were checked at Zotero commit `7371c34cab8819b44df8d2ca8aaa1c914ea95b1e`.

For additions, read the implementation first. Check callback arguments, optionality, return values and async behavior. Record the source symbol and version here and in the capability file. Never copy an external declaration package as the source of truth.
