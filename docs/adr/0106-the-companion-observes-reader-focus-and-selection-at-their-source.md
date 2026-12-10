# The Companion observes reader focus and selection at their source

The reader iframe holds the authoritative selected annotation keys. A sidebar MutationObserver missed deselection when the sidebar was hidden. Wrap the reader's state update method, call the original first, and read the resulting selection without changing reader state. Assign the wrapper directly because prototype reparenting crosses the Gecko chrome/content boundary and can break the reader.
