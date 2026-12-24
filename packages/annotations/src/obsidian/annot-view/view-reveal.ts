import { Context } from "effect";

export interface PaperOfAnnotation {
  readonly itemKey: string;
  readonly attachmentKey: string;
}

export class AnnotationViewReveal extends Context.Service<
  AnnotationViewReveal,
  {
    readonly cardShown: (annotationKey: string) => boolean;
    readonly revealAnnotation:
      | ((annotationKey: string, turnTo?: PaperOfAnnotation) => void)
      | null;
  }
>()("zotlit/annotations/AnnotationViewReveal") {}
