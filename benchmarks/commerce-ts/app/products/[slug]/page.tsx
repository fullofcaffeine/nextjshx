import { ArrowRight, Check } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { findProduct, products } from "@/lib/catalog";
import { formatPrice } from "@/lib/product";

export function generateStaticParams() {
  return products.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({
  params,
}: PageProps<"/products/[slug]">): Promise<Metadata> {
  const product = findProduct((await params).slug);
  return product
    ? { title: `${product.name} — Common Ground`, description: product.tagline }
    : { title: "Object unavailable — Common Ground" };
}

export default async function ProductPage({ params }: PageProps<"/products/[slug]">) {
  const product = findProduct((await params).slug);
  if (!product) notFound();

  return (
    <main className="product-detail">
      <header className="detail-header">
        <Link className="detail-mark" href="/">
          Common Ground
        </Link>
        <Button variant="outline" className="detail-back" asChild>
          <Link href="/">Back to objects</Link>
        </Button>
      </header>
      <section className="detail-grid">
        <div className="detail-image">
          <Image
            src={product.image}
            alt={product.alt}
            width={900}
            height={900}
            sizes="(max-width: 760px) 100vw, 55vw"
            preload
          />
          <span>{product.edition}</span>
        </div>
        <div className="detail-copy">
          <Badge variant="outline" className="detail-badge">
            {product.category}
          </Badge>
          <p className="detail-edition">{product.edition}</p>
          <h1>{product.name}</h1>
          <p className="detail-tagline">{product.tagline}</p>
          <strong className="detail-price">{formatPrice(product.priceCents)}</strong>
          <p className="detail-description">{product.description}</p>
          <Link className="detail-cta" href="/#shop-catalog">
            Add from the collection <ArrowRight size={17} strokeWidth={1.7} />
          </Link>
        </div>
      </section>
      <section className="detail-specs">
        <div>
          <span>FOOTPRINT</span>
          <strong>{product.footprint}</strong>
        </div>
        <div>
          <span>LIGHT</span>
          <strong>{product.light}</strong>
        </div>
        <div>
          <span>FIRST HARVEST</span>
          <strong>{product.harvest}</strong>
        </div>
      </section>
      <section className="detail-includes">
        <p>IN THE BOX / 04</p>
        <h2>
          Everything needed.
          <br />
          Nothing disposable.
        </h2>
        <ul>
          {product.includes.map((item) => (
            <li key={item}>
              <Check size={17} strokeWidth={1.7} />
              {item}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
