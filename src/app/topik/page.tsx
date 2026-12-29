export const revalidate = 600;

import Link from "next/link";
import { Metadata } from "next";
import {
  ChevronRight,
  Compass,
  Scale,
  Briefcase,
  Trophy,
  Film,
  Heart,
  Wheat,
  Cpu,
  Vote as VoteIcon,
  GraduationCap,
  Leaf,
  BookOpen,
  type LucideIcon,
} from "lucide-react";
import { prisma } from "@/lib/prisma";

export const metadata: Metadata = {
  title: "Topik",
  description:
    "Telusuri seluruh topik dan kategori berita di Kartawarta — hukum, bisnis, politik, lingkungan, dan banyak lagi.",
  openGraph: {
    title: "Topik - Kartawarta",
    description: "Telusuri seluruh topik berita di Kartawarta.",
    type: "website",
  },
  alternates: { canonical: "/topik" },
};

const categoryIconMap: Record<string, LucideIcon> = {
  "hukum": Scale,
  "hukum-pidana": Scale,
  "hukum-perdata": Scale,
  "hukum-tata-negara": Scale,
  "hukum-bisnis": Briefcase,
  "hukum-lingkungan": Leaf,
  "ham": Heart,
  "ketenagakerjaan": Briefcase,
  "bisnis-ekonomi": Briefcase,
  "olahraga": Trophy,
  "hiburan": Film,
  "kesehatan": Heart,
  "pertanian-peternakan": Wheat,
  "teknologi": Cpu,
  "politik": VoteIcon,
  "pendidikan": GraduationCap,
  "lingkungan": Leaf,
  "gaya-hidup": Compass,
  "opini": BookOpen,
  "berita-bandung": Compass,
  "infografis": BookOpen,
};

export default async function TopikIndexPage() {
  const categories = await prisma.category
    .findMany({
      include: { _count: { select: { articles: true } } },
      orderBy: { order: "asc" },
    })
    .catch(() => []);

  return (
    <div className="bg-surface min-h-screen">
      <div className="container-main py-8">
        {/* Breadcrumb */}
        <nav className="mb-6 flex items-center gap-2 text-xs uppercase tracking-[0.06em] text-txt-muted" aria-label="Breadcrumb">
          <Link href="/" className="hover:text-primary transition-colors">Beranda</Link>
          <span aria-hidden="true">/</span>
          <span className="font-semibold text-on-surface">Topik</span>
        </nav>

        <div className="mb-8 max-w-2xl border-t-2 border-primary pt-3">
          <span className="kicker block">Indeks Liputan</span>
          <h1 className="font-serif text-headline-sm font-bold text-on-surface tracking-tight sm:text-headline-md lg:text-headline-lg">
            Telusuri Topik
          </h1>
          <p className="mt-2 text-sm text-on-surface-variant">
            Pilih topik di bawah ini untuk membaca berita berdasarkan kategori. Kartawarta
            mengelompokkan liputan berdasarkan ranah hukum, isu sosial, dan tema editorial
            agar pembaca lebih mudah mengikuti perkembangan.
          </p>
        </div>

        {categories.length > 0 ? (
          <div className="grid grid-cols-2 gap-px bg-border sm:grid-cols-3 lg:grid-cols-4 border border-border">
            {categories.map((cat) => {
              const Icon = categoryIconMap[cat.slug] || Compass;
              return (
                <Link
                  key={cat.slug}
                  href={`/topik/${cat.slug}`}
                  className="group flex h-full flex-col gap-3 rounded-none bg-surface-container-lowest p-5 transition-colors hover:bg-surface-container-low"
                >
                  <Icon size={20} strokeWidth={1.75} className="text-secondary" />
                  <div>
                    <h2 className="font-serif text-title-md text-on-surface group-hover:text-primary transition-colors">
                      {cat.name}
                    </h2>
                    <p className="mt-1 text-label-sm uppercase tracking-wider text-on-surface-variant">
                      {cat._count.articles.toLocaleString("id-ID")} artikel
                    </p>
                  </div>
                  {cat.description && (
                    <p className="line-clamp-2 text-sm text-on-surface-variant">
                      {cat.description}
                    </p>
                  )}
                </Link>
              );
            })}
          </div>
        ) : (
          <div className="border-t border-b border-border py-16 text-center">
            <Compass size={32} className="mx-auto text-border-strong" />
            <p className="mt-4 font-serif text-lg font-semibold text-on-surface">Belum ada topik tersedia.</p>
          </div>
        )}
      </div>
    </div>
  );
}
