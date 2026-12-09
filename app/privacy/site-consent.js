"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ConsentControls } from "../../lib/privacy-consent/controls";
import { consentPurposes, consentStore } from "./consent-config.mjs";

export default function SiteConsent({ children }) {
  const record = useSyncExternalStore(consentStore.subscribe, consentStore.getSnapshot, consentStore.getServerSnapshot);
  const pathname = usePathname();
  const [showFirstVisitPrompt, setShowFirstVisitPrompt] = useState(null);
  const needsRegionCheck = !record && showFirstVisitPrompt === null;

  useEffect(() => {
    if (!needsRegionCheck || consentStore.getSnapshot()) return;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    let active = true;

    async function checkPromptRegion() {
      try {
        const response = await fetch("/api/privacy-prompt", { cache: "no-store", signal: controller.signal });
        const result = response.ok ? await response.json() : null;
        if (!active) return;
        const showPrompt = result?.showPrompt !== false;
        // Where no prompt is required, analytics and diagnostics start enabled.
        // The stored choice keeps Settings and later visits consistent.
        if (!showPrompt && !consentStore.getSnapshot()) {
          consentStore.decide(Object.fromEntries(consentPurposes.map(({ id }) => [id, true])));
        }
        setShowFirstVisitPrompt(showPrompt);
      } catch {
        if (active) setShowFirstVisitPrompt(true);
      } finally {
        clearTimeout(timeout);
      }
    }

    void checkPromptRegion();
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [needsRegionCheck]);

  return <ConsentControls title="Help improve ScummWEB"
    message="We use analytics to see which games people play most. Error reports help us find and fix problems on the site and in games."
    policyHref="/privacy"
    purposes={consentPurposes} store={consentStore} firstVisitPrompt={pathname === "/" && showFirstVisitPrompt === true}>
    {children}
  </ConsentControls>;
}
