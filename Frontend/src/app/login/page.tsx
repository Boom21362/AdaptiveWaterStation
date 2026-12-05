"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Droplet, Eye, EyeOff, LockKeyhole, Mail } from "lucide-react";
import { useAdminAuth } from "@/app/providers";

export default function LoginPage() {
  const router = useRouter();
  const { signIn } = useAdminAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    const message = await signIn(email, password);
    setSubmitting(false);
    if (message) setError(message);
    else router.replace("/dashboard");
  }

  return <main className="auth-page">
    <header className="auth-topbar">
      <Link href="/" className="auth-brand" aria-label="Adaptive Water Station home">
        <span className="auth-brand-mark"><Droplet size={17} strokeWidth={2.5}/></span>
        <span><strong>ADAPTIVE WATER STATION</strong><small>Station operations</small></span>
      </Link>
      <Link href="/" className="auth-back"><ArrowLeft size={14}/> Back to overview</Link>
    </header>

    <section className="auth-card" aria-labelledby="auth-heading">
      <div className="auth-card-mark"><LockKeyhole size={17}/></div>
      <div className="auth-eyebrow">ADMIN WORKSPACE</div>
      <h1 id="auth-heading">Welcome back</h1>
      <p className="auth-subtitle">Sign in to manage your assigned water stations.</p>

      <form className="auth-form" onSubmit={handleSubmit}>
        <label className="auth-field"><span>Email address</span><span className="auth-input-wrap"><Mail size={15}/><input name="email" type="email" autoComplete="username" placeholder="you@example.com" value={email} onChange={event => setEmail(event.target.value)} required/></span></label>
        <label className="auth-field"><span>Password</span><span className="auth-input-wrap"><LockKeyhole size={15}/><input name="password" type={showPassword ? "text" : "password"} autoComplete="current-password" placeholder="Enter your password" value={password} onChange={event => setPassword(event.target.value)} required/><button className="auth-password-toggle" type="button" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? <EyeOff size={15}/> : <Eye size={15}/>}</button></span></label>
        {error && <div className="auth-notice auth-error" role="alert">{error}</div>}
        <button className="auth-submit" type="submit" disabled={submitting}>{submitting ? "Signing in…" : "Sign in"}<ArrowRight size={15}/></button>
      </form>
      <div className="auth-switch auth-admin-note">Administrator accounts are provisioned by your system operator.</div>
    </section>
    <footer className="auth-footer"><span>Adaptive Water Station</span><span>Secure admin access</span></footer>
  </main>;
}
