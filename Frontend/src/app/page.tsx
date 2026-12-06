import Link from "next/link";
import { ArrowRight, Droplet } from "lucide-react";

export default function HomePage() {
  return <main className="auth-page public-home">
    <header className="auth-topbar">
      <Link href="/" className="auth-brand" aria-label="Adaptive Water Station home">
        <span className="auth-brand-mark"><Droplet size={17} strokeWidth={2.5}/></span>
        <span><strong>ADAPTIVE WATER STATION</strong></span>
      </Link>
    </header>
    <section className="public-home-content">
      <div className="public-home-copy">
        <h1>Water operations,<br/>made clearer.</h1>
        <Link href="/login" className="btn btn-primary">Sign in <ArrowRight size={14}/></Link>
      </div>
      <div className="public-home-art" aria-hidden="true"><div className="public-home-water"><Droplet size={24}/></div><span className="public-orbit orbit-one"/><span className="public-orbit orbit-two"/></div>
    </section>
  </main>;
}
