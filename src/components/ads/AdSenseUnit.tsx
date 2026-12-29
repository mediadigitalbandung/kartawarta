"use client";

import { useEffect, useRef, useState } from "react";

interface AdSenseUnitProps {
  client?: string;
  slot?: string;
  format?: string;
  layout?: string;
  responsive?: boolean;
  className?: string;
  style?: React.CSSProperties;
  minHeight?: string;
}

/**
 * Dedicated Google AdSense Responsive Unit component for Next.js App Router.
 *
 * Collapses its outer wrapper completely when AdSense marks the unit as
 * `data-ad-status="unfilled"` so unfilled slots never leave dead white gaps.
 */
export default function AdSenseUnit({
  client,
  slot,
  format = "auto",
  layout,
  responsive = true,
  className = "",
  style,
  minHeight = "90px",
}: AdSenseUnitProps) {
  const initialized = useRef(false);
  const insRef = useRef<HTMLModElement | null>(null);
  const [unfilled, setUnfilled] = useState(false);
  const adsenseClientId =
    client ||
    process.env.NEXT_PUBLIC_ADSENSE_CLIENT_ID ||
    "ca-pub-5936356841993880";

  useEffect(() => {
    const el = insRef.current;
    if (!el) return;

    const checkStatus = () => {
      if (el.getAttribute("data-ad-status") === "unfilled") {
        setUnfilled(true);
      }
    };

    checkStatus();
    const observer = new MutationObserver(checkStatus);
    observer.observe(el, { attributes: true, attributeFilter: ["data-ad-status"] });

    if (!initialized.current) {
      initialized.current = true;
      try {
        if (typeof window !== "undefined") {
          const adsbygoogle = ((window as any).adsbygoogle =
            (window as any).adsbygoogle || []);
          adsbygoogle.push({});
        }
      } catch {
        // Ignore duplicate push or ad-blocker errors cleanly without console spam.
      }
    }

    // Fallback: if AdSense didn't fill after 6s (e.g. ad blocker or no inventory),
    // collapse empty reserved height so editorial content stays above the fold.
    const fallbackTimer = setTimeout(() => {
      if (el.getAttribute("data-ad-status") !== "filled") {
        setUnfilled(true);
      }
    }, 6000);

    return () => {
      observer.disconnect();
      clearTimeout(fallbackTimer);
    };
  }, []);

  if (unfilled) return null;

  return (
    <div
      data-ad-unit-wrapper=""
      className={`w-full overflow-visible my-2 text-center ${className}`}
      style={{ minHeight, ...style }}
    >
      <ins
        ref={insRef}
        className="adsbygoogle block w-full"
        style={{ display: "block", ...style }}
        data-ad-client={adsenseClientId}
        {...(slot ? { "data-ad-slot": slot } : {})}
        {...(layout ? { "data-ad-layout": layout } : {})}
        data-ad-format={format}
        data-full-width-responsive={responsive ? "true" : "false"}
      />
    </div>
  );
}
