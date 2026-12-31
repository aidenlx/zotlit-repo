type Span = Pick<DOMRect, "top" | "bottom">;

interface Sides {
  readonly anchor: Span;
  readonly free: Span;
}

export interface SidePlace {
  readonly side: "above" | "below";
  readonly edge: number;
  readonly room: number;
}

function above({ anchor, free }: Sides): SidePlace {
  const edge = Math.min(anchor.top, free.bottom);
  return { side: "above", edge, room: edge - free.top };
}

function below({ anchor, free }: Sides): SidePlace {
  const edge = Math.max(anchor.bottom, free.top);
  return { side: "below", edge, room: free.bottom - edge };
}

export function roomierSide(sides: Sides): SidePlace {
  const [over, under] = [above(sides), below(sides)];
  return over.room > under.room ? over : under;
}

export function sidePlace({
  height,
  ...sides
}: Sides & { readonly height: number }): SidePlace {
  const under = below(sides);
  return under.room < height ? roomierSide(sides) : under;
}
