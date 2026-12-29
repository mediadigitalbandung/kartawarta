import Link from "next/link";
import { ArrowRight, ExternalLink, MapPin, MessageCircle, Store } from "lucide-react";
import {
  buildWhatsappUrl,
  formatRupiah,
  getActiveProducts,
} from "@/lib/products";
import ProductTrackLink from "./ProductTrackLink";

/**
 * Classic editorial homepage strip showcasing SUPER_ADMIN-curated UMKM &
 * business products. Automatically returns null when 0 products are active so
 * the homepage never renders an empty placeholder box.
 */
export default async function ProductShowcase() {
  const products = await getActiveProducts({ featuredOnly: true, limit: 4 });
  if (products.length === 0) return null;

  return (
    <section
      className="border-t-2 border-primary bg-surface-container-low py-8 sm:py-10 lg:py-12"
      aria-label="Produk dan Usaha Pilihan"
    >
      <div className="container-main">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-border-strong pb-4">
          <div className="min-w-0">
            <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-secondary">
              Dukungan Usaha &amp; UMKM
            </span>
            <h2 className="mt-1 font-serif text-headline-sm sm:text-headline-md leading-tight text-on-surface">
              Produk &amp; Usaha Pilihan
            </h2>
          </div>
          <Link
            href="/produk"
            className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-primary hover:text-secondary transition-colors"
          >
            Lihat Semua Produk
            <ArrowRight size={14} />
          </Link>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {products.map((p) => {
            const waUrl = buildWhatsappUrl(p);
            return (
              <article
                key={p.id}
                className="group flex flex-col border border-border bg-surface transition-colors hover:border-primary/50"
              >
                <Link
                  href={`/produk/${p.slug}`}
                  className="relative block aspect-[4/3] overflow-hidden bg-surface-secondary"
                >
                  {p.imageUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={p.imageUrl}
                      alt={p.name}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-on-surface-variant/30">
                      <Store size={36} />
                    </div>
                  )}
                  <span className="absolute left-0 top-0 bg-primary px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-white">
                    {p.category}
                  </span>
                </Link>

                <div className="flex flex-1 flex-col p-4">
                  <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-secondary">
                    <span className="truncate">{p.businessName}</span>
                    <span className="text-on-surface-variant/40">·</span>
                    <MapPin size={10} className="shrink-0" />
                    <span className="truncate text-on-surface-variant">{p.location}</span>
                  </p>
                  <Link href={`/produk/${p.slug}`}>
                    <h3 className="mt-1.5 font-serif text-title-md font-bold leading-snug text-on-surface line-clamp-2 group-hover:text-primary transition-colors">
                      {p.name}
                    </h3>
                  </Link>
                  <p className="mt-2 text-sm font-bold text-primary tabular-nums">
                    {formatRupiah(p.price, p.priceLabel)}
                  </p>

                  <div className="mt-auto flex items-center gap-2 pt-4">
                    {waUrl ? (
                      <ProductTrackLink
                        productId={p.id}
                        href={waUrl}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 bg-primary px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-white hover:bg-secondary transition-colors"
                      >
                        <MessageCircle size={13} />
                        Pesan WA
                      </ProductTrackLink>
                    ) : p.buyUrl ? (
                      <ProductTrackLink
                        productId={p.id}
                        href={p.buyUrl}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 bg-primary px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-white hover:bg-secondary transition-colors"
                      >
                        <ExternalLink size={13} />
                        Kunjungi
                      </ProductTrackLink>
                    ) : (
                      <Link
                        href={`/produk/${p.slug}`}
                        className="inline-flex flex-1 items-center justify-center border border-primary px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-primary hover:bg-primary hover:text-white transition-colors"
                      >
                        Detail
                      </Link>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
