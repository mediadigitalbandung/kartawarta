export const dynamic = "force-dynamic";

import Image from "next/image";
import Link from "next/link";
import { Metadata } from "next";
import { ShieldCheck, Building2, MapPin, BookOpen, Mail } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { breadcrumbJsonLd } from "@/lib/seo/json-ld";

const SITE_URL = process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";

export const metadata: Metadata = {
  title: "Susunan Redaksi",
  description:
    "Susunan redaksi, legalitas, dan verifikasi Dewan Pers Kartawarta — media berita digital Bandung.",
  alternates: { canonical: "/redaksi" },
  openGraph: {
    title: "Susunan Redaksi | Kartawarta",
    description:
      "Susunan redaksi, legalitas, dan verifikasi Dewan Pers Kartawarta — media berita digital Bandung.",
    type: "website",
    locale: "id_ID",
    siteName: "Kartawarta",
    url: "/redaksi",
    images: [{ url: "/kartawarta-icon.png", width: 512, height: 512, alt: "Kartawarta" }],
  },
};

export default async function RedaksiPage() {
  const [members, dewanPersSetting] = await Promise.all([
    prisma.redaksiMember.findMany({
      where: { isActive: true },
      orderBy: { order: "asc" },
    }),
    prisma.systemSetting
      .findUnique({ where: { key: "kta_dewan_pers_number" } })
      .catch(() => null),
  ]);

  // Publisher legalitas — Dewan Pers SK from settings (shared with the press
  // card), legal entity details from env (same source as the Organization
  // JSON-LD). Every field renders only when set — never fabricated.
  const dewanPersNumber = (dewanPersSetting?.value || "").trim();
  const legalName = process.env.NEXT_PUBLIC_PUBLISHER_LEGAL_NAME || "";
  const street = process.env.NEXT_PUBLIC_PUBLISHER_STREET || "";
  const postal = process.env.NEXT_PUBLIC_PUBLISHER_POSTAL || "";
  const founding = process.env.NEXT_PUBLIC_PUBLISHER_FOUNDING || "";
  const addressLine = [street, "Bandung, Jawa Barat", postal]
    .filter(Boolean)
    .join(", ");

  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "AboutPage",
      name: "Susunan Redaksi — Kartawarta",
      url: `${SITE_URL}/redaksi`,
      isPartOf: { "@type": "WebSite", name: "Kartawarta", url: SITE_URL },
    },
    breadcrumbJsonLd([
      { name: "Beranda", url: "/" },
      { name: "Susunan Redaksi", url: "/redaksi" },
    ]),
  ];

  return (
    <div className="bg-surface min-h-screen">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <div className="container-main py-8 sm:py-10 lg:py-12 2xl:py-16">
        <div className="mx-auto max-w-3xl">
          <div className="border-t-2 border-primary pt-3">
            <span className="kicker block">Tentang Redaksi</span>
            <h1 className="font-serif text-headline-sm font-bold text-on-surface tracking-tight sm:text-headline-md lg:text-headline-lg">
              Susunan Redaksi
            </h1>
          </div>

          <p className="mt-4 text-txt-secondary">
            Berikut susunan redaksi Kartawarta yang bertanggung jawab atas
            seluruh proses produksi dan distribusi konten.
          </p>

          {members.length === 0 ? (
            <div className="mt-8 border-t border-b border-border py-12 text-center">
              <p className="text-txt-muted">Susunan redaksi akan segera diperbarui.</p>
            </div>
          ) : (
            <div className="mt-8 grid grid-cols-1 gap-px bg-border border border-border sm:grid-cols-2 lg:grid-cols-3">
              {members.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start gap-4 rounded-none bg-surface-container-lowest p-5"
                >
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-none bg-primary font-serif text-lg font-bold text-white overflow-hidden">
                    {item.photo ? (
                      <Image src={item.photo} alt={item.name} width={48} height={48} className="h-12 w-12 object-cover" />
                    ) : (
                      item.name.charAt(0).toUpperCase()
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-secondary leading-snug">
                      {item.position}
                    </p>
                    <p className="mt-0.5 font-serif text-base font-bold text-on-surface leading-tight">{item.name}</p>
                    {item.desc && <p className="mt-1 text-xs text-txt-muted">{item.desc}</p>}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Verifikasi & Legalitas — masthead transparency block that news
              platforms (Google News, BaBe, Kurio) inspect before approval. */}
          <div className="mt-10">
            <div className="border-t-2 border-primary pt-3">
              <span className="kicker block">Transparansi</span>
              <h2 className="font-serif text-headline-sm font-bold text-on-surface sm:text-headline-md">
                Verifikasi &amp; Legalitas
              </h2>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-px bg-border border border-border sm:grid-cols-2">
              <div className="rounded-none bg-surface-container-lowest p-5">
                <div className="flex items-center gap-2 text-primary">
                  <ShieldCheck size={18} />
                  <h3 className="font-serif font-bold text-on-surface">Terverifikasi Dewan Pers</h3>
                </div>
                <p className="mt-2 text-sm text-txt-secondary">
                  Kartawarta tunduk pada Kode Etik Jurnalistik dan Pedoman Pemberitaan
                  Media Siber yang ditetapkan Dewan Pers.
                </p>
                {dewanPersNumber && (
                  <p className="mt-3 text-sm text-txt-primary">
                    <span className="text-txt-muted">No. SK Dewan Pers:</span>{" "}
                    <span className="font-semibold">{dewanPersNumber}</span>
                  </p>
                )}
              </div>

              <div className="rounded-none bg-surface-container-lowest p-5">
                <div className="flex items-center gap-2 text-primary">
                  <Building2 size={18} />
                  <h3 className="font-serif font-bold text-on-surface">Penerbit</h3>
                </div>
                <p className="mt-2 text-sm text-txt-primary">
                  {legalName || "Kartawarta"}
                  {founding && (
                    <span className="text-txt-muted"> · berdiri {founding}</span>
                  )}
                </p>
                <p className="mt-2 flex items-start gap-1.5 text-sm text-txt-secondary">
                  <MapPin size={14} className="mt-0.5 shrink-0" />
                  {addressLine}
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <Link href="/pedoman-media" className="inline-flex items-center gap-1.5 rounded-none border border-border-strong bg-surface-container-lowest px-3.5 py-2 text-xs font-bold uppercase tracking-[0.06em] text-on-surface hover:border-primary hover:text-primary transition-colors">
                <BookOpen size={14} /> Pedoman Media Siber
              </Link>
              <Link href="/kode-etik" className="inline-flex items-center gap-1.5 rounded-none border border-border-strong bg-surface-container-lowest px-3.5 py-2 text-xs font-bold uppercase tracking-[0.06em] text-on-surface hover:border-primary hover:text-primary transition-colors">
                <BookOpen size={14} /> Kode Etik Jurnalistik
              </Link>
              <Link href="/privasi" className="inline-flex items-center gap-1.5 rounded-none border border-border-strong bg-surface-container-lowest px-3.5 py-2 text-xs font-bold uppercase tracking-[0.06em] text-on-surface hover:border-primary hover:text-primary transition-colors">
                <BookOpen size={14} /> Kebijakan Privasi
              </Link>
            </div>
          </div>

          <div className="mt-8 border-t border-b border-border bg-surface-container-low/60 p-5">
            <p className="flex items-start gap-2 text-sm text-txt-muted">
              <Mail size={16} className="mt-0.5 shrink-0 text-primary" />
              <span>
                Untuk pengaduan pemberitaan, hak jawab, atau koreksi, hubungi{" "}
                <a href="mailto:redaksi@kartawarta.com" className="text-primary hover:underline">
                  redaksi@kartawarta.com
                </a>
                . Setiap masukan ditindaklanjuti sesuai mekanisme Dewan Pers.
              </span>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
