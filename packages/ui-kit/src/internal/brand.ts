/**
 * Compile-time nominal primitive branding helpers (zero runtime state).
 */

declare const BRAND: unique symbol

/** A string carrying a compile-time-only brand `B`. */
export type Branded<B extends string> = string & { readonly [BRAND]: B }

/** A number carrying a compile-time-only brand `B`. */
export type BrandedNumber<B extends string> = number & { readonly [BRAND]: B }

/** Apply a compile-time string brand without changing the underlying runtime value. */
export function brandString<T extends Branded<string>>(value: string | T): T {
  return value as T
}

/** Apply a compile-time number brand without changing the underlying runtime value. */
export function brandNumber<T extends BrandedNumber<string>>(value: number | T): T {
  return value as T
}
