import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Visualisasi APBD & Anggaran Daerah",
  description:
    "Data dan visualisasi rincian APBD Kota Bandung dan Jawa Barat dari Kartawarta.",
  alternates: { canonical: "/anggaran" },
};

export default function AnggaranLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
