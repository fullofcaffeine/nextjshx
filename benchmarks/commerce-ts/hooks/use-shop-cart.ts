import { useState } from "react";

import type { Product } from "@/lib/product";

export type CartLine = { product: Product; quantity: number };

/**
 * The shopping bag. Quantities are keyed by slug; lines follow catalogue order.
 * It lives only in this browser tab: there is no checkout, inventory, or persistence.
 */
export function useShopCart(products: readonly Product[]) {
  const [quantities, setQuantities] = useState<Partial<Record<string, number>>>({});

  const lines: CartLine[] = products.flatMap((product) => {
    const quantity = quantities[product.slug] ?? 0;
    return quantity > 0 ? [{ product, quantity }] : [];
  });

  function adjust(slug: string, delta: number) {
    setQuantities((current) => ({
      ...current,
      [slug]: Math.max(0, (current[slug] ?? 0) + delta),
    }));
  }

  return {
    lines,
    count: lines.reduce((sum, line) => sum + line.quantity, 0),
    totalCents: lines.reduce((sum, line) => sum + line.quantity * line.product.priceCents, 0),
    add: (slug: string) => adjust(slug, 1),
    remove: (slug: string) => adjust(slug, -1),
    clear: () => setQuantities({}),
  };
}
