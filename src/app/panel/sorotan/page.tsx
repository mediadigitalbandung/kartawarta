"use client";

/**
 * Sorotan Panel — SUPER_ADMIN | CHIEF_EDITOR | EDITOR
 *
 * Article-centric: browse Sorotan by their SOURCE article. Each article expands
 * to its angle-pages (Kronologi / Analisis / Dampak / …) — click an angle to
 * open its public Sorotan page. Generate Sorotan per article or in batch.
 */

import { useState, useEffect, useCallback, useRef, Suspense } from "react";
import { useSession } from "next-auth/react";
import { redirect, useSearchParams } from "next/navigation";
import {
  Lightbulb,
  Sparkles,
  RefreshCw,
  Loader2,
  Zap,
  Bot,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  Search as SearchIcon,
  Square,
} from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { EDITOR_ROLES } from "@/lib/roles";

interface SorotanItem {
  slug: string;
  angle: string;
  title: string;
}

interface Article {
  id: string;
  title: string;
  slug: string;
  publishedAt: string | null;
  sorotan: SorotanItem[];
}

const ANGLE_LABEL: Record<string, string> = {
  KRONOLOGI: "Kronologi",
  ANALISIS: "Analisis",
  DAMPAK: "Dampak",
  LATAR_BELAKANG: "Latar Belakang",
  PROFIL: "Profil",
  REAKSI: "Reaksi",
  HUKUM: "Hukum",
  EKONOMI: "Ekonomi",
  PROYEKSI: "Proyeksi",
  FAQ: "FAQ",
};

function formatDate(d: string | null) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function SorotanContent() {
  const { data: session, status: sessionStatus } = useSession();
  const searchParams = useSearchParams();
  const userRole = session?.user?.role || "";
  const isEditor = EDITOR_ROLES.includes(userRole);
  const { success: showSuccess, error: showError } = useToast();
  const { confirm } = useConfirm();

  const initialStatusParam = searchParams.get("sorotanStatus");
  const indexStatusParam = searchParams.get("indexStatus");
  const validStatuses = ["all", "complete", "partial", "none"] as const;
  const resolvedInitialStatus =
    initialStatusParam && (validStatuses as readonly string[]).includes(initialStatusParam)
      ? (initialStatusParam as (typeof validStatuses)[number])
      : indexStatusParam === "failed"
      ? "partial"
      : "all";

  const [articles, setArticles] = useState<Article[]>([]);
  const [totalSorotan, setTotalSorotan] = useState(0);
  const [totalArticles, setTotalArticles] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(searchParams.get("search") || "");
  const [debouncedSearch, setDebouncedSearch] = useState(searchParams.get("search") || "");
  const [sorotanStatus, setSorotanStatus] = useState<"all" | "complete" | "partial" | "none">(resolvedInitialStatus);
  const [onlyWithSorotan, setOnlyWithSorotan] = useState(
    searchParams.get("onlyWithSorotan") === "false" ? false : true
  );
  const [scope, setScope] = useState<"all" | "me">("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const [batchGenerating, setBatchGenerating] = useState(false);
  const [singleProcessing, setSingleProcessing] = useState<string | null>(null);
  const [missingCount, setMissingCount] = useState<number>(0);
  const [genAllRunning, setGenAllRunning] = useState(false);
  const [genAllProgress, setGenAllProgress] = useState<{
    initialTotal: number;
    processed: number;
    created: number;
    errors: number;
    remaining: number;
  } | null>(null);
  const stopGenAllRef = useRef(false);

  // Auto-generation settings (sorotan_*) — admin only
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [intervalMin, setIntervalMin] = useState(60);
  const [batchSize, setBatchSize] = useState(5);
  const [savingToggle, setSavingToggle] = useState(false);
  const [savingInterval, setSavingInterval] = useState(false);
  const [savingBatch, setSavingBatch] = useState(false);
  // Auto-generate settings live in SystemSetting, whose API (/api/settings read
  // + write) is SUPER_ADMIN-only. Gate the panel to SA so CHIEF_EDITOR isn't
  // shown controls that 403 on load/save. Editors still generate manually.
  const isAdmin = userRole === "SUPER_ADMIN";

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams({
        page: String(page),
        limit: "15",
        scope,
        sorotanStatus,
        onlyWithSorotan: String(onlyWithSorotan),
      });
      if (debouncedSearch) params.set("search", debouncedSearch);
      const [res, countRes] = await Promise.all([
        fetch(`/api/seo/sorotan-by-article?${params}`),
        fetch("/api/seo/generate-sorotan"),
      ]);
      if (res.ok) {
        const json = await res.json();
        setArticles(json.data?.articles || []);
        setTotalSorotan(json.data?.totalSorotan || 0);
        setTotalArticles(json.data?.pagination?.total || 0);
        setTotalPages(json.data?.pagination?.totalPages || 1);
      }
      if (countRes.ok) {
        const cj = await countRes.json();
        if (typeof cj.data?.missingCount === "number") {
          setMissingCount(cj.data.missingCount);
        }
      }
    } catch {
      /* */
    } finally {
      setLoading(false);
    }
  }, [page, scope, sorotanStatus, onlyWithSorotan, debouncedSearch]);

  const fetchAutoSettings = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch("/api/settings");
      if (!res.ok) return;
      const json = await res.json();
      const data = json.data || {};
      setAutoEnabled(String(data.sorotan_auto_enabled ?? "false") === "true");
      const iv = Number(data.sorotan_interval_minutes ?? "60");
      setIntervalMin([5, 10, 15, 20, 30, 60].includes(iv) ? iv : 60);
      const bs = Math.floor(Number(data.sorotan_batch_size ?? "5"));
      setBatchSize(Number.isFinite(bs) ? Math.min(20, Math.max(0, bs)) : 5);
    } catch {
      /* */
    }
  }, [isAdmin]);

  useEffect(() => {
    if (sessionStatus === "authenticated" && isEditor) {
      fetchData();
    }
  }, [sessionStatus, isEditor, fetchData]);
  useEffect(() => {
    if (sessionStatus === "authenticated" && isAdmin) {
      fetchAutoSettings();
    }
  }, [sessionStatus, isAdmin, fetchAutoSettings]);

  // Debounce the search box → reset to page 1.
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  async function saveSetting(key: string, value: string) {
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, value }),
    });
    const json = await res.json();
    if (!json.success) throw new Error(json.error || "Gagal menyimpan");
  }

  async function handleToggleAuto() {
    try {
      setSavingToggle(true);
      const newValue = !autoEnabled;
      await saveSetting("sorotan_auto_enabled", newValue ? "true" : "false");
      setAutoEnabled(newValue);
      showSuccess(
        newValue
          ? "Auto-generate Sorotan aktif. Cron akan jalan sesuai interval."
          : "Auto-generate dinonaktifkan.",
      );
    } catch (err) {
      showError(err instanceof Error ? err.message : "Gagal menyimpan");
    } finally {
      setSavingToggle(false);
    }
  }

  async function handleSaveInterval(value: number) {
    try {
      setSavingInterval(true);
      await saveSetting("sorotan_interval_minutes", String(value));
      setIntervalMin(value);
      showSuccess(`Interval Sorotan di-set ke ${value} menit.`);
    } catch (err) {
      showError(err instanceof Error ? err.message : "Gagal menyimpan");
    } finally {
      setSavingInterval(false);
    }
  }

  async function handleSaveBatch(value: number) {
    const clamped = Math.min(20, Math.max(0, Math.floor(value)));
    try {
      setSavingBatch(true);
      await saveSetting("sorotan_batch_size", String(clamped));
      setBatchSize(clamped);
      showSuccess(
        clamped === 0
          ? "Batch di-set 0 — generation pause."
          : `Batch Sorotan di-set ${clamped} artikel/run.`,
      );
    } catch (err) {
      showError(err instanceof Error ? err.message : "Gagal menyimpan");
    } finally {
      setSavingBatch(false);
    }
  }

  async function handleBatchGenerate() {
    try {
      setBatchGenerating(true);
      const res = await fetch("/api/seo/generate-sorotan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 5, mode: "missing" }),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || "Gagal");
      if (typeof json.data?.remainingMissing === "number") {
        setMissingCount(json.data.remainingMissing);
      }
      showSuccess(
        `Diproses ${json.data?.targets ?? 0} artikel — ${json.data?.totalCreated ?? 0} sorotan dibuat, ${json.data?.totalErrors ?? 0} error.`,
      );
      fetchData();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Gagal batch generate");
    } finally {
      setBatchGenerating(false);
    }
  }

  async function handleGenerateAllMissing() {
    if (missingCount <= 0) {
      showSuccess("Semua artikel dipublikasi sudah memiliki Sorotan.");
      return;
    }
    const ok = await confirm({
      title: "Generate All Sorotan",
      message: `Akan memproses ${missingCount.toLocaleString("id-ID")} artikel yang belum punya Sorotan secara bertahap (5 artikel/batch, 10 sudut per artikel). Proses bisa dihentikan kapan saja. Lanjutkan?`,
      variant: "warning",
    });
    if (!ok) return;

    stopGenAllRef.current = false;
    setGenAllRunning(true);
    const initialTotal = missingCount;
    let processed = 0;
    let created = 0;
    let errors = 0;
    let remaining = missingCount;
    let stagnantBatches = 0;

    setGenAllProgress({ initialTotal, processed, created, errors, remaining });

    try {
      while (!stopGenAllRef.current && remaining > 0) {
        const res = await fetch("/api/seo/generate-sorotan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ limit: 5, mode: "missing" }),
        });
        const json = await res.json();
        if (!json.success) {
          throw new Error(json.error || "Batch gagal diproses");
        }
        const d = json.data || {};
        const targets = Number(d.targets ?? 0);
        const batchCreated = Number(d.totalCreated ?? 0);
        const batchErrors = Number(d.totalErrors ?? 0);
        const nextRemaining =
          typeof d.remainingMissing === "number" ? d.remainingMissing : Math.max(0, remaining - targets);

        processed += targets;
        created += batchCreated;
        errors += batchErrors;
        remaining = nextRemaining;
        setMissingCount(nextRemaining);
        setGenAllProgress({ initialTotal, processed, created, errors, remaining });

        if (targets === 0 || batchCreated === 0) {
          stagnantBatches++;
          if (stagnantBatches >= 2) {
            showError("Dihentikan otomatis karena 2 batch berturut-turut tidak membuat Sorotan baru.");
            break;
          }
        } else {
          stagnantBatches = 0;
        }
      }

      if (stopGenAllRef.current) {
        showSuccess(`Dihentikan — ${processed} artikel diproses, ${created} Sorotan dibuat, sisa ${remaining}.`);
      } else if (remaining === 0) {
        showSuccess(`Selesai! Semua artikel kini punya Sorotan (${created} dibuat, ${errors} error).`);
      }
      fetchData();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Gagal Generate All Sorotan");
    } finally {
      setGenAllRunning(false);
    }
  }

  async function handleSingle(articleId: string) {
    try {
      setSingleProcessing(articleId);
      const res = await fetch("/api/seo/generate-sorotan-single", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ articleId }),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || "Gagal");
      showSuccess(
        `${json.data?.created ?? 0} angle dibuat, ${json.data?.skipped ?? 0} di-skip, ${(json.data?.errors || []).length} error.`,
      );
      setExpandedId(articleId); // reveal the freshly created sorotan
      fetchData();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Gagal generate");
    } finally {
      setSingleProcessing(null);
    }
  }

  if (sessionStatus === "loading") {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (session && !isEditor) {
    redirect("/panel/dashboard");
  }

  return (
    <div>
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Lightbulb size={24} className="text-primary" />
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-on-surface tracking-tight">
              Sorotan
            </h1>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-txt-secondary">
            Halaman SEO tambahan per artikel (Kronologi / Analisis / Dampak /
            dst.). Pilih artikel sumber, lalu klik salah satu sudut pandang untuk
            membuka halaman Sorotan-nya. Setiap halaman menutup dengan tombol
            &quot;Lanjut Baca Artikel Lengkap&quot; yang mengarahkan pembaca ke
            artikel utama.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href="/sorotan"
            target="_blank"
            rel="noopener noreferrer"
            className="btn-ghost flex items-center gap-2 px-3 py-2.5 text-sm"
            title="Buka halaman publik Sorotan di tab baru"
          >
            <ExternalLink size={14} /> Lihat Halaman Publik
          </a>
          <button
            onClick={fetchData}
            className="btn-ghost flex items-center gap-2 px-3 py-2.5 text-sm"
          >
            <RefreshCw size={14} /> Refresh
          </button>
          <button
            onClick={handleBatchGenerate}
            disabled={batchGenerating || genAllRunning || missingCount === 0}
            className="btn-ghost flex items-center gap-2 rounded-md border border-border px-3.5 py-2.5 text-sm font-medium disabled:opacity-50"
          >
            {batchGenerating ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Zap size={14} />
            )}
            Generate Batch (5)
          </button>
          {genAllRunning ? (
            <button
              onClick={() => {
                stopGenAllRef.current = true;
              }}
              className="flex items-center gap-2 rounded-md bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-700"
            >
              <Square size={14} />
              Hentikan
            </button>
          ) : (
            <button
              onClick={handleGenerateAllMissing}
              disabled={batchGenerating || missingCount === 0}
              className="btn-primary flex items-center gap-2 rounded-md px-4 py-2.5 text-sm font-semibold disabled:opacity-50"
              title="Generate Sorotan (10 sudut) untuk semua artikel dipublikasi yang belum punya Sorotan"
            >
              <Sparkles size={14} />
              Generate All ({missingCount.toLocaleString("id-ID")})
            </button>
          )}
        </div>
      </div>

      {/* Tabs: Semua vs Sorotan Saya */}
      <div className="mb-5 flex gap-1 overflow-x-auto border-b border-border">
        {(
          [
            { key: "all", label: "Semua Sorotan" },
            { key: "me", label: "Sorotan Saya" },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            onClick={() => {
              setScope(t.key);
              setPage(1);
              setExpandedId(null);
            }}
            className={`whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
              scope === t.key
                ? "border-primary text-primary"
                : "border-transparent text-txt-secondary hover:text-txt-primary"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Live progress bar for Generate All */}
      {genAllProgress && (genAllRunning || genAllProgress.remaining > 0 || genAllProgress.created > 0) && (
        <div className="mb-6 rounded-none border border-primary/30 bg-primary-light/30 p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="flex items-center gap-2 font-semibold text-primary">
              {genAllRunning && <Loader2 size={14} className="animate-spin" />}
              {genAllRunning
                ? "Sedang generate semua artikel yang belum punya Sorotan..."
                : genAllProgress.remaining === 0
                  ? "Selesai — semua artikel sudah memiliki Sorotan"
                  : "Proses Generate All berhenti"}
            </span>
            <span className="text-xs font-medium text-txt-secondary">
              Diproses: <strong>{genAllProgress.processed}</strong> • Sorotan dibuat:{" "}
              <strong>{genAllProgress.created}</strong> • Error:{" "}
              <strong>{genAllProgress.errors}</strong> • Sisa:{" "}
              <strong>{genAllProgress.remaining}</strong>
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-white/80">
            <div
              className="h-full rounded-full bg-primary transition-all duration-300"
              style={{
                width: `${
                  genAllProgress.initialTotal > 0
                    ? Math.min(
                        100,
                        Math.round(
                          ((genAllProgress.initialTotal - genAllProgress.remaining) /
                            genAllProgress.initialTotal) *
                            100,
                        ),
                      )
                    : 100
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Summary */}
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:max-w-2xl">
        <div className="rounded-none border border-border border-t-2 border-t-primary bg-surface-container-lowest p-4">
          <p className="text-xs text-txt-secondary">Total Halaman Sorotan</p>
          <p className="mt-1 text-2xl font-extrabold text-txt-primary">
            {totalSorotan.toLocaleString("id-ID")}
          </p>
        </div>
        <div className="rounded-none border border-border border-t-2 border-t-primary bg-surface-container-lowest p-4">
          <p className="text-xs text-txt-secondary">
            {onlyWithSorotan ? "Artikel ber-Sorotan" : "Artikel Dipublikasi"}
          </p>
          <p className="mt-1 text-2xl font-extrabold text-primary">
            {totalArticles.toLocaleString("id-ID")}
          </p>
        </div>
        <div className="col-span-2 sm:col-span-1 rounded-none border border-border border-t-2 border-t-primary bg-surface-container-lowest p-4">
          <p className="text-xs text-txt-secondary">Belum Ber-Sorotan</p>
          <p
            className={`mt-1 text-2xl font-extrabold ${
              missingCount > 0 ? "text-amber-600" : "text-emerald-600"
            }`}
          >
            {missingCount.toLocaleString("id-ID")}
          </p>
        </div>
      </div>

      {/* Auto-generation panel — admin only */}
      {isAdmin && (
        <div className="mb-6 rounded-none border border-border border-t-2 border-t-primary bg-surface-container-lowest p-5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary-light">
                <Bot size={18} className="text-primary" />
              </div>
              <div>
                <h2 className="text-base font-bold text-txt-primary">
                  Auto Generate Sorotan
                </h2>
                <p className="text-xs text-txt-secondary">
                  {autoEnabled
                    ? batchSize === 0
                      ? `Aktif tapi batch = 0 (pause). Cron tetap dipanggil tiap ${intervalMin} menit.`
                      : `Cron akan generate ${batchSize} artikel setiap ${intervalMin} menit.`
                    : "Nonaktif — Sorotan hanya dibuat manual via tombol di atas."}
                </p>
              </div>
            </div>
            <button
              onClick={handleToggleAuto}
              disabled={savingToggle}
              className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors disabled:opacity-50 ${
                autoEnabled ? "bg-primary" : "bg-surface-tertiary"
              }`}
              aria-label="Toggle auto-sorotan"
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                  autoEnabled ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </button>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 border-t border-border pt-5 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-txt-secondary">
                Interval Generate
              </label>
              <select
                value={intervalMin}
                onChange={(e) => handleSaveInterval(Number(e.target.value))}
                disabled={savingInterval}
                className="input w-full px-3 py-2 text-sm disabled:opacity-50"
              >
                <option value={5}>Setiap 5 menit</option>
                <option value={10}>Setiap 10 menit</option>
                <option value={15}>Setiap 15 menit</option>
                <option value={20}>Setiap 20 menit</option>
                <option value={30}>Setiap 30 menit</option>
                <option value={60}>Setiap 1 jam</option>
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-txt-secondary">
                Jumlah Artikel per Run
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={20}
                  step={1}
                  value={batchSize}
                  onChange={(e) =>
                    setBatchSize(
                      Math.min(20, Math.max(0, Math.floor(Number(e.target.value) || 0))),
                    )
                  }
                  onBlur={(e) => handleSaveBatch(Math.floor(Number(e.target.value) || 0))}
                  disabled={savingBatch}
                  className="input w-24 px-3 py-2 text-sm disabled:opacity-50"
                />
                <span className="text-xs text-txt-secondary">artikel (0–20)</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Search + filter */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <SearchIcon
            size={16}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-txt-muted"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari artikel sumber..."
            className="input w-full pl-9"
            aria-label="Cari artikel"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1 rounded-full bg-surface-tertiary p-1 text-xs font-medium">
          <button
            onClick={() => { setSorotanStatus("all"); setOnlyWithSorotan(false); setPage(1); }}
            className={`rounded-full px-3 py-1.5 transition-colors ${
              sorotanStatus === "all" ? "bg-primary text-white shadow-sm" : "text-txt-secondary hover:text-txt-primary"
            }`}
          >
            Semua Artikel
          </button>
          <button
            onClick={() => { setSorotanStatus("complete"); setOnlyWithSorotan(true); setPage(1); }}
            className={`rounded-full px-3 py-1.5 transition-colors ${
              sorotanStatus === "complete" ? "bg-emerald-600 text-white shadow-sm" : "text-txt-secondary hover:text-txt-primary"
            }`}
          >
            Lengkap (10/10)
          </button>
          <button
            onClick={() => { setSorotanStatus("partial"); setOnlyWithSorotan(true); setPage(1); }}
            className={`rounded-full px-3 py-1.5 transition-colors ${
              sorotanStatus === "partial" ? "bg-amber-600 text-white shadow-sm" : "text-txt-secondary hover:text-txt-primary"
            }`}
          >
            Sebagian (1-9/10)
          </button>
          <button
            onClick={() => { setSorotanStatus("none"); setOnlyWithSorotan(false); setPage(1); }}
            className={`rounded-full px-3 py-1.5 transition-colors ${
              sorotanStatus === "none" ? "bg-rose-600 text-white shadow-sm" : "text-txt-secondary hover:text-txt-primary"
            }`}
          >
            Belum Ada (0/10)
          </button>
        </div>
      </div>

      {/* Article list — article-centric, expandable to its sorotan pages */}
      {loading ? (
        <div className="py-16 text-center">
          <Loader2 size={24} className="mx-auto animate-spin text-primary" />
        </div>
      ) : articles.length === 0 ? (
        <div className="rounded-none border border-border bg-surface-container-lowest py-16 text-center">
          <p className="text-sm text-txt-secondary">
            {onlyWithSorotan
              ? "Belum ada artikel yang punya Sorotan. Klik “Generate Batch” atau pilih “Semua artikel” untuk membuat."
              : "Belum ada artikel dipublikasi."}
          </p>
        </div>
      ) : (
        <>
          <div className="space-y-2">
            {articles.map((a) => {
              const expanded = expandedId === a.id;
              return (
                <div
                  key={a.id}
                  className="overflow-hidden rounded-lg border border-border bg-surface"
                >
                  <div className="flex items-center gap-2 px-3 py-3 sm:px-4">
                    <button
                      onClick={() => setExpandedId(expanded ? null : a.id)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      aria-expanded={expanded}
                    >
                      <span className="text-txt-muted shrink-0">
                        {expanded ? (
                          <ChevronDown size={16} />
                        ) : (
                          <ChevronRight size={16} />
                        )}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-txt-primary">
                          {a.title}
                        </span>
                        <span className="block truncate text-[11px] text-txt-muted">
                          /{a.slug} · {formatDate(a.publishedAt)} ·{" "}
                          <span
                            className={
                              a.sorotan.length
                                ? "font-semibold text-primary"
                                : "text-txt-muted"
                            }
                          >
                            {a.sorotan.length} sorotan
                          </span>
                        </span>
                      </span>
                    </button>
                    <button
                      onClick={() => handleSingle(a.id)}
                      disabled={singleProcessing === a.id}
                      className="btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                      title="Buat / lengkapi Sorotan untuk artikel ini"
                    >
                      {singleProcessing === a.id ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Sparkles size={12} />
                      )}
                      Generate
                    </button>
                  </div>

                  {expanded && (
                    <div className="border-t border-border bg-surface-secondary/40 px-4 py-3">
                      {a.sorotan.length === 0 ? (
                        <p className="text-xs text-txt-muted">
                          Belum ada Sorotan untuk artikel ini. Klik{" "}
                          <strong>Generate</strong> untuk membuatnya.
                        </p>
                      ) : (
                        <>
                          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-txt-secondary">
                            Pilih sudut pandang ({a.sorotan.length})
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {a.sorotan.map((s) => (
                              <a
                                key={s.slug}
                                href={`/sorotan/${s.slug}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={s.title}
                                className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary-light/50 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary-light"
                              >
                                {ANGLE_LABEL[s.angle] ?? s.angle}
                                <ExternalLink size={11} className="opacity-70" />
                              </a>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Pagination (server-side) */}
          {totalPages > 1 && (
            <div className="mt-4 flex items-center justify-center gap-2 text-sm">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                className="btn-ghost rounded-lg px-3 py-1.5 disabled:opacity-30"
              >
                Prev
              </button>
              <span className="px-2 font-semibold text-txt-primary">
                {page} / {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="btn-ghost rounded-lg px-3 py-1.5 disabled:opacity-30"
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default function SorotanPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[40vh] items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        </div>
      }
    >
      <SorotanContent />
    </Suspense>
  );
}
