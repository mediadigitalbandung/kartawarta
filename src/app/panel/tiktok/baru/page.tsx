"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  Loader2,
  Sparkles,
  Search,
  Newspaper,
  Music2,
  Check,
  Plus,
} from "lucide-react";

interface AccountOption {
  id: string;
  username: string;
  displayName: string;
}

interface TemplateOption {
  id: string;
  key: string;
  name: string;
  description: string | null;
  aspectRatio: string;
}

interface ArticleOption {
  id: string;
  title: string;
  slug: string;
  excerpt: string | null;
  featuredImage: string | null;
  publishedAt: string | null;
  category: { name: string } | null;
}

interface BgmTrack {
  url: string;
  name: string;
}

function TiktokCreateContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialMode = searchParams.get("mode") === "manual" ? "manual" : "article";

  const [mode, setMode] = useState<"article" | "manual">(initialMode);
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [bgmTracks, setBgmTracks] = useState<BgmTrack[]>([]);

  // Shared
  const [accountId, setAccountId] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Article mode state
  const [articleQuery, setArticleQuery] = useState("");
  const [articles, setArticles] = useState<ArticleOption[]>([]);
  const [searchingArticles, setSearchingArticles] = useState(false);
  const [selectedArticleId, setSelectedArticleId] = useState<string>("");
  const [bgmUrl, setBgmUrl] = useState("");
  const [enableTts, setEnableTts] = useState(false);
  const [autoRender, setAutoRender] = useState(true);

  // Manual mode state
  const [title, setTitle] = useState("");
  const [templateKey, setTemplateKey] = useState("");
  const [aspectRatio, setAspectRatio] = useState<"PORTRAIT_9_16" | "SQUARE_1_1">("PORTRAIT_9_16");

  useEffect(() => {
    Promise.all([
      fetch("/api/tiktok/accounts").then((r) => r.json()).catch(() => ({})),
      fetch("/api/tiktok/templates").then((r) => r.json()).catch(() => ({})),
      fetch("/api/social/reels/audio-library").then((r) => r.json()).catch(() => ({})),
    ]).then(([accRes, tplRes, bgmRes]) => {
      const accList: AccountOption[] = accRes?.data || [];
      setAccounts(accList);
      if (accList.length > 0) setAccountId(accList[0].id);
      setTemplates(tplRes?.data || []);
      setBgmTracks(bgmRes?.data?.tracks || []);
    });
  }, []);

  useEffect(() => {
    if (mode !== "article") return;
    let active = true;
    const timer = setTimeout(async () => {
      setSearchingArticles(true);
      try {
        const res = await fetch(`/api/tiktok/articles?q=${encodeURIComponent(articleQuery.trim())}`);
        const json = await res.json();
        if (active && json.success) {
          setArticles(json.data || []);
        }
      } catch {
        // ignore transient search errors
      } finally {
        if (active) setSearchingArticles(false);
      }
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [articleQuery, mode]);

  const submitFromArticle = async () => {
    if (!selectedArticleId) {
      setError("Pilih salah satu artikel berita terlebih dahulu.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/tiktok/contents/from-article", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          articleId: selectedArticleId,
          accountId: accountId || null,
          bgmUrl: bgmUrl || null,
          enableTts,
          autoRender,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || "Gagal membuat video dari artikel");
        return;
      }
      router.push(`/panel/tiktok/${json.data.id}`);
    } catch {
      setError("Terjadi kesalahan jaringan saat membuat & merender video.");
    } finally {
      setLoading(false);
    }
  };

  const submitManual = async () => {
    if (!title.trim()) {
      setError("Judul wajib diisi");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/tiktok/contents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          accountId: accountId || null,
          templateKey: templateKey || null,
          aspectRatio,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || "Gagal membuat konten");
        return;
      }
      router.push(`/panel/tiktok/${json.data.id}`);
    } catch {
      setError("Terjadi kesalahan jaringan");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <Link
        href="/panel/tiktok"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-txt-secondary hover:text-primary"
      >
        <ArrowLeft size={14} />
        Kembali ke daftar konten
      </Link>

      <div className="rounded-lg border border-stone-200/80 bg-white p-6 shadow-[0_1px_2px_rgba(20,22,24,0.03)]">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-txt-primary">
              <Sparkles size={20} className="text-primary" />
              Buat Konten TikTok Baru
            </h1>
            <p className="mt-1 text-sm text-txt-secondary">
              Pilih artikel untuk dibuatkan naskah + video berita 9:16 otomatis siap preview, atau buat manual.
            </p>
          </div>
          <div className="inline-flex rounded-md border border-stone-200 bg-[#f4f2ec] p-0.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setMode("article");
                setError("");
              }}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 transition ${
                mode === "article" ? "bg-white text-txt-primary shadow-sm" : "text-txt-secondary"
              }`}
            >
              <Newspaper size={13} />
              Dari Artikel
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("manual");
                setError("");
              }}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 transition ${
                mode === "manual" ? "bg-white text-txt-primary shadow-sm" : "text-txt-secondary"
              }`}
            >
              <Plus size={13} />
              Manual
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {mode === "article" ? (
          <div className="space-y-5">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-txt-secondary">
                1. Cari &amp; Pilih Artikel Berita (PUBLISHED)
              </label>
              <div className="relative mb-2.5">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-txt-muted" />
                <input
                  type="text"
                  value={articleQuery}
                  onChange={(e) => setArticleQuery(e.target.value)}
                  placeholder="Cari judul artikel..."
                  className="input w-full pl-9 text-sm"
                />
              </div>
              <div className="max-h-72 overflow-y-auto rounded-lg border border-stone-200/80 divide-y divide-stone-100 bg-[#faf9f6]/50">
                {searchingArticles ? (
                  <div className="py-8 text-center">
                    <Loader2 size={18} className="mx-auto animate-spin text-primary" />
                  </div>
                ) : articles.length === 0 ? (
                  <p className="py-8 text-center text-xs text-txt-muted">
                    Tidak ada artikel ditemukan.
                  </p>
                ) : (
                  articles.map((a) => {
                    const selected = selectedArticleId === a.id;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => setSelectedArticleId(a.id)}
                        className={`w-full flex items-center gap-3 p-3 text-left transition ${
                          selected ? "bg-primary/5 ring-1 ring-inset ring-primary/30" : "hover:bg-white"
                        }`}
                      >
                        <div className="h-12 w-16 shrink-0 overflow-hidden rounded bg-stone-200">
                          {a.featuredImage ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img src={a.featuredImage} alt="" className="h-full w-full object-cover" />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-[10px] text-stone-400">
                              No Img
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="line-clamp-2 text-xs font-semibold text-txt-primary">
                            {a.title}
                          </p>
                          <p className="mt-0.5 text-[10px] text-txt-muted">
                            {a.category?.name || "Berita"} ·{" "}
                            {a.publishedAt
                              ? new Date(a.publishedAt).toLocaleDateString("id-ID", {
                                  day: "numeric",
                                  month: "short",
                                  year: "numeric",
                                })
                              : "-"}
                          </p>
                        </div>
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                            selected
                              ? "border-primary bg-primary text-white"
                              : "border-stone-300 bg-white"
                          }`}
                        >
                          {selected && <Check size={12} />}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-txt-secondary">
                  2. Akun TikTok Target
                </label>
                <select
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  className="input w-full text-sm"
                >
                  <option value="">— Pilih nanti —</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      @{a.username} ({a.displayName})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 flex items-center gap-1 text-xs font-semibold text-txt-secondary">
                  <Music2 size={12} /> Musik Latar (BGM opsional)
                </label>
                <select
                  value={bgmUrl}
                  onChange={(e) => setBgmUrl(e.target.value)}
                  className="input w-full text-sm"
                >
                  <option value="">— Tanpa musik (atau atur nanti) —</option>
                  {bgmTracks.map((t) => (
                    <option key={t.url} value={t.url}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 rounded-lg border border-stone-200/80 bg-[#faf9f6] p-3.5 text-xs">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoRender}
                  onChange={(e) => setAutoRender(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-border"
                />
                <span>
                  <strong className="block text-txt-primary">Langsung Render Video 9:16</strong>
                  <span className="text-txt-muted">
                    Estimasi 20–45 detik; selesai langsung siap preview MP4.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableTts}
                  onChange={(e) => setEnableTts(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-border"
                />
                <span>
                  <strong className="block text-txt-primary">Aktifkan Narasi TTS Indonesia</strong>
                  <span className="text-txt-muted">
                    Otomatis fallback ke teks kinetik jika key TTS tidak aktif.
                  </span>
                </span>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Link href="/panel/tiktok" className="btn-ghost text-sm">
                Batal
              </Link>
              <button
                type="button"
                onClick={submitFromArticle}
                disabled={loading || !selectedArticleId}
                className="btn-primary inline-flex items-center gap-2 text-sm disabled:opacity-50"
              >
                {loading ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                {loading
                  ? autoRender
                    ? "Membuat & Merender Video..."
                    : "Membuat Draft..."
                  : autoRender
                    ? "Buat Draft & Render Preview"
                    : "Buat Draft Saja"}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-txt-secondary">Judul Konten</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Misal: Rangkuman Berita Bandung Hari Ini"
                className="input w-full text-sm"
                maxLength={150}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-txt-secondary">Akun TikTok</label>
                <select
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  className="input w-full text-sm"
                >
                  <option value="">— Pilih nanti —</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      @{a.username} ({a.displayName})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-txt-secondary">Rasio Video</label>
                <select
                  value={aspectRatio}
                  onChange={(e) => setAspectRatio(e.target.value as "PORTRAIT_9_16" | "SQUARE_1_1")}
                  className="input w-full text-sm"
                >
                  <option value="PORTRAIT_9_16">9:16 Portrait (Standar TikTok)</option>
                  <option value="SQUARE_1_1">1:1 Square</option>
                </select>
              </div>
            </div>
            {templates.length > 0 && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-txt-secondary">Template (opsional)</label>
                <select
                  value={templateKey}
                  onChange={(e) => setTemplateKey(e.target.value)}
                  className="input w-full text-sm"
                >
                  <option value="">— Tanpa template —</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.key}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Link href="/panel/tiktok" className="btn-ghost text-sm">
                Batal
              </Link>
              <button
                type="button"
                onClick={submitManual}
                disabled={loading}
                className="btn-primary inline-flex items-center gap-2 text-sm disabled:opacity-50"
              >
                {loading && <Loader2 size={14} className="animate-spin" />}
                Buat &amp; Lanjut ke Editor
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function TiktokCreatePage() {
  return (
    <Suspense
      fallback={
        <div className="py-16 text-center">
          <Loader2 className="mx-auto animate-spin text-primary" size={24} />
        </div>
      }
    >
      <TiktokCreateContent />
    </Suspense>
  );
}
