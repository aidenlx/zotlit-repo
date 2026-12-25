export const usableMeasure = (pluginId: string): string =>
  `${pluginId}:onload-to-usable`;

const onloadMark = (pluginId: string): string => `${pluginId}:onload`;

export function markOnload(pluginId: string): void {
  performance.mark(onloadMark(pluginId));
}

export function measureUsable(pluginId: string): void {
  performance.measure(usableMeasure(pluginId), onloadMark(pluginId));
}
