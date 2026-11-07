import { Link } from "wouter";

export function NotFoundPage() {
  return (
    <section className="stack">
      <h1>Pagina non trovata</h1>
      <Link href="/" className="text-link">
        Torna alla home
      </Link>
    </section>
  );
}
