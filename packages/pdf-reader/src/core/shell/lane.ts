const MIN_TOOL_PX = 44;
const PEEK_OF_TOOL = 0.5;

export function toolWidth(room: number, count: number): number {
  const fit = room / MIN_TOOL_PX;
  return fit >= count
    ? room / count
    : room / (Math.max(1, Math.floor(fit - PEEK_OF_TOOL)) + PEEK_OF_TOOL);
}

export function slideTo(
  index: number,
  lane: {
    readonly tool: number;
    readonly count: number;
    readonly room: number;
    readonly from: number;
  },
): number | null {
  const { tool, count, room, from } = lane;
  const most = tool * count - room;
  if (most < 1) return null;
  const least = tool * (index + 1 + PEEK_OF_TOOL) - room;
  const to = Math.min(tool * (index - PEEK_OF_TOOL), Math.max(from, least));
  const kept = Math.min(most, Math.max(0, to));
  return Math.abs(kept - from) < 1 ? null : kept;
}
