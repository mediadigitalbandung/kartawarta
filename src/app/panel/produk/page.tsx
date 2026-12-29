"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  Store,
  Plus,
  Search,
  Star,
  Pencil,
  Trash2,
  ExternalLink,
  Upload,
  Loader2,
  X,
  MessageCircle,
  Eye,
  EyeOff,
  MousePointerClick,
  Sparkles,
  FileText,
  BookOpen,
  Globe,
} from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import ProductImageFrame from "@/components/products/ProductImageFrame";

interface KnowledgeSource {
  id: string;
  kind: "PDF" | "DOCX" | "WEBSITE" | "TEXT";
  title: string;
  sourceUrl?: string | null;
  extractedText: string;
  charCount: number;
  addedAt: string;
}

interface ProductItem {
  id: string;
  slug: string;
  name: string;
  businessName: string;
  category: string;
  price: number | null;
  priceLabel: string | null;
  description: string;
  imageUrl: string | null;
  whatsapp: string | null;
  buyUrl: string | null;
  location: string;
  isFeatured: boolean;
  isActive: boolean;
  dailyArticleEnabled?: boolean;
  lastArticleDate?: string | null;
  lastArticleSlug?: string | null;
  articleCount?: number;
  knowledgeSources?: KnowledgeSource[];
  order: number;
  clicks: number;
  createdAt: string;
  updatedAt: string;
}

const CATEGORIES = [
  "Kuliner",
  "Fashion",
  "Jasa",
  "Teknologi",
  "Properti",
  "Kesehatan",
  "Kriya & Oleh-Oleh",
  "Lainnya",
];

function formatPrice(price: number | null, label: string | null): string {
  if (label && label.trim()) return label.trim();
  if (typeof price === "number" && price > 0) {
    return new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      maximumFractionDigits: 0,
    }).format(price);
  }
  return "Hubungi Penjual";
}

interface FormState {
  id?: string;
  name: string;
  businessName: string;
  category: string;
  price: string;
  priceLabel: string;
  description: string;
  imageUrl: string;
  whatsapp: string;
  buyUrl: string;
  location: string;
  isFeatured: boolean;
  isActive: boolean;
  dailyArticleEnabled: boolean;
}

const EMPTY_FORM: FormState = {
  name: "",
  businessName: "",
  category: "Kuliner",
  price: "",
  priceLabel: "",
  description: "",
  imageUrl: "",
  whatsapp: "",
  buyUrl: "",
  location: "Bandung",
  isFeatured: true,
  isActive: true,
  dailyArticleEnabled: true,
};

export default function PanelProdukPage() {
  const { data: session, status } = useSession();
  const { success: showSuccess, error: showError } = useToast();

  const [items, setItems] = useState<ProductItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "draft" | "featured">("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [kbProduct, setKbProduct] = useState<ProductItem | null>(null);
  const [kbTab, setKbTab] = useState<"file" | "website" | "text">("file");
  const [kbTitle, setKbTitle] = useState("");
  const [kbUrl, setKbUrl] = useState("");
  const [kbText, setKbText] = useState("");
  const [kbBusy, setKbBusy] = useState(false);

  const fetchItems = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/products?all=1");
      const json = await res.json();
      if (res.ok && json.success) {
        setItems(json.data || []);
      }
    } catch {
      showError("Gagal memuat daftar produk.");
    } finally {
      setLoading(false);
    }
  }, [showError]);

  useEffect(() => {
    if (status === "authenticated") fetchItems();
  }, [status, fetchItems]);

  if (status === "loading") {
    return (
      <div className="py-20 text-center">
        <Loader2 size={24} className="mx-auto animate-spin text-primary" />
      </div>
    );
  }

  if (session?.user?.role !== "SUPER_ADMIN") {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-sm text-red-700">
        Halaman ini khusus untuk <strong>Super Admin</strong> Kartawarta.
      </div>
    );
  }

  const totalClicks = items.reduce((sum, p) => sum + (p.clicks || 0), 0);
  const activeCount = items.filter((p) => p.isActive).length;
  const featuredCount = items.filter((p) => p.isActive && p.isFeatured).length;

  const filtered = items.filter((p) => {
    if (filter === "active" && !p.isActive) return false;
    if (filter === "draft" && p.isActive) return false;
    if (filter === "featured" && !p.isFeatured) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.businessName.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q)
    );
  });

  const openAdd = () => {
    setForm(EMPTY_FORM);
    setModalOpen(true);
  };

  const openEdit = (p: ProductItem) => {
    setForm({
      id: p.id,
      name: p.name,
      businessName: p.businessName,
      category: p.category,
      price: p.price ? String(p.price) : "",
      priceLabel: p.priceLabel || "",
      description: p.description || "",
      imageUrl: p.imageUrl || "",
      whatsapp: p.whatsapp || "",
      buyUrl: p.buyUrl || "",
      location: p.location || "Bandung",
      isFeatured: p.isFeatured,
      isActive: p.isActive,
      dailyArticleEnabled: Boolean(p.dailyArticleEnabled),
    });
    setModalOpen(true);
  };

  const handleUploadImage = async (file: File) => {
    try {
      setUploading(true);
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || "Upload gagal");
      const url = json.data?.url || json.data?.path;
      if (!url) throw new Error("URL gambar tidak ditemukan");
      setForm((prev) => ({ ...prev, imageUrl: url }));
      showSuccess("Foto produk berhasil diunggah.");
    } catch (e) {
      showError(e instanceof Error ? e.message : "Gagal upload foto.");
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async () => {
    if (!form.name.trim() || !form.businessName.trim()) {
      showError("Nama produk dan nama usaha wajib diisi.");
      return;
    }
    try {
      setSaving(true);
      const payload = {
        name: form.name.trim(),
        businessName: form.businessName.trim(),
        category: form.category,
        price: form.price.trim() ? Math.max(0, parseInt(form.price.replace(/\D/g, ""), 10) || 0) : null,
        priceLabel: form.priceLabel.trim() || null,
        description: form.description.trim(),
        imageUrl: form.imageUrl.trim() || null,
        whatsapp: form.whatsapp.trim() || null,
        buyUrl: form.buyUrl.trim() || null,
        location: form.location.trim() || "Bandung",
        isFeatured: form.isFeatured,
        isActive: form.isActive,
        dailyArticleEnabled: form.dailyArticleEnabled,
      };

      const isEdit = Boolean(form.id);
      const res = await fetch(isEdit ? `/api/products/${form.id}` : "/api/products", {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || "Gagal menyimpan produk");

      showSuccess(isEdit ? "Produk diperbarui." : "Produk berhasil dinaikkan ke Kartawarta.");
      setModalOpen(false);
      await fetchItems();
    } catch (e) {
      showError(e instanceof Error ? e.message : "Gagal menyimpan produk.");
    } finally {
      setSaving(false);
    }
  };

  const toggleField = async (
    p: ProductItem,
    field: "isActive" | "isFeatured" | "dailyArticleEnabled",
  ) => {
    try {
      const nextVal = !p[field];
      const res = await fetch(`/api/products/${p.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: nextVal }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || "Gagal mengubah status");
      setItems((prev) => prev.map((it) => (it.id === p.id ? json.data : it)));
      if (field === "dailyArticleEnabled") {
        showSuccess(
          nextVal
            ? `Auto-publish harian diaktifkan untuk "${p.name}" (tiap 08:00 WIB).`
            : `Auto-publish harian dimatikan untuk "${p.name}".`,
        );
      }
    } catch (e) {
      showError(e instanceof Error ? e.message : "Gagal update status.");
    }
  };

  const handleGenerateArticle = async (p: ProductItem) => {
    try {
      setGeneratingId(p.id);
      const res = await fetch(`/api/products/${p.id}/generate-article`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ forceSameDay: true }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Gagal membuat artikel SEO");
      }
      showSuccess(`Artikel terbit (${json.data.angle}): ${json.data.title}`);
      await fetchItems();
    } catch (e) {
      showError(e instanceof Error ? e.message : "Gagal membuat artikel SEO.");
    } finally {
      setGeneratingId(null);
    }
  };

  const syncKbSources = (productId: string, sources: KnowledgeSource[]) => {
    setItems((prev) =>
      prev.map((it) => (it.id === productId ? { ...it, knowledgeSources: sources } : it)),
    );
    setKbProduct((prev) =>
      prev && prev.id === productId ? { ...prev, knowledgeSources: sources } : prev,
    );
  };

  const handleKbUpload = async (file: File) => {
    if (!kbProduct) return;
    try {
      setKbBusy(true);
      const fd = new FormData();
      fd.append("file", file);
      if (kbTitle.trim()) fd.append("title", kbTitle.trim());
      const res = await fetch(`/api/products/${kbProduct.id}/knowledge`, {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || "Gagal membaca file");
      syncKbSources(kbProduct.id, json.data.sources);
      setKbTitle("");
      showSuccess(`Sumber "${json.data.source.title}" (${json.data.source.charCount} karakter) ditambahkan.`);
    } catch (e) {
      showError(e instanceof Error ? e.message : "Gagal memproses file.");
    } finally {
      setKbBusy(false);
    }
  };

  const handleKbWebsite = async () => {
    if (!kbProduct || !kbUrl.trim()) {
      showError("Masukkan URL website terlebih dahulu.");
      return;
    }
    try {
      setKbBusy(true);
      const res = await fetch(`/api/products/${kbProduct.id}/knowledge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "WEBSITE",
          url: kbUrl.trim(),
          title: kbTitle.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || "Gagal mengambil website");
      syncKbSources(kbProduct.id, json.data.sources);
      setKbUrl("");
      setKbTitle("");
      showSuccess(`Sumber web "${json.data.source.title}" (${json.data.source.charCount} karakter) ditambahkan.`);
    } catch (e) {
      showError(e instanceof Error ? e.message : "Gagal mengambil isi website.");
    } finally {
      setKbBusy(false);
    }
  };

  const handleKbText = async () => {
    if (!kbProduct || !kbTitle.trim() || kbText.trim().length < 20) {
      showError("Judul dan isi teks (min. 20 karakter) wajib diisi.");
      return;
    }
    try {
      setKbBusy(true);
      const res = await fetch(`/api/products/${kbProduct.id}/knowledge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "TEXT",
          title: kbTitle.trim(),
          text: kbText.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || "Gagal menyimpan catatan");
      syncKbSources(kbProduct.id, json.data.sources);
      setKbTitle("");
      setKbText("");
      showSuccess("Catatan Product Knowledge ditambahkan.");
    } catch (e) {
      showError(e instanceof Error ? e.message : "Gagal menyimpan catatan.");
    } finally {
      setKbBusy(false);
    }
  };

  const handleKbDelete = async (sourceId: string) => {
    if (!kbProduct) return;
    try {
      setKbBusy(true);
      const res = await fetch(
        `/api/products/${kbProduct.id}/knowledge?sourceId=${encodeURIComponent(sourceId)}`,
        { method: "DELETE" },
      );
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || "Gagal menghapus sumber");
      syncKbSources(kbProduct.id, json.data.sources);
      showSuccess("Sumber dihapus.");
    } catch (e) {
      showError(e instanceof Error ? e.message : "Gagal menghapus sumber.");
    } finally {
      setKbBusy(false);
    }
  };

  const handleDelete = async (p: ProductItem) => {
    if (!confirm(`Hapus produk "${p.name}" (${p.businessName}) dari Kartawarta?`)) return;
    try {
      const res = await fetch(`/api/products/${p.id}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || "Gagal menghapus");
      showSuccess("Produk dihapus.");
      setItems((prev) => prev.filter((it) => it.id !== p.id));
    } catch (e) {
      showError(e instanceof Error ? e.message : "Gagal menghapus produk.");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl sm:text-2xl font-bold text-txt-primary">
            <Store size={22} className="text-primary" />
            Produk &amp; Usaha (UMKM)
          </h1>
          <p className="mt-1 text-sm text-txt-secondary">
            Naikkan produk usaha pilihan ke beranda dan etalase publik Kartawarta.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/produk"
            target="_blank"
            className="btn-secondary inline-flex items-center gap-1.5 text-sm"
          >
            <ExternalLink size={14} />
            Lihat Etalase Publik
          </Link>
          <button
            type="button"
            onClick={openAdd}
            className="btn-primary inline-flex items-center gap-1.5 text-sm"
          >
            <Plus size={15} />
            Tambah Produk
          </button>
        </div>
      </div>

      {/* KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: "Total Produk", value: items.length, dot: "bg-stone-400" },
          { label: "Aktif Tayang", value: activeCount, dot: "bg-emerald-500" },
          { label: "Unggulan Beranda", value: featuredCount, dot: "bg-amber-500" },
          { label: "Total Klik / Leads", value: totalClicks, dot: "bg-primary" },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-lg border border-stone-200/80 bg-white px-4 py-3.5 shadow-[0_1px_2px_rgba(20,22,24,0.03)]"
          >
            <div className="flex items-center gap-1.5 text-xs text-txt-muted">
              <span className={`h-2 w-2 rounded-full ${kpi.dot}`} />
              {kpi.label}
            </div>
            <p className="mt-1 text-2xl font-bold tabular-nums text-txt-primary">{kpi.value}</p>
          </div>
        ))}
      </div>

      {/* Daily auto-publish info strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200/80 bg-blue-50/70 px-4 py-2.5 text-xs text-blue-950">
        <span>
          <strong>Auto-Publish Artikel SEO Harian Aktif:</strong> setiap hari pukul <strong>08:00 WIB</strong>, sistem otomatis menerbitkan 1 artikel sudut baru (rotasi 7 sudut unik + rujukan <em>Product Knowledge</em>) untuk tiap produk yang diaktifkan.
        </span>
        <span className="rounded bg-blue-100 px-2 py-0.5 font-semibold tabular-nums text-blue-800">
          {items.filter((p) => p.isActive && p.dailyArticleEnabled).length} produk aktif harian
        </span>
      </div>

      {/* Search & Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:max-w-xs">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-txt-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari produk atau usaha..."
            className="input w-full pl-9 text-sm"
          />
        </div>
        <div className="inline-flex rounded-md border border-stone-200 bg-[#f4f2ec] p-0.5 text-xs font-semibold">
          {(
            [
              { k: "all", label: "Semua" },
              { k: "active", label: "Aktif" },
              { k: "featured", label: "Unggulan" },
              { k: "draft", label: "Nonaktif" },
            ] as const
          ).map((t) => (
            <button
              key={t.k}
              type="button"
              onClick={() => setFilter(t.k)}
              className={`rounded px-3 py-1.5 transition ${
                filter === t.k ? "bg-white text-txt-primary shadow-sm" : "text-txt-secondary"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Product List */}
      {loading ? (
        <div className="rounded-lg border border-stone-200/80 bg-white py-16 text-center">
          <Loader2 size={24} className="mx-auto animate-spin text-primary" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-stone-300 bg-white py-14 text-center space-y-3">
          <Store size={32} className="mx-auto text-stone-300" />
          <p className="text-sm font-medium text-txt-primary">Belum ada produk usaha</p>
          <p className="text-xs text-txt-muted">
            Klik <strong>Tambah Produk</strong> untuk mulai menampilkan produk UMKM di beranda &amp; halaman <code>/produk</code>.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((p) => (
            <div
              key={p.id}
              className="flex flex-col overflow-hidden rounded-lg border border-stone-200/80 bg-white shadow-[0_1px_2px_rgba(20,22,24,0.03)]"
            >
              <div className="relative">
                <ProductImageFrame
                  src={p.imageUrl}
                  alt={p.name}
                  category={p.category}
                  badgeRight={!p.isActive ? "Nonaktif" : p.isFeatured ? "Beranda" : undefined}
                />
              </div>

              <div className="flex flex-1 flex-col p-4 space-y-2">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-primary">
                    {p.businessName} · {p.location}
                  </p>
                  <h3 className="mt-0.5 font-bold text-sm text-txt-primary line-clamp-2">{p.name}</h3>
                </div>
                <p className="text-sm font-bold text-emerald-700 tabular-nums">
                  {formatPrice(p.price, p.priceLabel)}
                </p>
                {p.description && (
                  <p className="text-xs text-txt-secondary line-clamp-2">{p.description}</p>
                )}

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px] text-txt-muted">
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <MousePointerClick size={12} /> {p.clicks || 0} klik
                  </span>
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <FileText size={12} /> {p.articleCount || 0} artikel
                  </span>
                  {p.dailyArticleEnabled && (
                    <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                      SEO Harian ON
                    </span>
                  )}
                  {p.whatsapp && (
                    <span className="inline-flex items-center gap-1 text-emerald-700">
                      <MessageCircle size={12} /> WA
                    </span>
                  )}
                </div>

                {p.lastArticleSlug && (
                  <Link
                    href={`/berita/${p.lastArticleSlug}`}
                    target="_blank"
                    className="text-[11px] text-primary hover:underline truncate"
                  >
                    Artikel terakhir ({p.lastArticleDate || "-"}) ↗
                  </Link>
                )}

                {/* 1-click daily auto-publish toggle right on card */}
                <button
                  type="button"
                  onClick={() => toggleField(p, "dailyArticleEnabled")}
                  className={`flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                    p.dailyArticleEnabled
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                      : "border-stone-200 bg-stone-50 text-txt-muted hover:bg-stone-100"
                  }`}
                >
                  <span>Auto-Publish Harian (08:00 WIB)</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                      p.dailyArticleEnabled
                        ? "bg-emerald-600 text-white"
                        : "bg-stone-300 text-stone-700"
                    }`}
                  >
                    {p.dailyArticleEnabled ? "ON" : "OFF"}
                  </span>
                </button>

                <div className="mt-1 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setKbProduct(p);
                      setKbTab("file");
                      setKbTitle("");
                      setKbUrl("");
                      setKbText("");
                    }}
                    className="inline-flex items-center justify-center gap-1.5 rounded-md border border-stone-200 bg-[#faf9f6] px-2.5 py-1.5 text-xs font-semibold text-txt-primary hover:bg-stone-100 transition"
                  >
                    <BookOpen size={12} className="text-primary" />
                    Knowledge ({p.knowledgeSources?.length || 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGenerateArticle(p)}
                    disabled={generatingId === p.id}
                    className="inline-flex items-center justify-center gap-1.5 rounded-md border border-primary/30 bg-primary/5 px-2.5 py-1.5 text-xs font-semibold text-primary hover:bg-primary/10 disabled:opacity-50 transition"
                  >
                    {generatingId === p.id ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Sparkles size={12} />
                    )}
                    {generatingId === p.id ? "Menulis..." : "Artikel SEO"}
                  </button>
                </div>

                <div className="mt-auto flex items-center justify-between border-t border-stone-100 pt-3">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => toggleField(p, "isFeatured")}
                      className={`rounded-md p-1.5 transition ${
                        p.isFeatured
                          ? "bg-amber-50 text-amber-600"
                          : "text-stone-400 hover:bg-stone-100"
                      }`}
                      title="Tampilkan di Beranda"
                    >
                      <Star size={14} fill={p.isFeatured ? "currentColor" : "none"} />
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleField(p, "isActive")}
                      className={`rounded-md p-1.5 transition ${
                        p.isActive
                          ? "bg-emerald-50 text-emerald-700"
                          : "text-stone-400 hover:bg-stone-100"
                      }`}
                      title={p.isActive ? "Nonaktifkan" : "Aktifkan"}
                    >
                      {p.isActive ? <Eye size={14} /> : <EyeOff size={14} />}
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <Link
                      href={`/produk/${p.slug}`}
                      target="_blank"
                      className="rounded-md p-1.5 text-stone-500 hover:bg-stone-100"
                      title="Lihat halaman publik"
                    >
                      <ExternalLink size={14} />
                    </Link>
                    <button
                      type="button"
                      onClick={() => openEdit(p)}
                      className="rounded-md p-1.5 text-stone-600 hover:bg-stone-100"
                      title="Edit"
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(p)}
                      className="rounded-md p-1.5 text-red-500 hover:bg-red-50"
                      title="Hapus"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Product Knowledge Modal */}
      {kbProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-stone-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between border-b border-stone-200/80 px-5 py-4">
              <div>
                <h2 className="flex items-center gap-2 text-base font-bold text-txt-primary">
                  <BookOpen size={17} className="text-primary" />
                  Product Knowledge — {kbProduct.name}
                </h2>
                <p className="mt-0.5 text-xs text-txt-muted">
                  Tambahkan brosur PDF, DOCX, link website, atau catatan FAQ. Semua sumber otomatis menjadi rujukan faktual AI saat menulis artikel SEO harian.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setKbProduct(null)}
                className="rounded-md p-1 text-txt-muted hover:bg-stone-100"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Source type tabs */}
              <div className="inline-flex rounded-md border border-stone-200 bg-[#f4f2ec] p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setKbTab("file")}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 transition ${
                    kbTab === "file" ? "bg-white text-txt-primary shadow-sm" : "text-txt-secondary"
                  }`}
                >
                  <Upload size={12} /> PDF / DOCX / TXT
                </button>
                <button
                  type="button"
                  onClick={() => setKbTab("website")}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 transition ${
                    kbTab === "website" ? "bg-white text-txt-primary shadow-sm" : "text-txt-secondary"
                  }`}
                >
                  <Globe size={12} /> Website / Link
                </button>
                <button
                  type="button"
                  onClick={() => setKbTab("text")}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 transition ${
                    kbTab === "text" ? "bg-white text-txt-primary shadow-sm" : "text-txt-secondary"
                  }`}
                >
                  <FileText size={12} /> Teks / FAQ
                </button>
              </div>

              {/* Input forms */}
              <div className="rounded-lg border border-stone-200/80 bg-[#faf9f6] p-4 space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-txt-secondary">
                    Judul Sumber {kbTab === "text" ? "*" : "(opsional)"}
                  </label>
                  <input
                    type="text"
                    value={kbTitle}
                    onChange={(e) => setKbTitle(e.target.value)}
                    placeholder={
                      kbTab === "file"
                        ? "mis. Katalog Produk 2026"
                        : kbTab === "website"
                          ? "mis. Website Resmi / Tokopedia"
                          : "mis. Spesifikasi, Promo & FAQ"
                    }
                    className="input w-full text-sm bg-white"
                  />
                </div>

                {kbTab === "file" && (
                  <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed border-stone-300 bg-white px-4 py-6 text-center hover:border-primary/50 transition">
                    {kbBusy ? (
                      <Loader2 size={22} className="animate-spin text-primary" />
                    ) : (
                      <Upload size={22} className="text-primary" />
                    )}
                    <span className="text-xs font-semibold text-txt-primary">
                      {kbBusy ? "Mengekstrak teks dokumen..." : "Klik untuk pilih PDF, DOCX, TXT, MD, atau CSV (maks 15 MB)"}
                    </span>
                    <input
                      type="file"
                      accept=".pdf,.docx,.txt,.md,.csv"
                      disabled={kbBusy}
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleKbUpload(f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}

                {kbTab === "website" && (
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="url"
                      value={kbUrl}
                      onChange={(e) => setKbUrl(e.target.value)}
                      placeholder="https://website-usaha.com/produk"
                      className="input flex-1 text-sm bg-white"
                    />
                    <button
                      type="button"
                      onClick={handleKbWebsite}
                      disabled={kbBusy}
                      className="btn-primary inline-flex items-center justify-center gap-1.5 text-sm shrink-0 disabled:opacity-50"
                    >
                      {kbBusy ? <Loader2 size={14} className="animate-spin" /> : <Globe size={14} />}
                      Ambil Isi Web
                    </button>
                  </div>
                )}

                {kbTab === "text" && (
                  <div className="space-y-2.5">
                    <textarea
                      rows={5}
                      value={kbText}
                      onChange={(e) => setKbText(e.target.value)}
                      placeholder="Tempel info bahan baku, keunggulan, paket harga, garansi, jam operasional, atau daftar FAQ..."
                      className="input w-full text-sm bg-white resize-none"
                    />
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={handleKbText}
                        disabled={kbBusy}
                        className="btn-primary inline-flex items-center gap-1.5 text-sm disabled:opacity-50"
                      >
                        {kbBusy && <Loader2 size={14} className="animate-spin" />}
                        Simpan Catatan
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Saved sources list */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-txt-secondary">
                  Sumber Tersimpan ({kbProduct.knowledgeSources?.length || 0})
                </h3>
                {(kbProduct.knowledgeSources?.length || 0) === 0 ? (
                  <p className="rounded-md border border-dashed border-stone-200 py-6 text-center text-xs text-txt-muted">
                    Belum ada sumber knowledge. Tambahkan PDF, website, atau catatan agar artikel SEO harian jauh lebih akurat &amp; lengkap.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {(kbProduct.knowledgeSources || []).map((src) => (
                      <li
                        key={src.id}
                        className="rounded-lg border border-stone-200/80 bg-white p-3 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  src.kind === "PDF"
                                    ? "bg-red-50 text-red-700"
                                    : src.kind === "DOCX"
                                      ? "bg-blue-50 text-blue-700"
                                      : src.kind === "WEBSITE"
                                        ? "bg-emerald-50 text-emerald-700"
                                        : "bg-stone-100 text-stone-700"
                                }`}
                              >
                                {src.kind === "WEBSITE" ? "WEB" : src.kind}
                              </span>
                              <span className="truncate text-xs font-bold text-txt-primary">
                                {src.title}
                              </span>
                              <span className="text-[10px] text-txt-muted tabular-nums">
                                {src.charCount.toLocaleString("id-ID")} karakter
                              </span>
                            </div>
                            {src.sourceUrl && (
                              <a
                                href={src.sourceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-0.5 block truncate text-[10px] text-primary hover:underline"
                              >
                                {src.sourceUrl}
                              </a>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => handleKbDelete(src.id)}
                            disabled={kbBusy}
                            className="shrink-0 rounded p-1 text-red-500 hover:bg-red-50 disabled:opacity-50"
                            title="Hapus sumber"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                        <p className="line-clamp-2 text-[11px] leading-relaxed text-txt-secondary">
                          {src.extractedText}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="flex justify-end border-t border-stone-200/80 px-5 py-3">
              <button
                type="button"
                onClick={() => setKbProduct(null)}
                className="btn-secondary text-sm"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-stone-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-stone-200/80 px-5 py-4">
              <h2 className="text-base font-bold text-txt-primary">
                {form.id ? "Edit Produk Usaha" : "Naikkan Produk Usaha Baru"}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-md p-1 text-txt-muted hover:bg-stone-100"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {/* Image upload */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-txt-secondary">Foto Produk</label>
                <div className="flex items-center gap-3">
                  <div className="w-32 shrink-0">
                    <ProductImageFrame
                      src={form.imageUrl}
                      alt={form.name || "Preview"}
                      category={form.category}
                      size="sm"
                      showStamp={false}
                    />
                  </div>
                  <div className="flex-1 space-y-2">
                    <label className="btn-secondary inline-flex cursor-pointer items-center gap-1.5 text-xs">
                      {uploading ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                      {uploading ? "Mengunggah..." : "Upload Foto"}
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleUploadImage(f);
                          e.target.value = "";
                        }}
                      />
                    </label>
                    <input
                      type="text"
                      value={form.imageUrl}
                      onChange={(e) => setForm({ ...form, imageUrl: e.target.value })}
                      placeholder="Atau tempel URL foto (/uploads/... atau https://...)"
                      className="input w-full text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-txt-secondary">Nama Produk *</label>
                  <input
                    type="text"
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="mis. Kopi Arabika Priangan 250g"
                    className="input w-full text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-txt-secondary">Nama Usaha / UMKM *</label>
                  <input
                    type="text"
                    value={form.businessName}
                    onChange={(e) => setForm({ ...form, businessName: e.target.value })}
                    placeholder="mis. Roastery Sunda"
                    className="input w-full text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-txt-secondary">Kategori</label>
                  <select
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    className="input w-full text-sm"
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-txt-secondary">Harga (Rp)</label>
                  <input
                    type="number"
                    min={0}
                    value={form.price}
                    onChange={(e) => setForm({ ...form, price: e.target.value })}
                    placeholder="85000"
                    className="input w-full text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-txt-secondary">Label Harga (opsional)</label>
                  <input
                    type="text"
                    value={form.priceLabel}
                    onChange={(e) => setForm({ ...form, priceLabel: e.target.value })}
                    placeholder="mis. Mulai Rp 85.000 / Promo"
                    className="input w-full text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-txt-secondary">WhatsApp Bisnis</label>
                  <input
                    type="text"
                    value={form.whatsapp}
                    onChange={(e) => setForm({ ...form, whatsapp: e.target.value })}
                    placeholder="081234567890"
                    className="input w-full text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-txt-secondary">Kota / Lokasi</label>
                  <input
                    type="text"
                    value={form.location}
                    onChange={(e) => setForm({ ...form, location: e.target.value })}
                    placeholder="Bandung"
                    className="input w-full text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-txt-secondary">
                    Link Marketplace / Website / Instagram (opsional)
                  </label>
                  <input
                    type="url"
                    value={form.buyUrl}
                    onChange={(e) => setForm({ ...form, buyUrl: e.target.value })}
                    placeholder="https://shopee.co.id/... atau https://instagram.com/..."
                    className="input w-full text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-txt-secondary">Deskripsi Produk</label>
                  <textarea
                    rows={3}
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    placeholder="Keunggulan produk, promo, atau info pemesanan..."
                    className="input w-full text-sm resize-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-5 rounded-lg border border-stone-200/80 bg-[#faf9f6] p-3 text-xs">
                <label className="flex items-center gap-2 font-medium text-txt-primary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.isActive}
                    onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                    className="h-4 w-4 rounded border-border"
                  />
                  Tayangkan sekarang
                </label>
                <label className="flex items-center gap-2 font-medium text-txt-primary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.isFeatured}
                    onChange={(e) => setForm({ ...form, isFeatured: e.target.checked })}
                    className="h-4 w-4 rounded border-border"
                  />
                  Tampilkan di Beranda Utama
                </label>
                <label className="flex items-start gap-2 font-medium text-txt-primary cursor-pointer w-full pt-1 border-t border-stone-200/70">
                  <input
                    type="checkbox"
                    checked={form.dailyArticleEnabled}
                    onChange={(e) => setForm({ ...form, dailyArticleEnabled: e.target.checked })}
                    className="mt-0.5 h-4 w-4 rounded border-border"
                  />
                  <span>
                    Auto Artikel SEO Harian (rotasi 7 sudut unik agar aman dari duplikat Google)
                    <span className="block text-[10px] font-normal text-txt-muted">
                      Terbit otomatis tiap 08:00 WIB dengan tautan internal ke halaman produk &amp; ping Google Indexing.
                    </span>
                  </span>
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-stone-200/80 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="btn-ghost text-sm"
                disabled={saving}
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleSubmit}
                disabled={saving}
                className="btn-primary inline-flex items-center gap-1.5 text-sm disabled:opacity-50"
              >
                {saving && <Loader2 size={14} className="animate-spin" />}
                {form.id ? "Simpan Perubahan" : "Naikkan Produk"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
