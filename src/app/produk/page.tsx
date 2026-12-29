import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, ExternalLink, MapPin, MessageCircle, Store } from "lucide-react";
import {
  buildWhatsappUrl,
  formatRupiah,
  getActiveProducts,
  PRODUCT_CATEGORIES,
} from "@/lib/products";
import ProductTrackLink from "@/components/products/ProductTrackLink";

export const revalidate = 60;

export const metadata: Metadata = {
  title: "Produk & Usaha Pilihan (UMKM)",
  description:
    "Etalase produk usaha lokal dan UMKM pilihan yang didukung oleh redaksi Kartawarta di Bandung & Jawa Barat.",
  alternates: { canonical: "/produk" },
};

export default async function ProdukCatalogPage({
  searchParams: searchParamsPromise,
}: {
  searchParams: Promise<{ kategori?: string }>;
}) {
  const sp = await searchParamsPromise;
  const activeCategory = sp.kategori?.trim() || "";
  const all = await getActiveProducts();
  const filtered = activeCategory
    ? all.filter((p) => p.category.toLowerCase() === activeCategory.toLowerCase())
    : all;

  const presentCategories = Array.from(
    new Set([...PRODUCT_CATEGORIES, ...all.map((p) => p.category)]),
  ).filter((cat) => all.some((p) => p.category === cat));

  return (
    <div className="min-h-screen bg-surface">
      <div className="border-b-2 border-primary bg-surface-container-low py-8 sm:py-12">
        <div className="container-main">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-secondary">
            Dukungan Usaha &amp; Ekonomi Lokal
          </p>
          <h1 className="mt-1 font-serif text-3xl sm:text-4xl font-bold text-on-surface tracking-tight">
            Produk &amp; Usaha Pilihan
          </h1>
          <p className="mt-2 max-w-2xl text-body-md text-txt-muted leading-relaxed">
            Etalase produk dan layanan usaha lokal Bandung &amp; Jawa Barat yang dikurasi dan ditampilkan oleh Kartawarta.
          </p>

          {presentCategories.length > 0 && (
            <div className="mt-6 flex flex-wrap gap-2">
              <Link
                href="/produk"
                className={`border px-3 py-1.5 text-xs font-bold uppercase tracking-wider transition-colors ${
                  !activeCategory
                    ? "border-primary bg-primary text-white"
                    : "border-border bg-surface text-on-surface hover:border-primary"
                }`}
              >
                Semua ({all.length})
              </Link>
              {presentCategories.map((cat) => {
                const count = all.filter((p) => p.category === cat).length;
                const active = activeCategory.toLowerCase() === cat.toLowerCase();
                return (
                  <Link
                    key={cat}
                    href={`/produk?kategori=${encodeURIComponent(cat)}`}
                    className={`border px-3 py-1.5 text-xs font-bold uppercase tracking-wider transition-colors ${
                      active
                        ? "border-primary bg-primary text-white"
                        : "border-border bg-surface text-on-surface hover:border-primary"
                    }`}
                  >
                    {cat} ({count})
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="container-main py-10 sm:py-12">
        {filtered.length === 0 ? (
          <div className="border border-border bg-surface-container-low p-12 text-center">
            <Store size={36} className="mx-auto text-on-surface-variant/40" />
            <h2 className="mt-3 font-serif text-xl font-bold text-on-surface">
              Belum ada produk ditampilkan
            </h2>
            <p className="mt-1 text-sm text-txt-muted">
              Produk usaha pilihan akan segera hadir di halaman ini.
            </p>
            <Link
              href="/pasang-iklan"
              className="mt-5 inline-flex items-center gap-1.5 bg-primary px-5 py-2.5 text-xs font-bold uppercase tracking-wider text-white hover:bg-secondary transition-colors"
            >
              Daftarkan Usaha Anda
              <ArrowRight size={14} />
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filtered.map((p) => {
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
                      <h2 className="mt-1.5 font-serif text-title-md font-bold leading-snug text-on-surface line-clamp-2 group-hover:text-primary transition-colors">
                        {p.name}
                      </h2>
                    </Link>
                    {p.description && (
                      <p className="mt-1.5 text-xs text-txt-muted line-clamp-2">
                        {p.description}
                      </p>
                    )}
                    <p className="mt-2.5 text-sm font-bold text-primary tabular-nums">
                      {formatRupiah(p.price, p.priceLabel)}
                    </p>

                    <div className="mt-auto flex items-center gap-2 pt-4">
                      {waUrl && (
                        <ProductTrackLink
                          productId={p.id}
                          href={waUrl}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 bg-primary px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-white hover:bg-secondary transition-colors"
                        >
                          <MessageCircle size={13} />
                          WhatsApp
                        </ProductTrackLink>
                      )}
                      {p.buyUrl && (
                        <ProductTrackLink
                          productId={p.id}
                          href={p.buyUrl}
                          className={`inline-flex items-center justify-center gap-1.5 border border-primary px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-primary hover:bg-primary hover:text-white transition-colors ${
                            waUrl ? "" : "flex-1"
                          }`}
                        >
                          <ExternalLink size={12} />
                          Link
                        </ProductTrackLink>
                      )}
                      {!waUrl && !p.buyUrl && (
                        <Link
                          href={`/produk/${p.slug}`}
                          className="inline-flex flex-1 items-center justify-center border border-primary px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-primary hover:bg-primary hover:text-white transition-colors"
                        >
                          Detail Produk
                        </Link>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* Editorial business CTA */}
        <div className="mt-12 border-t-2 border-primary bg-surface-container-low p-6 sm:p-8 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-secondary">
              Kolaborasi Bisnis
            </p>
            <h2 className="mt-1 font-serif text-xl sm:text-2xl font-bold text-on-surface">
              Ingin produk usaha Anda tampil di Kartawarta?
            </h2>
            <p className="mt-1 text-sm text-txt-muted">
              Hubungi tim komersial kami untuk penayangan produk UMKM, advertorial, dan promosi media sosial.
            </p>
          </div>
          <Link
            href="/pasang-iklan"
            className="inline-flex items-center gap-2 bg-primary px-5 py-3 text-xs font-bold uppercase tracking-wider text-white hover:bg-secondary transition-colors shrink-0"
          >
            Pasang Produk / Iklan
            <ArrowRight size={14} />
          </Link>
        </div>
      </div>
    </div>
  );
}
