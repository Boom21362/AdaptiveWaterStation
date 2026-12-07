import { Droplet } from "lucide-react";

export default function Loading() {
  return <main className="route-loading" aria-live="polite" aria-label="Loading page">
    <div className="route-loading-mark"><Droplet size={18}/></div>
    <div className="route-loading-track"><span/></div>
    <p>Loading station workspace</p>
  </main>;
}
