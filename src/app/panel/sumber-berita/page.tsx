"use client";

/**
 * Sumber Berita Panel — open to EVERY writer role.
 *
 * Anyone (SUPER_ADMIN → CONTRIBUTOR) can browse sources, preview the
 * articles the scraper detects, and generate DRAFTs from them. Each
 * upstream URL is claimed globally before scraping (ScrapedUrl ledger),
 * so two writers can never turn the same article into two drafts — first
 * to grab it wins; everyone else sees it as "sudah diambil".
 *
 * Managing the source catalogue (add / edit / toggle / delete) stays
 * limited to SUPER_ADMIN & CHIEF_EDITOR (`canManage`).
 *
 * Cron `/api/cron/scrape-sources` walks all active sources hourly
 * and obeys each source's `frequencyHours` (1–24).
 */

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  Globe,
  Plus,
  Loader2,
  Edit,
  Trash2,
  RefreshCw,
  Eye,
  Power,
  PowerOff,
  ExternalLink,
  AlertTriangle,
  CheckCircle,
  X,
  Sparkles,
  Lock,
} from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import { useConfirm } from "@/components/ui/ConfirmDialog";

interface Category {
  id: string;
  name: string;
  slug: string;
}

interface NewsSource {
  id: string;
  name: string;
  listingUrl: string;
  description: string | null;
  ownerId: string | null;
  owner: { id: string; name: string } | null;
  categoryId: string | null;
  category: Category | null;
  isActive: boolean;
  priority: number;
  frequencyHours: number;
  totalScraped: number;
  scrapedUrls: string[];
  defaultTags: string[];
  articleSelector: string | null;
  titleSelector: string | null;
  contentSelector: string | null;
  imageSelector: string | null;
  useHeadless: boolean;
  waitForSelector: string | null;
  crawlSubcategories: boolean;
  crawlMaxPages: number;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
}

interface PreviewItem {
  url: string;
  title: string;
  thumbnail?: string;
  snippet?: string;
  alreadyScraped: boolean;
  /** Name of the writer who already claimed this URL (null = free). */
  claimedBy?: string | null;
  /** "CLAIMED" (in progress) | "DONE" (already a draft) | null. */
  claimStatus?: string | null;
}

interface PreviewResponse {
  selectorUsed: string;
  total: number;
  newCount: number;
  items: PreviewItem[];
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("id-ID", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function SumberBeritaPage() {
  const { data: session } = useSession();
  const role = session?.user?.role ?? "";
  const myId = session?.user?.id ?? "";
  const isSuperAdmin = role === "SUPER_ADMIN";
  // Every account manages its OWN sources. A source can be edited/deleted by
  // its owner, or by any SUPER_ADMIN (who also SEES everyone's sources).
  const canAdd = !!session?.user;
  const canManageSource = (s: NewsSource) => isSuperAdmin || s.ownerId === myId;
  const [sources, setSources] = useState<NewsSource[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<NewsSource | null>(null);
  const [preview, setPreview] = useState<{
    sourceId: string;
    sourceName: string;
    data: PreviewResponse;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<"preview" | "scrape" | "toggle" | "delete" | null>(null);
  const { success, error: showError } = useToast();
  const { confirm } = useConfirm();

  const [autoScrapeEnabled, setAutoScrapeEnabled] = useState(false);
  const [autoPublishEnabled, setAutoPublishEnabled] = useState(false);
  const [savingAutoSettings, setSavingAutoSettings] = useState(false);
  const [scrapingAll, setScrapingAll] = useState(false);
  const [scrapeAllProgress, setScrapeAllProgress] = useState<{
    current: number;
    total: number;
    sourceName: string;
  } | null>(null);

  // Tab & Progress Generator state
  type ScrapeProgressItem = {
    id: string;
    url: string;
    status: string;
    sourceName: string;
    scrapedBy: string;
    claimedAt: string;
    updatedAt: string;
    progressPercent: number;
    stepMessage: string;
    article: {
      id: string;
      title: string;
      slug: string;
      status: string;
      featuredImage?: string | null;
      publishedAt?: string | null;
    } | null;
  };

  const [activeTab, setActiveTab] = useState<"sources" | "progress">("sources");
  const [progressStatusFilter, setProgressStatusFilter] = useState<"all" | "CLAIMED" | "DONE">("all");
  const [progressItems, setProgressItems] = useState<ScrapeProgressItem[]>([]);
  const [progressSummary, setProgressSummary] = useState({
    totalCompleted: 0,
    totalInProgress: 0,
    activeSourcesCount: 0,
  });
  const [loadingProgress, setLoadingProgress] = useState(false);

  const fetchProgress = useCallback(async () => {
    try {
      setLoadingProgress(true);
      const params = new URLSearchParams();
      if (progressStatusFilter !== "all") params.set("status", progressStatusFilter);
      const res = await fetch(`/api/news-sources/scrape-progress?${params}`);
      if (res.ok) {
        const json = await res.json();
        setProgressItems(json.data?.items || []);
        if (json.data?.summary) {
          setProgressSummary(json.data.summary);
        }
      }
    } catch {
      /* ignore */
    } finally {
      setLoadingProgress(false);
    }
  }, [progressStatusFilter]);

  useEffect(() => {
    if (activeTab === "progress") {
      fetchProgress();
      const interval = setInterval(fetchProgress, 5000);
      return () => clearInterval(interval);
    }
  }, [activeTab, fetchProgress]);

  const fetchSources = useCallback(async () => {
    try {
      setLoading(true);
      const [sRes, cRes, settRes] = await Promise.all([
        fetch("/api/news-sources"),
        fetch("/api/categories"),
        fetch("/api/settings"),
      ]);
      if (sRes.ok) {
        const json = await sRes.json();
        setSources(json.data?.sources || []);
      }
      if (cRes.ok) {
        const json = await cRes.json();
        setCategories(json.data || []);
      }
      if (settRes.ok) {
        const json = await settRes.json();
        const data = json.data || {};
        setAutoScrapeEnabled(data.auto_scrape_enabled === "true");
        setAutoPublishEnabled(data.auto_publish_enabled === "true");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSources();
  }, [fetchSources]);

  async function handleToggleAutoScrape() {
    setSavingAutoSettings(true);
    try {
      const newVal = !autoScrapeEnabled;
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "auto_scrape_enabled", value: newVal ? "true" : "false" }),
      });
      if (res.ok) {
        setAutoScrapeEnabled(newVal);
        success(newVal ? "Auto Scrape (30 menit) diaktifkan." : "Auto Scrape dinonaktifkan.");
      }
    } catch {
      showError("Gagal memperbarui pengaturan");
    } finally {
      setSavingAutoSettings(false);
    }
  }

  async function handleToggleAutoPublish() {
    setSavingAutoSettings(true);
    try {
      const newVal = !autoPublishEnabled;
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "auto_publish_enabled", value: newVal ? "true" : "false" }),
      });
      if (res.ok) {
        setAutoPublishEnabled(newVal);
        success(
          newVal
            ? "⚡ Auto Publish Langsung diaktifkan! Artikel baru akan langsung terbit ke publik."
            : "Auto Publish dinonaktifkan (artikel disimpan sebagai Draf).",
        );
      }
    } catch {
      showError("Gagal memperbarui pengaturan");
    } finally {
      setSavingAutoSettings(false);
    }
  }

  async function handleScrapeAll() {
    const activeSources = sources.filter((s) => s.isActive);
    if (activeSources.length === 0) {
      showError("Tidak ada sumber berita yang aktif untuk di-scrape.");
      return;
    }

    const ok = await confirm({
      title: "Jalankan Scrape Semua Sumber?",
      message: `Akan mengambil artikel baru dari ${activeSources.length} sumber berita aktif secara berurutan, paraphrase via AI, dan memprosesnya.\n\n⚡ Status Auto Publish: ${
        autoPublishEnabled
          ? "AKTIF (Artikel langsung terbit ke publik)"
          : "NONAKTIF (Artikel disimpan sebagai Draf)"
      }.\n\nProses ini berjalan secara bertahap (bebas timeout). Lanjutkan?`,
      variant: "default",
    });
    if (!ok) return;

    setScrapingAll(true);
    let totalOkCount = 0;
    let totalPublishedCount = 0;
    let totalDraftCount = 0;
    let successSourcesCount = 0;
    let failedSourcesCount = 0;

    try {
      for (let i = 0; i < activeSources.length; i++) {
        const source = activeSources[i];
        setScrapeAllProgress({
          current: i + 1,
          total: activeSources.length,
          sourceName: source.name,
        });

        try {
          const res = await fetch(`/api/news-sources/${source.id}/scrape`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ limit: 2, autoPublish: autoPublishEnabled }),
          });

          if (res.ok) {
            const json = await res.json();
            if (json.success && json.data) {
              const d = json.data;
              const okNum = d.ok || 0;
              totalOkCount += okNum;
              if (autoPublishEnabled) {
                totalPublishedCount += okNum;
              } else {
                totalDraftCount += okNum;
              }
              successSourcesCount++;
            } else {
              failedSourcesCount++;
            }
          } else {
            failedSourcesCount++;
          }
        } catch {
          failedSourcesCount++;
        }
      }

      if (totalOkCount === 0) {
        success(`Selesai Scrape All (${successSourcesCount}/${activeSources.length} sumber) — Semua artikel sudah up-to-date.`);
      } else {
        const pubText = totalPublishedCount > 0 ? `, ${totalPublishedCount} langsung terbit` : "";
        const draftText = totalDraftCount > 0 ? `, ${totalDraftCount} draf baru` : "";
        const failNote = failedSourcesCount > 0 ? ` (${failedSourcesCount} sumber ada kendala)` : "";
        success(`⚡ Selesai Scrape All! Total ${totalOkCount} artikel berhasil diproses dari ${successSourcesCount} sumber${pubText}${draftText}${failNote}.`);
      }

      fetchSources();
      if (activeTab === "progress") {
        fetchProgress();
      }
    } catch {
      showError("Gagal menyelesaikan Scrape All");
    } finally {
      setScrapingAll(false);
      setScrapeAllProgress(null);
    }
  }

  async function handlePreview(s: NewsSource) {
    setBusyId(s.id);
    setBusyAction("preview");
    try {
      const res = await fetch(`/api/news-sources/${s.id}/preview`, { method: "POST" });
      const json = await res.json();
      if (!res.ok || !json.success) {
        showError(json.error || "Preview gagal");
        return;
      }
      setPreview({ sourceId: s.id, sourceName: s.name, data: json.data });
    } catch {
      showError("Gagal preview");
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  }

  async function handleScrape(s: NewsSource, limit = 3) {
    const ok = await confirm({
      title: "Jalankan scrape?",
      message: `Akan mengambil maksimal ${limit} artikel baru dari ${s.name}, paraphrase via AI, lalu simpan sebagai draft. Lanjut?`,
      variant: "default",
    });
    if (!ok) return;
    setBusyId(s.id);
    setBusyAction("scrape");
    try {
      const res = await fetch(`/api/news-sources/${s.id}/scrape`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        showError(json.error || "Scrape gagal");
        return;
      }
      const d = json.data;
      if (d.skipped === "no-new-articles") {
        success("Tidak ada artikel baru — semua sudah pernah di-scrape");
      } else {
        const skippedNote =
          typeof d.skipped === "number" && d.skipped > 0
            ? `, ${d.skipped} dilewati (sudah diambil penulis lain)`
            : "";
        success(`Selesai: ${d.ok} draft baru dibuat${skippedNote}`);
      }
      fetchSources();
    } catch {
      showError("Gagal scrape");
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  }

  async function handleToggle(s: NewsSource) {
    setBusyId(s.id);
    setBusyAction("toggle");
    try {
      const res = await fetch(`/api/news-sources/${s.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !s.isActive }),
      });
      if (!res.ok) {
        const json = await res.json();
        showError(json.error || "Gagal update");
        return;
      }
      success(s.isActive ? "Sumber dinonaktifkan" : "Sumber diaktifkan");
      fetchSources();
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  }

  async function handleDelete(s: NewsSource) {
    const ok = await confirm({
      title: "Hapus sumber?",
      message: `Hapus "${s.name}" secara permanen? Riwayat URL yang sudah di-scrape juga hilang — kalau di-tambah ulang, semua artikel akan dianggap baru.`,
      variant: "danger",
    });
    if (!ok) return;
    setBusyId(s.id);
    setBusyAction("delete");
    try {
      const res = await fetch(`/api/news-sources/${s.id}`, { method: "DELETE" });
      if (!res.ok) {
        const json = await res.json();
        showError(json.error || "Gagal hapus");
        return;
      }
      success("Sumber dihapus");
      fetchSources();
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  }

  return (
    <div>
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 font-serif text-2xl font-bold text-on-surface tracking-tight sm:text-3xl">
            <Globe size={26} />
            Sumber Berita
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-txt-secondary">
            Pilih sumber, <strong>Preview</strong>, lalu <strong>Generate</strong> — Kartawarta ambil judul, isi, dan
            gambar, paraphrase via AI jadi draft baru atas nama Anda. Setiap artikel <strong>dikunci begitu diambil</strong>:
            kalau penulis lain sudah mengambilnya, artikel itu otomatis terkunci dan tidak bisa diambil dobel.
            <> Daftar sumber ini <strong>milik akun Anda sendiri</strong> — tambah situs yang ingin Anda scrape.</>
            {isSuperAdmin && (
              <> Sebagai Super Admin, Anda melihat sumber dari <strong>semua akun</strong> (ada keterangan pemiliknya).</>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleScrapeAll}
            disabled={scrapingAll || loading || sources.filter((s) => s.isActive).length === 0}
            className="flex items-center gap-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 px-4 py-2 text-sm font-bold text-white shadow-md transition-all hover:from-emerald-700 hover:to-teal-700 disabled:opacity-50"
            title="Ambil berita baru dari SELURUH sumber aktif sekaligus"
          >
            {scrapingAll && scrapeAllProgress ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                ⚡ Scraping ({scrapeAllProgress.current}/{scrapeAllProgress.total})...
              </>
            ) : (
              <>
                <Sparkles size={16} className="animate-pulse" />
                ⚡ Scrape All ({sources.filter((s) => s.isActive).length} Sumber)
              </>
            )}
          </button>
          {canAdd && (
            <button
              onClick={() => setShowAdd(true)}
              className="btn-primary flex items-center gap-1.5"
            >
              <Plus size={16} /> Tambah Sumber
            </button>
          )}
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="mb-6 flex gap-2 border-b border-border pb-1 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab("sources")}
          className={`flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === "sources"
              ? "border-primary text-primary"
              : "border-transparent text-txt-secondary hover:text-txt-primary"
          }`}
        >
          <Globe size={16} />
          Daftar Sumber Berita ({sources.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("progress")}
          className={`flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === "progress"
              ? "border-primary text-primary"
              : "border-transparent text-txt-secondary hover:text-txt-primary"
          }`}
        >
          <Sparkles size={16} />
          Progress Generator Scrape
          {progressSummary.totalInProgress > 0 && (
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-500 text-[10px] font-bold text-white animate-pulse">
              {progressSummary.totalInProgress}
            </span>
          )}
        </button>
      </div>

      {/* Tab 1: Daftar Sumber Berita */}
      {activeTab === "sources" && (
        <>
          {/* Live Progress Banner when Scrape All is running */}
          {scrapingAll && scrapeAllProgress && (
            <div className="mb-6 rounded-lg border border-emerald-200 bg-emerald-50/70 p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Loader2 size={20} className="animate-spin text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <div>
                    <p className="text-sm font-bold text-txt-primary">
                      ⚡ Men-scrape semua sumber ({scrapeAllProgress.current} dari {scrapeAllProgress.total})
                    </p>
                    <p className="text-xs text-txt-secondary">
                      Sedang memproses: <strong className="text-emerald-700 dark:text-emerald-400">{scrapeAllProgress.sourceName}</strong>
                    </p>
                  </div>
                </div>
                <div className="w-full sm:w-48 bg-surface-tertiary rounded-full h-2.5 overflow-hidden">
                  <div
                    className="bg-emerald-600 h-2.5 rounded-full transition-all duration-300"
                    style={{ width: `${Math.round((scrapeAllProgress.current / scrapeAllProgress.total) * 100)}%` }}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Legal banner */}
          <div className="mb-6 rounded-lg border border-yellow-200 bg-yellow-50 p-4 text-sm text-yellow-900">
            <div className="flex items-start gap-2">
              <AlertTriangle size={18} className="mt-0.5 flex-shrink-0" />
              <div className="space-y-1">
                <p className="font-semibold">Catatan etis & legal</p>
                <ul className="list-disc pl-5 space-y-1 text-yellow-800">
                  <li>Pakai HANYA situs yang merilis berita untuk publik (situs resmi BUMN, Pemda, klub olahraga, dll). Hindari situs media komersial yang konten-nya berhak cipta penuh.</li>
                  <li>Setiap draft otomatis dapat footer atribusi link ke sumber asli.</li>
                  <li>Sebelum publish, editor wajib review draft — paraphrase AI harus diverifikasi tetap sesuai fakta sumber.</li>
                  <li>robots.txt situs sumber dihormati. URL yang diblok robots akan ditolak saat tambah sumber.</li>
                </ul>
              </div>
            </div>
          </div>

          {/* Auto Scrape & Auto Publish Control Panel */}
          <div className="mb-6 rounded-lg border border-primary/20 bg-primary-light/20 p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <Sparkles className="text-primary" size={20} />
                  <h2 className="text-base font-bold text-txt-primary">
                    Otomatisasi Content Engine (Rutin Tiap 30 Menit Tanpa Batas)
                  </h2>
                </div>
                <p className="mt-1 text-xs text-txt-secondary max-w-2xl">
                  Secara otomatis mengambil berita baru dari situs sumber aktif, memproses via AI, mengekstrak foto resmi asli, dan langsung mempublikasikannya (jika <strong>Auto Publish</strong> aktif).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleScrapeAll}
                  disabled={scrapingAll || loading || sources.filter((s) => s.isActive).length === 0}
                  className="flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow hover:bg-emerald-700 disabled:opacity-50 transition-colors"
                >
                  {scrapingAll && scrapeAllProgress ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      ⚡ Scraping ({scrapeAllProgress.current}/{scrapeAllProgress.total})...
                    </>
                  ) : (
                    <>
                      <Sparkles size={14} />
                      ⚡ Scrape All Sekarang
                    </>
                  )}
                </button>
                {isSuperAdmin && (
                  <>
                    <div className="flex items-center gap-2.5 rounded-lg border border-border bg-surface px-3.5 py-1.5">
                      <span className="text-xs font-semibold text-txt-primary">Auto Scrape (15 Min)</span>
                      <button
                        type="button"
                        onClick={handleToggleAutoScrape}
                        disabled={savingAutoSettings}
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                          autoScrapeEnabled ? "bg-primary" : "bg-surface-tertiary"
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                            autoScrapeEnabled ? "translate-x-6" : "translate-x-1"
                          }`}
                        />
                      </button>
                    </div>
                    <div className="flex items-center gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1.5">
                      <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">⚡ Auto Publish Langsung</span>
                      <button
                        type="button"
                        onClick={handleToggleAutoPublish}
                        disabled={savingAutoSettings}
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                          autoPublishEnabled ? "bg-emerald-600" : "bg-surface-tertiary"
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                            autoPublishEnabled ? "translate-x-6" : "translate-x-1"
                          }`}
                        />
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {loading ? (
            <div className="flex justify-center py-12">
              <Loader2 size={32} className="animate-spin text-primary" />
            </div>
          ) : sources.length === 0 ? (
            <div className="rounded-lg border-2 border-dashed border-border bg-surface p-12 text-center">
              <Globe size={48} className="mx-auto text-txt-muted/40" />
              <p className="mt-4 text-base font-medium text-txt-primary">Belum ada sumber berita</p>
              <p className="mt-1 text-sm text-txt-secondary">
                {canAdd
                  ? "Tambah link halaman daftar berita untuk mulai auto-paraphrase"
                  : "Belum ada sumber yang disiapkan."}
              </p>
            </div>
          ) : (
            <div className="grid gap-4">
              {sources.map((s) => (
                <div
                  key={s.id}
                  className="rounded-lg border border-border bg-surface p-5 transition-shadow hover:shadow-card-hover"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-lg font-bold text-txt-primary">{s.name}</h3>
                        {s.isActive ? (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                            Aktif
                          </span>
                        ) : (
                          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-zinc-600">
                            Nonaktif
                          </span>
                        )}
                        {s.category && (
                          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-primary">
                            {s.category.name}
                          </span>
                        )}
                        {isSuperAdmin && (
                          <span
                            className="rounded-full bg-surface-tertiary px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-txt-secondary"
                            title="Akun yang menambahkan / men-scrape sumber ini"
                          >
                            {s.owner?.name ?? "Bersama (lama)"}
                          </span>
                        )}
                        {s.useHeadless && (
                          <span
                            className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-800"
                            title="Render JavaScript via headless Chromium (lambat, untuk SPA)"
                          >
                            JS Render
                          </span>
                        )}
                        {s.crawlSubcategories && (
                          <span
                            className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-violet-800"
                            title={`Deep crawl ke max ${s.crawlMaxPages} halaman sub-kategori`}
                          >
                            Deep Crawl
                          </span>
                        )}
                      </div>
                      <a
                        href={s.listingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-flex items-center gap-1 text-xs text-txt-secondary hover:text-primary break-all"
                      >
                        {s.listingUrl} <ExternalLink size={11} />
                      </a>
                      {s.description && (
                        <p className="mt-2 text-sm text-txt-secondary">{s.description}</p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-txt-muted">
                        <span><strong className="text-txt-primary">{s.totalScraped}</strong> draft dibuat</span>
                        <span>Frekuensi tiap <strong className="text-txt-primary">{s.frequencyHours}j</strong></span>
                        <span>Last check: {fmtDate(s.lastCheckedAt)}</span>
                        {s.lastSuccessAt && (
                          <span>Last success: {fmtDate(s.lastSuccessAt)}</span>
                        )}
                      </div>
                      {s.lastError && (
                        <div className="mt-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
                          <span className="font-semibold">Error terakhir:</span> {s.lastError}
                        </div>
                      )}
                    </div>

                    {/* Actions */}
                    <div className="flex flex-wrap gap-1">
                      <button
                        onClick={() => handlePreview(s)}
                        disabled={busyId === s.id}
                        className="btn-secondary text-xs disabled:opacity-50"
                        title="Lihat artikel terdeteksi tanpa save"
                      >
                        {busyId === s.id && busyAction === "preview" ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <Eye size={14} />
                        )}
                        Preview
                      </button>
                      <button
                        onClick={() => handleScrape(s, 3)}
                        disabled={busyId === s.id || !s.isActive}
                        className="btn-primary text-xs disabled:opacity-50"
                        title="Ambil 3 artikel baru sekarang"
                      >
                        {busyId === s.id && busyAction === "scrape" ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <RefreshCw size={14} />
                        )}
                        Scrape Now
                      </button>
                      {canManageSource(s) && (
                        <>
                          <button
                            onClick={() => setEditing(s)}
                            disabled={busyId === s.id}
                            className="btn-ghost text-xs disabled:opacity-50"
                            title="Edit"
                          >
                            <Edit size={14} />
                          </button>
                          <button
                            onClick={() => handleToggle(s)}
                            disabled={busyId === s.id}
                            className="btn-ghost text-xs disabled:opacity-50"
                            title={s.isActive ? "Nonaktifkan" : "Aktifkan"}
                          >
                            {s.isActive ? (
                              <PowerOff size={14} className="text-amber-600" />
                            ) : (
                              <Power size={14} className="text-emerald-600" />
                            )}
                          </button>
                          <button
                            onClick={() => handleDelete(s)}
                            disabled={busyId === s.id}
                            className="btn-ghost text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
                            title="Hapus"
                          >
                            <Trash2 size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Cron trigger info — SUPER_ADMIN only */}
          {isSuperAdmin && (
            <div className="mt-8 rounded-lg bg-stone-50 p-5 text-sm text-txt-secondary">
              <div className="flex items-start gap-2">
                <RefreshCw size={16} className="mt-0.5 text-primary flex-shrink-0" />
                <div>
                  <p className="font-semibold text-txt-primary">Cron otomatis</p>
                  <p className="mt-1">
                    Endpoint <code className="rounded-lg bg-surface-tertiary px-1.5 py-0.5 text-xs font-mono">POST /api/cron/scrape-sources</code> sudah dilindungi <code className="text-xs font-mono">CRON_SECRET</code>.
                    Setting di crontab VPS (per 30 menit):
                  </p>
                  <pre className="mt-2 overflow-x-auto rounded-md bg-primary px-3 py-2 text-[11px] text-white">{`*/30 * * * * curl -s -X POST https://kartawarta.com/api/cron/scrape-sources -H "Authorization: Bearer $CRON_SECRET" >> /var/log/karta-scrape.log 2>&1`}</pre>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Tab 2: Progress Generator Scrape */}
      {activeTab === "progress" && (
        <div className="space-y-6">
          {/* Summary Stat Cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/40 p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  Sudah Selesai (Completed)
                </span>
                <CheckCircle className="text-emerald-500" size={18} />
              </div>
              <p className="mt-2 text-2xl font-bold text-txt-primary">
                {progressSummary.totalCompleted.toLocaleString("id-ID")}
              </p>
              <p className="mt-0.5 text-xs text-txt-secondary">Artikel berhasil di-scrape & diterbitkan</p>
            </div>

            <div className="rounded-lg border border-amber-200/80 bg-amber-50/40 p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                  Sedang Berjalan (In Progress)
                </span>
                <Loader2 className="text-amber-500 animate-spin" size={18} />
              </div>
              <p className="mt-2 text-2xl font-bold text-txt-primary">
                {progressSummary.totalInProgress.toLocaleString("id-ID")}
              </p>
              <p className="mt-0.5 text-xs text-txt-secondary">Proses generator AI & ekstraksi aktif</p>
            </div>

            <div className="rounded-lg border border-primary/20 bg-primary-light/20 p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-primary">
                  Sumber Berita Aktif
                </span>
                <Globe className="text-primary" size={18} />
              </div>
              <p className="mt-2 text-2xl font-bold text-txt-primary">
                {progressSummary.activeSourcesCount.toLocaleString("id-ID")}
              </p>
              <p className="mt-0.5 text-xs text-txt-secondary">Situs dipantau otomatis tiap 30 menit</p>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5 rounded-full bg-surface-tertiary p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => setProgressStatusFilter("all")}
                className={`rounded-full px-3 py-1.5 transition-colors ${
                  progressStatusFilter === "all"
                    ? "bg-primary text-white shadow-sm"
                    : "text-txt-secondary hover:text-txt-primary"
                }`}
              >
                Semua Progress
              </button>
              <button
                type="button"
                onClick={() => setProgressStatusFilter("CLAIMED")}
                className={`rounded-full px-3 py-1.5 transition-colors ${
                  progressStatusFilter === "CLAIMED"
                    ? "bg-amber-500 text-white shadow-sm"
                    : "text-txt-secondary hover:text-txt-primary"
                }`}
              >
                ⚡ Sedang Berjalan ({progressSummary.totalInProgress})
              </button>
              <button
                type="button"
                onClick={() => setProgressStatusFilter("DONE")}
                className={`rounded-full px-3 py-1.5 transition-colors ${
                  progressStatusFilter === "DONE"
                    ? "bg-emerald-600 text-white shadow-sm"
                    : "text-txt-secondary hover:text-txt-primary"
                }`}
              >
                ✅ Sudah Selesai
              </button>
            </div>

            <button
              type="button"
              onClick={fetchProgress}
              disabled={loadingProgress}
              className="btn-ghost flex items-center gap-1.5 text-xs"
            >
              <RefreshCw size={14} className={loadingProgress ? "animate-spin" : ""} />
              Refresh Progress
            </button>
          </div>

          {/* Progress Items List */}
          {loadingProgress && progressItems.length === 0 ? (
            <div className="flex justify-center py-16">
              <Loader2 size={32} className="animate-spin text-primary" />
            </div>
          ) : progressItems.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border bg-surface p-12 text-center">
              <Sparkles size={40} className="mx-auto text-txt-muted/40" />
              <p className="mt-3 text-base font-semibold text-txt-primary">Belum ada riwayat generator progress</p>
              <p className="mt-1 text-xs text-txt-secondary">
                Jalankan &quot;Scrape Now&quot; pada salah satu sumber berita atau tunggu siklus otomatis 30-menit.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {progressItems.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-stone-200/80 bg-white p-4 shadow-sm transition-all hover:border-primary/30"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-bold text-primary">
                          {item.sourceName}
                        </span>
                        {item.status === "DONE" ? (
                          <span className="rounded-full bg-emerald-100 dark:bg-emerald-950/40 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                            <CheckCircle size={12} /> Sudah Selesai (100%)
                          </span>
                        ) : item.status === "CLAIMED" ? (
                          <span className="rounded-full bg-amber-100 dark:bg-amber-950/40 px-2.5 py-0.5 text-[11px] font-bold text-amber-700 dark:text-amber-400 flex items-center gap-1">
                            <Loader2 size={12} className="animate-spin" /> Sedang Berjalan ({item.progressPercent}%)
                          </span>
                        ) : (
                          <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[11px] font-bold text-rose-700">
                            Gagal
                          </span>
                        )}
                        <span className="text-xs text-txt-muted">
                          {fmtDate(item.updatedAt || item.claimedAt)}
                        </span>
                      </div>

                      {/* Article Title or Target URL */}
                      {item.article ? (
                        <h3 className="text-base font-bold text-txt-primary hover:text-primary transition-colors mt-1">
                          <a
                            href={`/berita/${item.article.slug}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-1.5"
                          >
                            {item.article.title}
                            <ExternalLink size={14} className="text-txt-muted shrink-0" />
                          </a>
                        </h3>
                      ) : (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-block text-xs font-mono text-txt-secondary hover:text-primary truncate max-w-full"
                        >
                          {item.url}
                        </a>
                      )}

                      <p className="text-xs text-txt-secondary">
                        Status: <strong className="text-txt-primary">{item.stepMessage}</strong>
                      </p>
                    </div>

                    {item.article && (
                      <a
                        href={`/panel/artikel?search=${encodeURIComponent(item.article.title)}`}
                        className="btn-ghost text-xs px-3 py-1.5 shrink-0"
                      >
                        Buka di CMS
                      </a>
                    )}
                  </div>

                  {/* Progress Bar */}
                  <div className="mt-3">
                    <div className="flex items-center justify-between text-[11px] text-txt-secondary mb-1">
                      <span>Progress Generator</span>
                      <span className="font-bold font-mono">{item.progressPercent}%</span>
                    </div>
                    <div className="w-full bg-surface-tertiary rounded-full h-2.5 overflow-hidden">
                      <div
                        className={`h-2.5 rounded-full transition-all duration-500 ${
                          item.status === "DONE"
                            ? "bg-emerald-500"
                            : item.status === "CLAIMED"
                            ? "bg-amber-500 animate-pulse"
                            : "bg-rose-500"
                        }`}
                        style={{ width: `${item.progressPercent}%` }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Add / Edit modal */}
      {canAdd && (showAdd || editing) && (
        <SourceFormModal
          source={editing}
          categories={categories}
          onClose={() => {
            setShowAdd(false);
            setEditing(null);
          }}
          onSaved={() => {
            setShowAdd(false);
            setEditing(null);
            fetchSources();
          }}
        />
      )}

      {/* Preview modal */}
      {preview && (
        <PreviewModal
          sourceId={preview.sourceId}
          sourceName={preview.sourceName}
          data={preview.data}
          onClose={() => setPreview(null)}
          onScraped={fetchSources}
        />
      )}
    </div>
  );
}

/* ─────────────────────────  SourceFormModal  ───────────────────────── */

function SourceFormModal({
  source,
  categories,
  onClose,
  onSaved,
}: {
  source: NewsSource | null;
  categories: Category[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = !!source;
  const [name, setName] = useState(source?.name || "");
  const [listingUrl, setListingUrl] = useState(source?.listingUrl || "");
  const [description, setDescription] = useState(source?.description || "");
  const [categoryId, setCategoryId] = useState(source?.categoryId || source?.category?.id || "");
  const [frequencyHours, setFrequencyHours] = useState(source?.frequencyHours ?? 4);
  const [priority, setPriority] = useState(source?.priority ?? 0);
  const [defaultTagsRaw, setDefaultTagsRaw] = useState(
    (source?.defaultTags ?? []).join(", "),
  );
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [articleSelector, setArticleSelector] = useState(source?.articleSelector || "");
  const [titleSelector, setTitleSelector] = useState(source?.titleSelector || "");
  const [contentSelector, setContentSelector] = useState(source?.contentSelector || "");
  const [imageSelector, setImageSelector] = useState(source?.imageSelector || "");
  const [useHeadless, setUseHeadless] = useState(source?.useHeadless ?? false);
  const [waitForSelector, setWaitForSelector] = useState(source?.waitForSelector || "");
  const [crawlSubcategories, setCrawlSubcategories] = useState(source?.crawlSubcategories ?? false);
  const [crawlMaxPages, setCrawlMaxPages] = useState(source?.crawlMaxPages ?? 8);
  const [saving, setSaving] = useState(false);
  const { success, error: showError } = useToast();

  async function handleSave() {
    if (!name.trim() || !listingUrl.trim()) {
      showError("Nama dan URL wajib diisi");
      return;
    }
    setSaving(true);
    try {
      const body = {
        name: name.trim(),
        listingUrl: listingUrl.trim(),
        description: description.trim() || null,
        categoryId: categoryId || null,
        frequencyHours: Math.max(1, Math.min(24, Number(frequencyHours) || 4)),
        priority: Number(priority) || 0,
        defaultTags: defaultTagsRaw
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, 10),
        articleSelector: articleSelector.trim() || null,
        titleSelector: titleSelector.trim() || null,
        contentSelector: contentSelector.trim() || null,
        imageSelector: imageSelector.trim() || null,
        useHeadless,
        waitForSelector: waitForSelector.trim() || null,
        crawlSubcategories,
        crawlMaxPages: Math.max(1, Math.min(20, Number(crawlMaxPages) || 8)),
      };
      const res = await fetch(
        isEdit ? `/api/news-sources/${source!.id}` : "/api/news-sources",
        {
          method: isEdit ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        showError(json.error || "Gagal simpan");
        return;
      }
      success(isEdit ? "Sumber diperbarui" : "Sumber ditambahkan");
      onSaved();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Gagal terhubung ke server");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <h2 className="text-base font-bold text-txt-primary">
            {isEdit ? "Edit Sumber Berita" : "Tambah Sumber Berita"}
          </h2>
          <button onClick={onClose} className="btn-ghost p-2">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div>
            <label className="mb-1 block text-xs font-semibold text-txt-primary">
              Nama Sumber <span className="text-red-600">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
              placeholder="Bank BJB, Persib Bandung, Pemkot Bandung"
              className="input"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-txt-primary">
              URL Halaman Daftar Berita <span className="text-red-600">*</span>
            </label>
            <input
              type="url"
              value={listingUrl}
              onChange={(e) => setListingUrl(e.target.value)}
              placeholder="https://www.bankbjb.co.id/page/berita"
              className="input font-mono text-xs"
            />
            <p className="mt-1 text-[11px] text-txt-muted">
              Halaman yang LIST artikel (bukan satu artikel). robots.txt situs akan dicek otomatis.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-txt-primary">
                Kategori
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="input"
              >
                <option value="">— pilih —</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-txt-primary">
                Frekuensi (jam, 1–24)
              </label>
              <input
                type="number"
                min={1}
                max={24}
                value={frequencyHours}
                onChange={(e) => setFrequencyHours(Number(e.target.value))}
                className="input"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-txt-primary">
              Default Tags (opsional, pisah koma)
            </label>
            <input
              type="text"
              value={defaultTagsRaw}
              onChange={(e) => setDefaultTagsRaw(e.target.value)}
              placeholder="bank bjb, perbankan, jawa barat"
              className="input"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-txt-primary">
              Deskripsi (opsional)
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder="Catatan internal — tidak ditampilkan publik"
              className="input"
            />
          </div>

          {/* Headless toggle — for SPA / JS-rendered sites */}
          <div className="rounded-md border border-border bg-stone-50 p-3">
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={useHeadless}
                onChange={(e) => setUseHeadless(e.target.checked)}
                className="mt-0.5 rounded-lg"
              />
              <div className="flex-1">
                <p className="text-xs font-semibold text-txt-primary">
                  Render JavaScript (headless Chromium)
                </p>
                <p className="mt-0.5 text-[11px] text-txt-muted">
                  Aktifkan untuk situs SPA — yaitu kalau Preview return 0 artikel padahal halaman ada beritanya saat dibuka di browser. Contoh: <code className="font-mono">bankbjb.co.id</code>, <code className="font-mono">persib.co.id</code>. Trade-off: 5–15× lebih lambat dan pakai ~500 MB RAM saat render.
                </p>
              </div>
            </label>
            {useHeadless && (
              <div className="mt-3">
                <label className="mb-1 block text-[11px] font-semibold text-txt-primary">
                  Wait For Selector (opsional)
                </label>
                <input
                  type="text"
                  value={waitForSelector}
                  onChange={(e) => setWaitForSelector(e.target.value)}
                  placeholder=".news-grid .item, article"
                  className="input font-mono text-xs"
                />
                <p className="mt-1 text-[10px] text-txt-muted">
                  Sistem menunggu selector ini muncul setelah JS load. Biarkan kosong untuk auto-detect.
                </p>
              </div>
            )}
          </div>

          {/* Deep crawl — follow sub-category links */}
          <div className="rounded-md border border-border bg-stone-50 p-3">
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={crawlSubcategories}
                onChange={(e) => setCrawlSubcategories(e.target.checked)}
                className="mt-0.5 rounded-lg"
              />
              <div className="flex-1">
                <p className="text-xs font-semibold text-txt-primary">
                  Crawl sub-kategori (deep scan)
                </p>
                <p className="mt-0.5 text-[11px] text-txt-muted">
                  Selain root listing, scraper juga akan ikuti link sub-kategori 1 level (mis. <code className="font-mono">/news/infrastruktur</code>, <code className="font-mono">/news/olahraga</code>) dan kumpulkan artikel dari sana juga. Hasil di-dedup by URL.
                </p>
              </div>
            </label>
            {crawlSubcategories && (
              <div className="mt-3">
                <label className="mb-1 block text-[11px] font-semibold text-txt-primary">
                  Max halaman di-crawl (1–20)
                </label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={crawlMaxPages}
                  onChange={(e) =>
                    setCrawlMaxPages(
                      Math.max(1, Math.min(20, Math.floor(Number(e.target.value) || 8))),
                    )
                  }
                  className="input w-24"
                />
                <p className="mt-1 text-[10px] text-txt-muted">
                  Cap total halaman dikunjungi (root + sub-kategori). Default 8 — cukup untuk 8 kategori berita.
                </p>
              </div>
            )}
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="text-xs font-semibold text-primary hover:underline"
            >
              {showAdvanced ? "Tutup" : "▸ Tampilkan"} CSS Selector lanjutan
            </button>
            <p className="text-[11px] text-txt-muted">
              Hanya isi kalau auto-detect gagal pada Preview.
            </p>
          </div>

          {showAdvanced && (
            <div className="grid grid-cols-2 gap-3 rounded-md bg-stone-50 p-3">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-txt-primary">
                  Article Card Selector
                </label>
                <input
                  type="text"
                  value={articleSelector}
                  onChange={(e) => setArticleSelector(e.target.value)}
                  placeholder=".news-list .item"
                  className="input font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-txt-primary">
                  Title Selector (di dalam card)
                </label>
                <input
                  type="text"
                  value={titleSelector}
                  onChange={(e) => setTitleSelector(e.target.value)}
                  placeholder="h3 a"
                  className="input font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-txt-primary">
                  Content Selector (di detail page)
                </label>
                <input
                  type="text"
                  value={contentSelector}
                  onChange={(e) => setContentSelector(e.target.value)}
                  placeholder=".article-body"
                  className="input font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-txt-primary">
                  Image Selector (hero image)
                </label>
                <input
                  type="text"
                  value={imageSelector}
                  onChange={(e) => setImageSelector(e.target.value)}
                  placeholder=".hero img"
                  className="input font-mono text-xs"
                />
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-border bg-stone-50 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="btn-ghost text-sm disabled:opacity-50"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="btn-primary flex items-center gap-1.5 text-sm disabled:opacity-50"
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle size={14} />}
            {isEdit ? "Simpan" : "Tambah"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────  PreviewModal  ───────────────────────── */

function PreviewModal({
  sourceId,
  sourceName,
  data,
  onClose,
  onScraped,
}: {
  sourceId: string;
  sourceName: string;
  data: PreviewResponse;
  onClose: () => void;
  onScraped: () => void;
}) {
  const { success, error: showError } = useToast();
  // Track per-item state: idle | running | done | error.
  // Keyed by URL so the source listing order stays stable.
  // `articleId` is set when scrape-one succeeds so the card can link
  // straight to the editor.
  interface ItemState {
    status: "idle" | "running" | "done" | "error";
    message?: string;
    articleId?: string;
  }
  const [itemState, setItemState] = useState<Record<string, ItemState>>({});
  // Mutable copy of "alreadyScraped" so the UI flips immediately after a
  // successful generate without requiring a full preview refetch.
  const [scrapedSet, setScrapedSet] = useState<Set<string>>(
    () => new Set(data.items.filter((i) => i.alreadyScraped).map((i) => i.url)),
  );
  // Bulk-generate progress state.
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number; failed: number } | null>(null);
  const bulkAbortRef = useRef(false);

  async function handleGenerate(url: string): Promise<boolean> {
    setItemState((s) => ({ ...s, [url]: { status: "running" } }));
    try {
      const res = await fetch(`/api/news-sources/${sourceId}/scrape-one`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        const errMsg = json.error || `HTTP ${res.status}`;
        setItemState((s) => ({
          ...s,
          [url]: { status: "error", message: errMsg },
        }));
        showError(`Gagal generate: ${errMsg}`);
        return false;
      }
      const d = json.data;
      if (d.skipped) {
        // Either already a draft ("already-scraped") or another writer is
        // mid-scrape ("in-progress"). Either way it's locked — mark done so
        // the card flips and the Generate button disappears.
        setScrapedSet((prev) => new Set(prev).add(url));
        setItemState((s) => ({ ...s, [url]: { status: "done" } }));
        if (d.skipped === "in-progress") {
          showError("Artikel ini sedang diambil penulis lain.");
        }
        return true;
      }
      setScrapedSet((prev) => new Set(prev).add(url));
      setItemState((s) => ({
        ...s,
        [url]: { status: "done", articleId: d.articleId },
      }));
      success(`Draft dibuat: "${d.title}"`);
      onScraped();
      return true;
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : "Network error";
      setItemState((s) => ({
        ...s,
        [url]: { status: "error", message: errMsg },
      }));
      showError(`Gagal generate: ${errMsg}`);
      return false;
    }
  }

  /** Sequentially generate every "BARU" item left in the preview.
   * Sequential not parallel because each generate triggers an AI paraphrase
   * call — parallel would hammer the AI provider's rate limit and the source
   * site's connections. Small breather between calls for the same reason.
   * Stops when the user clicks "Stop" (sets bulkAbortRef.current = true). */
  async function handleGenerateAll() {
    const targets = data.items.filter(
      (item) => !scrapedSet.has(item.url) && itemState[item.url]?.status !== "running",
    );
    if (targets.length === 0) {
      showError("Tidak ada artikel baru untuk di-generate.");
      return;
    }
    bulkAbortRef.current = false;
    setBulkRunning(true);
    setBulkProgress({ done: 0, total: targets.length, failed: 0 });
    let done = 0;
    let failed = 0;
    for (const item of targets) {
      if (bulkAbortRef.current) break;
      const ok = await handleGenerate(item.url);
      if (!ok) failed++;
      // Give the upstream site + AI a short rest between requests.
      await new Promise((r) => setTimeout(r, 350));
      done++;
      setBulkProgress({ done, total: targets.length, failed });
    }
    setBulkRunning(false);
    const aborted = bulkAbortRef.current;
    bulkAbortRef.current = false;
    if (aborted) {
      showError(`Dihentikan setelah ${done}/${targets.length} artikel.`);
    } else {
      success(`Selesai: ${done - failed} sukses${failed ? `, ${failed} gagal` : ""}.`);
    }
  }

  const remainingNew = data.items.filter(
    (i) => !scrapedSet.has(i.url) && itemState[i.url]?.status !== "running",
  ).length;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-bold text-txt-primary">
              Preview — {sourceName}
            </h2>
            <p className="text-xs text-txt-secondary">
              {data.total} artikel terdeteksi · {data.newCount} baru ·
              selector: <code className="font-mono">{data.selectorUsed}</code>
            </p>
            <p className="mt-0.5 text-[11px] text-txt-muted">
              Klik <strong>Generate</strong> per artikel atau{" "}
              <strong>Generate Semua</strong> untuk semua sekaligus.
            </p>
            {bulkProgress && (
              <p className="mt-1 text-[11px] font-semibold text-primary">
                Progress: {bulkProgress.done}/{bulkProgress.total}
                {bulkProgress.failed ? ` · ${bulkProgress.failed} gagal` : ""}
                {bulkRunning ? " · sedang berjalan…" : " · selesai"}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {bulkRunning ? (
              <button
                onClick={() => {
                  bulkAbortRef.current = true;
                }}
                className="flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 transition-colors hover:bg-red-100"
                title="Stop setelah artikel yang sedang berjalan selesai"
              >
                Stop
              </button>
            ) : (
              <button
                onClick={handleGenerateAll}
                disabled={remainingNew === 0}
                className="flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-primary-dark disabled:cursor-not-allowed disabled:opacity-40"
                title={
                  remainingNew === 0
                    ? "Tidak ada artikel baru tersisa"
                    : `Generate ${remainingNew} artikel baru sekaligus`
                }
              >
                Generate Semua ({remainingNew})
              </button>
            )}
            <button onClick={onClose} className="btn-ghost p-2">
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-5">
          {data.items.length === 0 ? (
            <div className="py-12 text-center text-txt-muted">
              Tidak ada artikel terdeteksi. Coba isi CSS selector manual.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {data.items.map((item, i) => {
                const isScraped = scrapedSet.has(item.url);
                const state = itemState[item.url];
                const isRunning = state?.status === "running";
                const isDone = state?.status === "done" || isScraped;

                return (
                  <div
                    key={i}
                    className={`group flex flex-col gap-2 rounded-md border p-3 transition-colors ${
                      isDone
                        ? "border-emerald-200 bg-emerald-50/40"
                        : "border-border bg-surface"
                    }`}
                  >
                    <div className="flex gap-3">
                      {item.thumbnail && (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={item.thumbnail}
                          alt=""
                          className="h-16 w-16 flex-shrink-0 rounded-lg object-cover"
                          onError={(e) =>
                            ((e.target as HTMLImageElement).style.display = "none")
                          }
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-sm font-medium text-txt-primary">
                          {item.title}
                        </p>
                        {item.snippet && (
                          <p className="mt-1 line-clamp-2 text-[11px] text-txt-muted">
                            {item.snippet}
                          </p>
                        )}
                        <div className="mt-1 flex items-center gap-1.5">
                          {item.claimedBy ? (
                            <span
                              className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-zinc-500"
                              title={`Terkunci — diambil oleh ${item.claimedBy}`}
                            >
                              <Lock size={10} />
                              {item.claimStatus === "CLAIMED" ? "Sedang diambil" : "Diambil"} {item.claimedBy}
                            </span>
                          ) : isDone ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                              <CheckCircle size={10} /> Sudah jadi draft
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600">
                              ◉ Baru
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Per-card actions */}
                    <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
                      {/^https?:\/\//i.test(item.url) ? (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-txt-secondary hover:text-primary"
                        >
                          Lihat sumber <ExternalLink size={10} />
                        </a>
                      ) : (
                        <span className="text-[11px] text-txt-muted">URL tidak valid</span>
                      )}
                      {isDone && state?.articleId ? (
                        <Link
                          href={`/panel/artikel/${state.articleId}/edit`}
                          target="_blank"
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-emerald-700"
                          title="Buka draft di editor (tab baru)"
                        >
                          <CheckCircle size={11} /> Buka Draft
                          <ExternalLink size={10} className="opacity-70" />
                        </Link>
                      ) : isDone ? (
                        // Already-scraped early-exit: no articleId surfaced.
                        // Send user to the article list filtered to scraper output.
                        <Link
                          href="/panel/artikel?status=DRAFT&origin=scraper"
                          target="_blank"
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-200"
                          title="Buka daftar draft hasil scraper"
                        >
                          <CheckCircle size={11} /> Lihat di list
                        </Link>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleGenerate(item.url)}
                          disabled={isRunning}
                          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed ${
                            isRunning
                              ? "bg-primary/10 text-primary"
                              : "bg-primary text-white hover:bg-primary-dark"
                          }`}
                          title={
                            isRunning
                              ? "Sedang generate..."
                              : "Generate paraphrase jadi draft"
                          }
                        >
                          {isRunning ? (
                            <>
                              <Loader2 size={11} className="animate-spin" />
                              Generate...
                            </>
                          ) : (
                            <>
                              <Sparkles size={11} /> Generate
                            </>
                          )}
                        </button>
                      )}
                    </div>
                    {state?.status === "error" && state.message && (
                      <p className="text-[10px] text-red-600">{state.message}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
