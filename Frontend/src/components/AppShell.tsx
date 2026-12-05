"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, ChevronRight, CircleHelp, Droplet, LayoutDashboard, MapPin, Settings2, Waves, Activity, FlaskConical, Gauge, LogOut, UserRound, X, ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useAdminAuth } from "@/app/providers";

const primaryNav = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/station", label: "Station management", icon: MapPin },
  { href: "/alert", label: "Alerts & notifications", icon: Bell },
];
const detailNav = [
  { key: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { key: "sensors", label: "Sensor status", icon: Activity },
  { key: "tank", label: "Tank management", icon: Droplet },
  { key: "analysis", label: "Water analysis", icon: FlaskConical },
  { key: "settings", label: "Station settings", icon: Settings2 },
  { key: "alerts", label: "Station alerts", icon: Bell },
];

export function AppShell({ children, title }: { children: ReactNode; title?: string }) {
  const pathname = usePathname();
  const { admin, stations, stationsError, signOut } = useAdminAuth();
  const [profileOpen, setProfileOpen] = useState(false);
  const [showLogout, setShowLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const stationMatch = pathname.match(/^\/station\/([^/]+)/);
  const stationId = stationMatch?.[1];
  const baseStation = stationId ? `/station/${stationId}` : "";
  return <div className="app-shell min-h-screen flex">
    <aside className="sidebar">
      <Link className="brand" href="/">
        <span className="brand-mark"><Droplet size={18} strokeWidth={2.5} /></span>
        <span className="brand-word"><div className="brand-title">AWS WATER SYSTEM</div><div className="brand-subtitle">Station operations</div></span>
      </Link>
      <div className="side-label">Workspace</div>
      <nav className="nav-list" aria-label="Main navigation">
        {primaryNav.map(({ href, label, icon: Icon }) => {
          const active = href === "/station" ? pathname.startsWith("/station") : pathname === href || (href === "/dashboard" && pathname === "/");
          return <Link key={href} href={href} className={`nav-link ${active && !stationId ? "active" : ""}`} title={label}>
            <span className="nav-icon"><Icon size={16} /></span><span className="nav-text">{label}</span>
          </Link>;
        })}
      </nav>
      {stationId && <>
        <div className="side-label">Station · {stationId.toUpperCase()}</div>
        <nav className="nav-list" aria-label="Station navigation">
          {detailNav.map(({ key, label, icon: Icon }) => {
            const active = pathname === baseStation && key === "dashboard";
            return <Link key={key} href={`${baseStation}${key === "dashboard" ? "" : `?view=${key}`}`} className={`nav-link ${active ? "active" : ""}`} title={label}>
              <span className="nav-icon"><Icon size={15} /></span><span className="nav-text">{label}</span>
            </Link>;
          })}
        </nav>
      </>}
      <div className="sidebar-bottom">
        <div className="connection-card"><div><div className="connection-title">API data source</div><div className="connection-meta">Status shown on dashboard</div></div></div>
      </div>
    </aside>
    <div className="main-area">
      <header className="topbar">
        <div className="crumb"><Link href="/dashboard">Workspace</Link><ChevronRight size={12}/><strong>{title ?? (stationId ? "Station overview" : pathname.includes("alert") ? "Alerts" : pathname.includes("station") ? "Station management" : "Dashboard")}</strong></div>
        <div className="top-actions"><button className="date-pill" type="button"><Waves size={13}/><span>Bangkok, Thailand</span></button><Link className="icon-button" href="/alert" aria-label="View alerts"><Bell size={15}/></Link><button className="icon-button" aria-label="Help"><CircleHelp size={15}/></button><div className="profile-anchor"><button className="profile-trigger" type="button" onClick={() => setProfileOpen(value => !value)} aria-expanded={profileOpen}><span className="avatar">{admin?.email?.slice(0,1).toUpperCase() ?? "A"}</span><ChevronDown size={12}/></button>{profileOpen && <><button className="profile-dismiss" aria-label="Close profile menu" onClick={() => setProfileOpen(false)}/><div className="profile-menu"><div className="profile-menu-heading"><span className="avatar">{admin?.email?.slice(0,1).toUpperCase() ?? "A"}</span><span><strong>{admin?.email?.split("@")[0] ?? "Admin"}</strong><small>Administrator</small></span></div><button className="profile-menu-item" type="button" onClick={() => {setProfileOpen(false);(document.getElementById("admin-details-dialog") as HTMLDialogElement | null)?.showModal();}}><UserRound size={14}/> View admin details</button><button className="profile-menu-item logout" type="button" onClick={() => {setProfileOpen(false);setShowLogout(true);}}><LogOut size={14}/> Sign out</button></div></>}</div></div>
      </header>
      {children}
    </div>
    <dialog id="admin-details-dialog" className="app-dialog"><div className="dialog-head"><div><span className="dialog-eyebrow">ACCOUNT</span><h2>Admin details</h2></div><button className="dialog-close" aria-label="Close" onClick={() => (document.getElementById("admin-details-dialog") as HTMLDialogElement | null)?.close()}><X size={17}/></button></div><div className="admin-detail-list"><div><span>Email</span><strong>{admin?.email ?? "—"}</strong></div><div><span>Username</span><strong>{admin?.email?.split("@")[0] ?? "—"}</strong><small>Shown from the email address</small></div><div className="admin-stations"><span>Stations you can access</span>{stationsError ? <small>{stationsError}</small> : stations.length ? <ul>{stations.map((station, index) => <li key={String(station.id ?? index)}>{String(station.name ?? station.station_name ?? `Station ${station.id ?? index + 1}`)}</li>)}</ul> : <small>No assigned stations found.</small>}</div></div><div className="dialog-actions"><button className="btn btn-secondary" onClick={() => (document.getElementById("admin-details-dialog") as HTMLDialogElement | null)?.close()}>Close</button></div></dialog>
    {showLogout && <div className="dialog-backdrop" role="presentation"><section className="app-dialog logout-dialog" role="alertdialog" aria-modal="true" aria-labelledby="logout-heading"><div className="dialog-head"><div><span className="dialog-eyebrow">END SESSION</span><h2 id="logout-heading">Sign out?</h2></div><button className="dialog-close" aria-label="Close" onClick={() => setShowLogout(false)}><X size={17}/></button></div><p className="dialog-copy">You will need to sign in again to access station data.</p><div className="dialog-actions"><button className="btn btn-secondary" disabled={loggingOut} onClick={() => setShowLogout(false)}>Cancel</button><button className="btn btn-danger" disabled={loggingOut} onClick={async () => {setLoggingOut(true);await signOut();setLoggingOut(false);}}><LogOut size={14}/>{loggingOut ? "Signing out…" : "Sign out"}</button></div></section></div>}
  </div>;
}

export function PageHeading({ eyebrow, title, subtitle, actions }: { eyebrow?: string; title: string; subtitle?: string; actions?: ReactNode }) {
  return <div className="page-heading"><div>{eyebrow && <div className="eyebrow"><span className="pulse"/>{eyebrow}</div>}<h1>{title}</h1>{subtitle && <div className="page-subtitle">{subtitle}</div>}</div>{actions && <div className="heading-actions">{actions}</div>}</div>;
}
