import { Store } from "lucide-react";

interface ProductImageFrameProps {
  src: string | null | undefined;
  alt: string;
  category?: string;
  badgeRight?: string;
  size?: "sm" | "md" | "lg";
  aspect?: "4/3" | "square" | "16/9";
  showStamp?: boolean;
  className?: string;
}

/**
 * Editorial product photo frame that keeps ANY uploaded aspect ratio
 * (portrait, landscape, square, small, or transparent PNG) crisp and fully
 * visible without harsh cropping or plain bare edges:
 *   - Soft blurred ambient backdrop matched to the product image
 *   - Clean inner `object-contain` mat so 100% of the product stays in view
 *   - Classic Kartawarta crimson category ribbon & hairline border frame
 *   - Subtle editorial corner stamp (`Kartawarta · UMKM`)
 */
export default function ProductImageFrame({
  src,
  alt,
  category,
  badgeRight,
  size = "md",
  aspect = "4/3",
  showStamp = true,
  className = "",
}: ProductImageFrameProps) {
  const aspectClass =
    aspect === "square"
      ? "aspect-square"
      : aspect === "16/9"
        ? "aspect-[16/9]"
        : "aspect-[4/3]";
  const padClass =
    size === "lg" ? "p-4 sm:p-6" : size === "sm" ? "p-2" : "p-3";
  const iconSize = size === "lg" ? 52 : size === "sm" ? 24 : 36;

  return (
    <div
      className={`relative ${aspectClass} w-full overflow-hidden border border-stone-200/90 bg-[#f4f2ec] ${className}`}
    >
      {src ? (
        <>
          {/* Soft ambient blurred backdrop eliminates awkward blank/black bars */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-30 blur-xl saturate-110"
          />
          {/* Subtle warm vignette wash so the center product pops cleanly */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/35 via-[#faf9f6]/20 to-[#002045]/10"
          />
          {/* Crisp inner editorial mat */}
          <div className={`relative flex h-full w-full items-center justify-center ${padClass}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt={alt}
              className="max-h-full max-w-full rounded-[2px] border border-white/80 bg-white object-contain shadow-[0_6px_18px_rgba(0,32,69,0.12)] transition-transform duration-300 group-hover:scale-[1.03]"
            />
          </div>
        </>
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[radial-gradient(#d6d3cb_1px,transparent_1px)] [background-size:16px_16px] text-stone-400">
          <Store size={iconSize} strokeWidth={1.5} />
          {size !== "sm" && (
            <span className="text-[10px] font-semibold uppercase tracking-widest text-stone-400">
              Foto Produk
            </span>
          )}
        </div>
      )}

      {/* Subtle inner double-rule frame accent */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-1.5 border border-[#002045]/10"
      />

      {/* Category kicker ribbon */}
      {category && (
        <span className="absolute left-0 top-0 bg-primary px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-white shadow-sm">
          {category}
        </span>
      )}

      {/* Optional right badge (e.g., Beranda / Nonaktif) */}
      {badgeRight && (
        <span className="absolute right-2 top-2 bg-[#b7102a] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white shadow-sm">
          {badgeRight}
        </span>
      )}

      {/* Subtle editorial brand stamp */}
      {showStamp && size !== "sm" && (
        <span className="pointer-events-none absolute bottom-2 right-2.5 flex items-center gap-1 bg-white/90 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.12em] text-[#002045] border border-stone-200/80 shadow-sm">
          <span className="h-1.5 w-1.5 bg-[#b7102a]" />
          Kartawarta
        </span>
      )}
    </div>
  );
}
