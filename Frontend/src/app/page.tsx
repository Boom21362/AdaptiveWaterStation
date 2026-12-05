import Link from "next/link";
import { ArrowRight, Droplet, ShieldCheck } from "lucide-react";

export default function HomePage() {
  return <main className="auth-page public-home">
    <header className="auth-topbar">
      <Link href="/" className="auth-brand" aria-label="Adaptive Water Station home">
        <span className="auth-brand-mark"><Droplet size={17} strokeWidth={2.5}/></span>
        <span><strong>ADAPTIVE WATER STATION</strong><small>Station operations</small></span>
      </Link>
      <Link href="/login" className="btn btn-primary">Admin sign in <ArrowRight size={14}/></Link>
    </header>
    <section className="public-home-content">
      <div className="public-home-copy">
        <div className="welcome-kicker"><ShieldCheck size={13}/> ADMIN WORKSPACE</div>
        <h1>Water operations,<br/>made clearer.</h1>
        <p>Monitor your assigned water stations and their activity from one secure workspace.</p>
        <Link href="/login" className="btn btn-primary">Sign in to continue <ArrowRight size={14}/></Link>
        <div className="public-home-note">Authorized administrators only</div>
      </div>
      <div className="public-home-art" aria-hidden="true"><div className="public-home-water"><Droplet size={24}/></div><span className="public-orbit orbit-one"/><span className="public-orbit orbit-two"/></div>
    </section>
    <footer className="auth-footer"><span>Adaptive Water Station</span><span>Secure admin access</span></footer>
  </main>;
}
