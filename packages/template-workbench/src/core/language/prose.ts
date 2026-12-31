interface ProsePart {
  readonly text: string;
  readonly code: boolean;
}

export function proseParts(text: string): ProsePart[] {
  return text
    .split("`")
    .map((part, at) => ({ text: part, code: at % 2 === 1 }))
    .filter((part) => part.text !== "");
}

export function appendProse(parent: Element, text: string): void {
  const doc = parent.ownerDocument;
  for (const part of proseParts(text))
    if (part.code)
      parent.appendChild(doc.createElement("code")).textContent = part.text;
    else parent.append(part.text);
}
