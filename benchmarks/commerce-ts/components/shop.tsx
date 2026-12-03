"use client";

import { Minus, Plus, ShoppingBag } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useShopCart, type CartLine } from "@/hooks/use-shop-cart";
import { formatPrice, type Product, type ProductCategory } from "@/lib/product";
import { cn } from "@/lib/utils";

type CatalogFilter = "all" | ProductCategory;

const filters: { value: CatalogFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "systems", label: "Systems" },
  { value: "tools", label: "Tools" },
];

/** The interactive catalogue: category filter, product cards, and the shopping-bag sheet. */
export function Shop({ products }: { products: readonly Product[] }) {
  const [filter, setFilter] = useState<CatalogFilter>("all");
  const cart = useShopCart(products);
  const visible =
    filter === "all" ? products : products.filter((product) => product.category === filter);

  return (
    <section id="shop-catalog" className="shop-catalog">
      <div className="catalog-toolbar">
        <div>
          <span>CATALOGUE / 03 OBJECTS</span>
          <p>Filter the current growing season.</p>
        </div>
        <div className="catalog-filters" role="group" aria-label="Filter products">
          {filters.map(({ value, label }) => (
            <Button
              key={value}
              variant="ghost"
              type="button"
              className={cn("filter-button", filter === value && "active")}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </Button>
          ))}
        </div>
        <Sheet>
          <SheetTrigger asChild>
            <Button variant="outline" size="lg" type="button" className="cart-trigger">
              <ShoppingBag size={18} strokeWidth={1.6} /> Bag{" "}
              <span id="cart-count">{cart.count}</span>
            </Button>
          </SheetTrigger>
          <SheetContent className="cart-sheet">
            <SheetHeader className="cart-sheet-header">
              <span className="receipt-kicker">COMMON GROUND / ORDER NOTE</span>
              <SheetTitle>Your growing bag</SheetTitle>
              <SheetDescription>Tools selected for the next small harvest.</SheetDescription>
            </SheetHeader>
            <div id="cart-lines" className="cart-lines">
              {cart.lines.length === 0 ? (
                <div className="empty-bag">
                  <ShoppingBag size={18} strokeWidth={1.6} />
                  <p>Nothing planted yet.</p>
                  <span>Add an object from the catalogue.</span>
                </div>
              ) : (
                <div className="cart-line-list">
                  {cart.lines.map((line) => (
                    <CartLineItem
                      key={line.product.slug}
                      line={line}
                      onAdd={() => cart.add(line.product.slug)}
                      onRemove={() => cart.remove(line.product.slug)}
                    />
                  ))}
                </div>
              )}
            </div>
            <SheetFooter className="cart-sheet-footer">
              <div className="receipt-total">
                <span>ESTIMATED TOTAL</span>
                <strong id="cart-total">{formatPrice(cart.totalCents)}</strong>
              </div>
              <Button className="checkout-button" disabled={cart.count === 0}>
                Review order
              </Button>
              <SheetClose asChild>
                <Button variant="outline" type="button">
                  Keep shopping
                </Button>
              </SheetClose>
              <button className="clear-bag" type="button" onClick={cart.clear}>
                Clear bag
              </button>
            </SheetFooter>
          </SheetContent>
        </Sheet>
      </div>
      <div className="product-grid">
        {visible.map((product) => (
          <ProductCard key={product.slug} product={product} onAdd={() => cart.add(product.slug)} />
        ))}
      </div>
    </section>
  );
}

function ProductCard({ product, onAdd }: { product: Product; onAdd: () => void }) {
  return (
    <Card className="product-card">
      <div className="product-visual">
        <Link href={`/products/${product.slug}`}>
          <Image
            src={product.image}
            alt={product.alt}
            width={720}
            height={720}
            sizes="(max-width: 700px) 100vw, 33vw"
          />
        </Link>
        <Badge variant="outline">
          {product.category === "systems" ? "Growing system" : "Seed tool"}
        </Badge>
      </div>
      <CardHeader>
        <div>
          <span>{product.edition}</span>
          <strong>{formatPrice(product.priceCents)}</strong>
        </div>
        <Link href={`/products/${product.slug}`}>
          <h2>{product.name}</h2>
        </Link>
      </CardHeader>
      <CardContent>
        <p>{product.tagline}</p>
      </CardContent>
      <CardFooter>
        <Button variant="outline" type="button" className="add-button" onClick={onAdd}>
          Add to bag <Plus size={17} strokeWidth={1.7} />
        </Button>
      </CardFooter>
    </Card>
  );
}

function CartLineItem({
  line: { product, quantity },
  onAdd,
  onRemove,
}: {
  line: CartLine;
  onAdd: () => void;
  onRemove: () => void;
}) {
  return (
    <article className="cart-line">
      {/* eslint-disable-next-line @next/next/no-img-element -- a decorative, CSS-sized thumbnail; next/image would not optimize an SVG anyway */}
      <img src={product.image} alt="" />
      <div>
        <span>{product.edition}</span>
        <strong>{product.name}</strong>
        <small>{formatPrice(product.priceCents)}</small>
      </div>
      <div className="line-quantity">
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          className="line-remove"
          aria-label={`Remove one ${product.name}`}
          onClick={onRemove}
        >
          <Minus size={14} strokeWidth={1.8} />
        </Button>
        <b>{quantity}</b>
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          className="line-add"
          aria-label={`Add one ${product.name}`}
          onClick={onAdd}
        >
          <Plus size={14} strokeWidth={1.8} />
        </Button>
      </div>
    </article>
  );
}
