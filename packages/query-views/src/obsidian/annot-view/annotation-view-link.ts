import type { Option } from "effect";
import { Context } from "effect";

export class AnnotationViewLink extends Context.Service<
  AnnotationViewLink,
  { readonly showItem: Option.Option<(indexedKey: string) => void> }
>()("zotlit/query-views/AnnotationViewLink") {}
