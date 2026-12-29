import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink, MapPin, MessageCircle, Store } from "lucide-react";
import {
  buildWhatsappUrl,
  formatRupiah,
  getActiveProducts,
  getProductByIdOrSlug,
} from "@/lib/products";
import ProductTrackLink from "@/components/products/ProductTrackLink";

export const revalidate = 60;

export async function generateMetadata({
  params: paramsPromise,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await paramsPromise;
  const product = await getProductByIdOrSlug(slug);
  if (!product || !product.isActive) return { title: "Produk Tidak Ditemukan" };

  return {
    title: `${product.name} — ${product.businessName}`,
    description:
      product.description ||
      `${product.name} oleh ${product.businessName} (${product.location}) di etalase Produk & UMKM Kartawarta.`,
    alternates: { canonical: `/produk/${product.slug}` },
    openGraph: {
      title: `${product.name} — ${product.businessName}`,
      description: product.description || undefined,
      images: product.imageUrl ? [{ url: product.imageUrl }] : undefined,
    },
  };
}

export default async function ProdukDetailPage({
  params: paramsPromise,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await paramsPromise;
  const product = await getProductByIdOrSlug(slug);
  if (!product || !product.isActive) notFound();

  const waUrl = buildWhatsappUrl(product);
  const others = (await getActiveProducts({ limit: 5 }))
    .filter((p) => p.id !== product.id)
    .slice(0, 4);

  return (
    <div className="min-h-screen bg-surface py-8 sm:py-12">
      <div className="container-main">
        <Link
          href="/produk"
          className="mb-6 inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-txt-muted hover:text-primary transition-colors"
        >
          <ArrowLeft size={14} />
          Semua Produk &amp; Usaha
        </Link>

        <div className="grid gap-8 lg:grid-cols-12 border border-border bg-surface p-5 sm:p-8">
          <div className="lg:col-span-6">
            <div className="relative aspect-[4/3] overflow-hidden bg-surface-secondary border border-border">
              {product.imageUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={product.imageUrl}
                  alt={product.name}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-on-surface-variant/30">
                  <Store size={52} />
                </div>
              )}
              <span className="absolute left-0 top-0 bg-primary px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-white">
                {product.category}
              </span>
            </div>
          </div>

          <div className="lg:col-span-6 flex flex-col">
            <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-[0.12em] text-secondary">
              <span>{product.businessName}</span>
              <span className="text-on-surface-variant/40">·</span>
              <MapPin size={12} />
              <span className="text-on-surface-variant">{product.location}</span>
            </p>
            <h1 className="mt-2 font-serif text-2xl sm:text-3xl font-bold leading-tight text-on-surface">
              {product.name}
            </h1>
            <p className="mt-4 border-y border-border py-3 text-2xl font-bold text-primary tabular-nums">
              {formatRupiah(product.price, product.priceLabel)}
            </p>

            {product.description ? (
              <p className="mt-4 whitespace-pre-line text-body-md leading-relaxed text-on-surface-variant">
                {product.description}
              </p>
            ) : (
              <p className="mt-4 text-sm text-txt-muted italic">
                Hubungi penjual langsung untuk informasi detail, stok, dan pemesanan.
              </p>
            )}

            <div className="mt-8 flex flex-wrap gap-3">
              {waUrl && (
                <ProductTrackLink
                  productId={product.id}
                  href={waUrl}
                  className="inline-flex flex-1 sm:flex-none items-center justify-center gap-2 bg-primary px-6 py-3 text-xs font-bold uppercase tracking-wider text-white hover:bg-secondary transition-colors"
                >
                  <MessageCircle size={16} />
                  Pesan via WhatsApp
                </ProductTrackLink>
              )}
              {product.buyUrl && (
                <ProductTrackLink
                  productId={product.id}
                  href={product.buyUrl}
                  className="inline-flex flex-1 sm:flex-none items-center justify-center gap-2 border-2 border-primary px-6 py-3 text-xs font-bold uppercase tracking-wider text-primary hover:bg-primary hover:text-white transition-colors"
                >
                  <ExternalLink size={15} />
                  Kunjungi Toko / Link
                </ProductTrackLink>
              )}
            </div>

            <p className="mt-auto pt-6 text-[11px] text-txt-muted">
              Ditayangkan dalam program <strong>Dukungan Usaha &amp; UMKM Kartawarta</strong>. Transaksi dilakukan langsung antara pembeli dan pelaku usaha.
            </p>
          </div>
        </div>

        {others.length > 0 && (
          <div className="mt-12">
            <h2 className="mb-5 border-b border-border-strong pb-2 font-serif text-xl font-bold text-on-surface">
              Produk Lainnya
            </h2>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {others.map((p) => (
                <Link
                  key={p.id}
                  href={`/produk/${p.slug}`}
                  className="group border border-border bg-surface p-3 hover:border-primary/50 transition-colors"
                >
                  <div className="aspect-[4/3] overflow-hidden bg-surface-secondary mb-3">
                    {p.imageUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img src={p.imageUrl} alt={p.name} className="h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-on-surface-variant/30">
                        <Store size={28} />
                      </div>
                    )}
                  </div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-secondary truncate">
                    {p.businessName}
                  </p>
                  <h3 className="mt-0.5 font-serif text-sm font-bold text-on-surface line-clamp-2 group-hover:text-primary">
                    {p.name}
                  </h3>
                  <p className="mt-1 text-xs font-bold text-primary tabular-nums">
                    {formatRupiah(p.price, p.priceLabel)}
                  </p>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
