"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";

/** Throws one deliberate render error so the route's error boundary and retry can be exercised. */
export function FailureDrill({ recordTitle }: { recordTitle: string }) {
  const [failing, setFailing] = useState(false);
  if (failing) throw new Error("FIELD_LEDGER_RECOVERABLE_RENDER");

  return (
    <aside className="failure-proof" aria-labelledby="failure-proof-title">
      <p className="eyebrow">Recovery drill / opt-in</p>
      <h3 id="failure-proof-title">Test this route&apos;s safety net.</h3>
      <p>
        Trigger one deliberate render fault for “{recordTitle}”. The error view will keep the route
        recoverable through Next&apos;s native retry callback.
      </p>
      <Button
        type="button"
        variant="outline"
        className="failure-proof-trigger"
        onClick={() => setFailing(true)}
      >
        Trigger recoverable fault
      </Button>
    </aside>
  );
}
