"use client";

import type { ReactNode } from "react";

interface ProductTrackLinkProps {
  productId: string;
  href: string;
  className?: string;
  children: ReactNode;
  target?: string;
  rel?: string;
}

/**
 * Lightweight client link that records a click/lead on `/api/products/:id/click`
 * without blocking navigation (uses keepalive fetch).
 */
export default function ProductTrackLink({
  productId,
  href,
  className,
  children,
  target = "_blank",
  rel = "noopener noreferrer nofollow",
}: ProductTrackLinkProps) {
  const handleClick = () => {
    try {
      void fetch(`/api/products/${encodeURIComponent(productId)}/click`, {
        method: "POST",
        keepalive: true,
      });
    } catch {
      // never interrupt user navigation
    }
  };

  return (
    <a
      href={href}
      target={target}
      rel={rel}
      onClick={handleClick}
      className={className}
    >
      {children}
    </a>
  );
}
