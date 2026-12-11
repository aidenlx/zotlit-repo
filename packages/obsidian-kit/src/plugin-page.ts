/** Opens the plugin's page in Obsidian's community browser; build each such link with it. */
export const showPluginPage = (id: string): string =>
  `obsidian://show-plugin?id=${encodeURIComponent(id)}`;
