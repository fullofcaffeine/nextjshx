import Link from "next/link";

export default function ProductNotFound() {
  return (
    <main className="missing-product">
      <span>404 / OBJECT NOT FOUND</span>
      <h1>This bed is empty.</h1>
      <p>The requested growing object is not part of this season&apos;s catalogue.</p>
      <Link href="/">Return to Common Ground</Link>
    </main>
  );
}
