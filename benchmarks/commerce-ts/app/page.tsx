import { Sprout } from "lucide-react";
import Link from "next/link";

import { Shop } from "@/components/shop";
import { Badge } from "@/components/ui/badge";
import { products } from "@/lib/catalog";

export default function StorePage() {
  return (
    <main>
      <header className="shop-header">
        <Link className="shop-mark" href="/">
          <Sprout size={20} strokeWidth={1.7} />
          <strong>Common Ground</strong>
        </Link>
        <nav aria-label="Shop navigation">
          <a href="#shop-catalog">Objects</a>
          <a href="#principles">Principles</a>
          <a href="#support">Support</a>
        </nav>
        <span>GROWING SEASON / 2026</span>
      </header>
      <section className="shop-hero">
        <div className="hero-copy">
          <Badge variant="outline" className="season-badge">
            Small-space horticulture
          </Badge>
          <h1>
            Grow food.
            <br />
            <em>Keep the room.</em>
          </h1>
          <p>
            Quiet indoor systems and lasting seed tools for people who want a harvest—not another
            appliance.
          </p>
          <a href="#shop-catalog">Shop the first collection ↘</a>
        </div>
        <div className="hero-object" aria-label="Abstract modular indoor garden">
          <i className="pot pot-one" />
          <i className="pot pot-two" />
          <i className="pot pot-three" />
          <span className="stem stem-one" />
          <span className="stem stem-two" />
          <span className="stem stem-three" />
          <b>03 / OBJECTS FOR DAILY GROWING</b>
        </div>
      </section>
      <Shop products={products} />
      <section id="principles" className="shop-principles">
        <p>OUR STANDARD / 04</p>
        <h2>
          Less plastic.
          <br />
          More seasons.
        </h2>
        <ol>
          <li>
            <span>01</span>Repairable pumps
          </li>
          <li>
            <span>02</span>Replaceable light bars
          </li>
          <li>
            <span>03</span>Food-safe reservoirs
          </li>
          <li>
            <span>04</span>Flat-pack service parts
          </li>
        </ol>
      </section>
      <footer id="support" className="shop-footer">
        <strong>Common Ground</strong>
        <p>Objects for growing a little food, very well.</p>
        <a href="mailto:grow@commonground.example">grow@commonground.example</a>
        <small>Fictional store / TypeScript showcase</small>
      </footer>
    </main>
  );
}
