/** @jsxImportSource preact */
import type {
  ContentFrame,
  DrawnContent,
  ReaderForm,
} from "#/core/extensions/contribution.ts";
import type { JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { useChrome } from "#/core/chrome/model.ts";

export function ExtensionContent(props: {
  readonly content: DrawnContent;
  readonly form: ReaderForm;
  readonly part: string;
  readonly className?: string;
}): JSX.Element {
  const { shell, registry } = useChrome();
  const { content, form, part, className } = props;
  const place = useRef<HTMLDivElement>(null);
  const formRef = useRef(form);
  const followersRef = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    if (formRef.current === form) return;
    formRef.current = form;
    for (const tell of followersRef.current) tell();
  }, [form]);
  useLayoutEffect(() => {
    const frame: ContentFrame = {
      form: {
        get: () => formRef.current,
        subscribe: (listener) => {
          let last = formRef.current;
          const tell = () => {
            const before = last;
            last = formRef.current;
            listener(last, before);
          };
          const { current } = followersRef;
          current.add(tell);
          return () => current.delete(tell);
        },
      },
      shown: {
        get: () => registry.get(shell).front,
        subscribe: (listener) => {
          let last = registry.get(shell).front;
          return registry.subscribe(shell, ({ front }) => {
            if (front === last) return;
            last = front;
            listener(front, !front);
          });
        },
      },
    };
    const mount = content.mount(place.current!, frame);
    return () => void mount.saveAndUnmount();
  }, [content, registry, shell]);
  return <div ref={place} data-zpr-part={part} className={className} />;
}
