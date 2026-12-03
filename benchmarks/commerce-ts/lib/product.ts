export type ProductCategory = "systems" | "tools";

export type Product = {
  slug: string;
  name: string;
  edition: string;
  category: ProductCategory;
  /** Whole cents, so cart totals never pick up floating-point drift. */
  priceCents: number;
  tagline: string;
  description: string;
  image: string;
  alt: string;
  footprint: string;
  light: string;
  harvest: string;
  includes: readonly string[];
};

/** `18900` → `"$189.00"`. */
export function formatPrice(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}
