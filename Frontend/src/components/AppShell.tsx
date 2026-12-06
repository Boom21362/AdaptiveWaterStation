"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, Bell, ChevronDown, ChevronRight, CircleHelp, Droplet, FlaskConical, LayoutDashboard, LogOut, MapPin, Settings2, UserRound, Waves, X } from "lucide-react";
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
  const [showAdminDetails, setShowAdminDetails] = useState(false);
  const [showProjectInfo, setShowProjectInfo] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const stationMatch = pathname.match(/^\/station\/([^/]+)/);
  const stationId = stationMatch?.[1];
  const baseStation = stationId ? `/station/${stationId}` : "";
  const closeModals = () => { setShowLogout(false); setShowAdminDetails(false); setShowProjectInfo(false); };

  return <div className="app-shell min-h-screen flex">
    <aside className="sidebar">
      <Link className="brand" href="/">
        <span className="brand-mark"><Droplet size={18} strokeWidth={2.5}/></span>
        <span className="brand-word"><div className="brand-title">AWS WATER SYSTEM</div><div className="brand-subtitle">Station operations</div></span>
      </Link>
      <div className="side-label">Workspace</div>
      <nav className="nav-list" aria-label="Main navigation">
        {primaryNav.map(({ href, label, icon: Icon }) => {
          const active = href === "/station" ? pathname.startsWith("/station") : pathname === href;
          return <Link key={href} href={href} className={`nav-link ${active && !stationId ? "active" : ""}`} title={label}><span className="nav-icon"><Icon size={16}/></span><span className="nav-text">{label}</span></Link>;
        })}
      </nav>
      {stationId && <>
        <div className="side-label">Station · {stationId.toUpperCase()}</div>
        <nav className="nav-list" aria-label="Station navigation">
          {detailNav.map(({ key, label, icon: Icon }) => <Link key={key} href={`${baseStation}${key === "dashboard" ? "" : `?view=${key}`}`} className={`nav-link ${pathname === baseStation && key === "dashboard" ? "active" : ""}`} title={label}><span className="nav-icon"><Icon size={15}/></span><span className="nav-text">{label}</span></Link>)}
        </nav>
      </>}
      <div className="sidebar-bottom"><div className="connection-card"><div><div className="connection-title">API data source</div><div className="connection-meta">Status shown on dashboard</div></div></div></div>
    </aside>

    <div className="main-area">
      <header className="topbar">
        <div className="crumb"><Link href="/dashboard">Workspace</Link><ChevronRight size={12}/><strong>{title ?? (stationId ? "Station overview" : pathname.includes("alert") ? "Alerts" : pathname.includes("station") ? "Station management" : "Dashboard")}</strong></div>
        <div className="top-actions"><button className="date-pill" type="button"><Waves size={13}/><span>Bangkok, Thailand</span></button><Link className="icon-button" href="/alert" aria-label="View alerts"><Bell size={15}/></Link><button className="icon-button" type="button" aria-label="Project information" title="Project information" onClick={() => setShowProjectInfo(true)}><CircleHelp size={15}/></button>
          <div className="profile-anchor"><button className="profile-trigger" type="button" onClick={() => setProfileOpen(value => !value)} aria-expanded={profileOpen}><span className="avatar">{admin?.email?.slice(0,1).toUpperCase() ?? "A"}</span><ChevronDown size={12}/></button>{profileOpen && <><button className="profile-dismiss" aria-label="Close profile menu" onClick={() => setProfileOpen(false)}/><div className="profile-menu"><div className="profile-menu-heading"><span className="avatar">{admin?.email?.slice(0,1).toUpperCase() ?? "A"}</span><span><strong>{admin?.email?.split("@")[0] ?? "Admin"}</strong><small>Administrator</small></span></div><button className="profile-menu-item" type="button" onClick={() => {setProfileOpen(false);setShowAdminDetails(true);}}><UserRound size={14}/> View admin details</button><button className="profile-menu-item logout" type="button" onClick={() => {setProfileOpen(false);setShowLogout(true);}}><LogOut size={14}/> Sign out</button></div></>}</div>
        </div>
      </header>
      {children}
    </div>

    {(showAdminDetails || showProjectInfo || showLogout) && <div className="dialog-backdrop" role="presentation" onMouseDown={event => {if (event.target === event.currentTarget && !loggingOut) closeModals();}} onKeyDown={event => {if (event.key === "Escape" && !loggingOut) closeModals();}}>
      {showAdminDetails && <section className="app-dialog admin-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-details-heading"><div className="dialog-head"><div><span className="dialog-eyebrow">ACCOUNT</span><h2 id="admin-details-heading">Admin details</h2></div><button className="dialog-close" aria-label="Close admin details" onClick={() => setShowAdminDetails(false)}><X size={17}/></button></div><div className="admin-detail-list"><div><span>Email</span><strong>{admin?.email ?? "—"}</strong></div><div><span>Username</span><strong>{admin?.email?.split("@")[0] ?? "—"}</strong><small>Shown from the email address</small></div><div className="admin-stations"><span>Stations you can access</span>{stationsError ? <small>{stationsError}</small> : stations.length ? <ul>{stations.map((station,index) => <li key={String(station.id ?? index)}>{String(station.name ?? station.station_name ?? `Station ${station.id ?? index + 1}`)}</li>)}</ul> : <small>No assigned stations found.</small>}</div></div><div className="dialog-actions"><button className="btn btn-secondary" onClick={() => setShowAdminDetails(false)}>Close</button></div></section>}

      {showProjectInfo && <section className="app-dialog project-dialog" role="dialog" aria-modal="true" aria-labelledby="project-info-heading"><div className="dialog-head"><div><span className="dialog-eyebrow">PROJECT OVERVIEW</span><h2 id="project-info-heading">Adaptive Water Station</h2></div><button className="dialog-close" aria-label="Close project information" onClick={() => setShowProjectInfo(false)}><X size={17}/></button></div><div className="project-info-content"><section className="project-statement"><h3>Problem statement</h3><p>Manual water stations require users to operate the tap themselves. Automatic stations start filling when a bottle is placed, but a fixed volume can leave a bottle partly full or cause water to overflow. This project aims to adapt filling to the bottle and stop near its estimated capacity (95–100%), reducing waiting and water waste.</p></section><section className="project-team"><h3>Project team</h3><ul><li><span>System Architect &amp; Integration</span><strong>6833123021 · Thiraphat Pholboon</strong></li><li><span>Embedded Developer · Sensor Node</span><strong>6833071021 · Napat Putsorn</strong></li><li><span>Embedded Developer · Gateway &amp; Cloud</span><strong>6833166021 · Pannawit Wanitsuwan</strong></li><li><span>UI/UX &amp; Dashboard Developer</span><strong>6833099621 · Thipakon Phangbudda</strong></li><li><span>Project Manager &amp; Test Lead</span><strong>6833219621 · Poopet Suppatsat</strong></li></ul></section><div className="project-course">CEDT 03 · 2110356 · Semester 1/2026<br/>Department of Computer Engineering<br/>Faculty of Engineering, Chulalongkorn University</div></div><div className="dialog-actions"><button className="btn btn-secondary" onClick={() => setShowProjectInfo(false)}>Close</button></div></section>}

      {showLogout && <section className="app-dialog logout-dialog" role="alertdialog" aria-modal="true" aria-labelledby="logout-heading"><div className="dialog-head"><div><span className="dialog-eyebrow">END SESSION</span><h2 id="logout-heading">Sign out?</h2></div><button className="dialog-close" aria-label="Close" onClick={() => setShowLogout(false)}><X size={17}/></button></div><p className="dialog-copy">You will need to sign in again to access station data.</p><div className="dialog-actions"><button className="btn btn-secondary" disabled={loggingOut} onClick={() => setShowLogout(false)}>Cancel</button><button className="btn btn-danger" disabled={loggingOut} onClick={async () => {setLoggingOut(true);await signOut();setLoggingOut(false);}}><LogOut size={14}/>{loggingOut ? "Signing out…" : "Sign out"}</button></div></section>}
    </div>}
  </div>;
}

export function PageHeading({ eyebrow, title, subtitle, actions }: { eyebrow?: string; title: string; subtitle?: string; actions?: ReactNode }) {
  return <div className="page-heading"><div>{eyebrow && <div className="eyebrow"><span className="pulse"/>{eyebrow}</div>}<h1>{title}</h1>{subtitle && <div className="page-subtitle">{subtitle}</div>}</div>{actions && <div className="heading-actions">{actions}</div>}</div>;
}
