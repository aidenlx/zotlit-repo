/**
 * Opens the plugin's page in Obsidian's community browser; build each such link with it.
 * With no `vault`, desktop Obsidian opens the page in the vault window that last had focus.
 */
export const showPluginPage = (id: string, vault?: string): string =>
  `obsidian://show-plugin?${new URLSearchParams(vault === undefined ? { id } : { vault, id }).toString()}`;
