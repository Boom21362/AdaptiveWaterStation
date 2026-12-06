import { AppShell, PageHeading } from "@/components/AppShell";
import { AlertManager } from "@/components/AlertManager";

export default function AlertPage() {
  return <AppShell title="Alerts"><main className="content"><PageHeading title="Alert management"/><AlertManager/></main></AppShell>;
}
