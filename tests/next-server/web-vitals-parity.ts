import type { useReportWebVitals } from "next/web-vitals";

import type { WebVitalsMetric } from "./.tmp/web-vitals/nextjs/raw/webvitals/WebVitalsMetric";

// The declaration that strict applications copy must equal the Haxe type.
type Equal<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;
type Declared = Parameters<Parameters<typeof useReportWebVitals>[0]>[0];

export const metric: Equal<Declared, WebVitalsMetric> = true;
