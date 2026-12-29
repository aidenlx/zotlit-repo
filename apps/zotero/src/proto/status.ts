// PROTOTYPE.
export type SliceState = "idle" | "connecting" | "ready";

export const statusMessage = (
  state: SliceState,
): { id: string; args?: string } | undefined => {
  if (state === "connecting") return { id: "zotlit-prefs-cloud-requesting" };
  if (state === "ready")
    return {
      id: "zotlit-prefs-cloud-usage",
      args: JSON.stringify({ used: "1 GB", limit: "10 GB" }),
    };
  return undefined;
};
