"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ConsentControls } from "../../lib/privacy-consent/controls";
import { shouldShowPrompt } from "./region-check.mjs";
import { consentPurposes, consentStore } from "./consent-config.mjs";

export default function SiteConsent({ children }) {
  const record = useSyncExternalStore(consentStore.subscribe, consentStore.getSnapshot, consentStore.getServerSnapshot);
  const pathname = usePathname();
  const [showFirstVisitPrompt, setShowFirstVisitPrompt] = useState(null);
  const needsRegionCheck = !record && showFirstVisitPrompt === null;

  useEffect(() => {
    if (!needsRegionCheck || consentStore.getSnapshot()) return;

    let active = true;
    void shouldShowPrompt().then((showPrompt) => {
      if (!active || consentStore.getSnapshot()) return;
      if (!showPrompt) {
        consentStore.decide(Object.fromEntries(consentPurposes.map(({ id }) => [id, true])));
      }
      setShowFirstVisitPrompt(showPrompt);
    });
    return () => { active = false; };
  }, [needsRegionCheck]);

  return <ConsentControls title="Help improve ScummWEB"
    message="We use analytics to see which games people play most. Error reports help us find and fix problems on the site and in games."
    policyHref="/privacy"
    purposes={consentPurposes} store={consentStore} firstVisitPrompt={pathname === "/" && showFirstVisitPrompt === true}>
    {children}
  </ConsentControls>;
}
