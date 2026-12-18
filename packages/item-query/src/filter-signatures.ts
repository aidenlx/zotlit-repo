import type {
  FunctionDefinition,
  PropertyDefinition,
} from "./filter-functions.ts";
import { methodOf, propertyOf, VALUE_TYPES } from "./filter-functions.ts";
import type { FilterValueType } from "./filter-values.ts";

export function methodsNamed(
  name: string,
): readonly (readonly [FilterValueType, FunctionDefinition])[] {
  return VALUE_TYPES.flatMap((type) => {
    const method = methodOf(type, name);
    return method ? [[type, method] as const] : [];
  });
}

export function propertiesNamed(
  name: string,
): readonly (readonly [FilterValueType, PropertyDefinition])[] {
  return VALUE_TYPES.flatMap((type) => {
    const property = propertyOf(type, name);
    return property ? [[type, property] as const] : [];
  });
}
