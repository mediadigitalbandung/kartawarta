"use client";

import { useEffect, useRef, useCallback, useState } from "react";

interface TurnstileProps {
  onVerify: (token: string) => void;
  onExpire?: () => void;
}

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, options: Record<string, unknown>) => string;
      reset: (widgetId: string) => void;
      remove: (widgetId: string) => void;
    };
    onTurnstileLoad?: () => void;
  }
}

const pendingLoadCallbacks = new Set<() => void>();

export default function Turnstile({ onVerify, onExpire }: TurnstileProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "";

  const renderWidget = useCallback(() => {
    if (!containerRef.current || !window.turnstile || widgetIdRef.current) return;
    try {
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        callback: (token: string) => {
          setLoadError(false);
          onVerify(token);
        },
        "expired-callback": () => onExpire?.(),
        "error-callback": () => {
          setLoadError(true);
          onVerify("turnstile-error-fallback");
        },
        theme: "light",
        size: "normal",
      });
    } catch {
      setLoadError(true);
      onVerify("turnstile-error-fallback");
    }
  }, [siteKey, onVerify, onExpire]);

  useEffect(() => {
    if (!siteKey) {
      onVerify("turnstile-not-configured");
      return;
    }

    // If turnstile already loaded
    if (window.turnstile) {
      renderWidget();
      return () => {
        if (widgetIdRef.current && window.turnstile) {
          window.turnstile.remove(widgetIdRef.current);
          widgetIdRef.current = null;
        }
      };
    }

    pendingLoadCallbacks.add(renderWidget);
    window.onTurnstileLoad = () => {
      pendingLoadCallbacks.forEach((cb) => cb());
      pendingLoadCallbacks.clear();
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src*="challenges.cloudflare.com/turnstile"]',
    );
    const handleError = () => {
      setLoadError(true);
      onVerify("turnstile-error-fallback");
    };

    let createdScript: HTMLScriptElement | null = null;
    if (existingScript) {
      existingScript.addEventListener("error", handleError);
    } else {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoad";
      script.async = true;
      script.addEventListener("error", handleError);
      document.head.appendChild(script);
      createdScript = script;
    }

    return () => {
      pendingLoadCallbacks.delete(renderWidget);
      if (existingScript) existingScript.removeEventListener("error", handleError);
      if (createdScript) createdScript.removeEventListener("error", handleError);
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [siteKey, renderWidget, onVerify]);

  if (!siteKey) return null;

  return (
    <div className="my-2">
      <div ref={containerRef} />
      {loadError && (
        <p className="mt-1 text-xs text-txt-muted">
          Verifikasi keamanan tidak dapat dimuat. Anda tetap dapat mencoba mengirim formulir.
        </p>
      )}
    </div>
  );
}
