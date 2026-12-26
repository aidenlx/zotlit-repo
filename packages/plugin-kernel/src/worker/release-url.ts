export const resourceReleaseUrl = (
  repository: string,
  pluginVersion: string,
): string =>
  `https://github.com/${repository}/releases/download/res-${pluginVersion}`;
