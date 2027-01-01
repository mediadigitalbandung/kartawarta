"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  Plus,
  Search,
  Music2,
  Video,
  ImageIcon,
  Clock,
  Send,
  AlertCircle,
  Inbox,
  Sparkles,
  X,
  Loader2,
  Scissors,
  ExternalLink,
  Upload,
  Trash2,
} from "lucide-react";

interface SlotPreview {
  id: string;
  kind: "IMAGE" | "VIDEO";
  url: string;
  order: number;
}

interface TiktokContent {
  id: string;
  title: string;
  caption: string | null;
  hashtags: string;
  status: string;
  aspectRatio: string;
  scheduledAt: string | null;
  publishedAt: string | null;
  outputUrl: string | null;
  thumbnailUrl: string | null;
  account: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
  } | null;
  slots: SlotPreview[];
  _count: { slots: number };
  updatedAt: string;
  createdAt: string;
}

const STATUS_LABEL: Record<string, string> = {
  DRAFT: "Draft",
  READY: "Siap",
  RENDERING: "Render",
  RENDER_FAILED: "Render Gagal",
  SCHEDULED: "Dijadwalkan",
  PUBLISHING: "Posting",
  PUBLISHED: "Tayang",
  PUBLISH_FAILED: "Posting Gagal",
  ARCHIVED: "Diarsip",
};

const STATUS_COLOR: Record<string, string> = {
  DRAFT: "bg-surface-tertiary text-txt-secondary",
  READY: "bg-blue-50 text-blue-600",
  RENDERING: "bg-purple-50 text-purple-600",
  RENDER_FAILED: "bg-red-50 text-red-600",
  SCHEDULED: "bg-yellow-50 text-yellow-700",
  PUBLISHING: "bg-purple-50 text-purple-600",
  PUBLISHED: "bg-primary-light text-primary",
  PUBLISH_FAILED: "bg-red-50 text-red-600",
  ARCHIVED: "bg-surface-tertiary text-txt-muted",
};

function formatRelative(iso: string): string {
  const then = new Date(iso).getTime();
  const diffMs = Date.now() - then;
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return "baru saja";
  if (min < 60) return `${min} menit lalu`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} jam lalu`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} hari lalu`;
  return new Date(iso).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}

export default function TiktokListPage() {
  const { data: session } = useSession();
  const [contents, setContents] = useState<TiktokContent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [search, setSearch] = useState("");
  const [ytOpen, setYtOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deletingIds, setDeletingIds] = useState<string[]>([]);

  const fetchContents = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams();
      if (statusFilter) params.set("status", statusFilter);
      if (search.trim()) params.set("search", search.trim());
      const res = await fetch(`/api/tiktok/contents?${params}`);
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || "Gagal memuat konten");
      }
      const json = await res.json();
      setContents(json.data?.contents || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memuat konten");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  useEffect(() => {
    fetchContents();
  }, [fetchContents]);

  const toggleSelectContent = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleDeleteOne = async (e: React.MouseEvent, item: TiktokContent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm(`Hapus permanen "${item.title}" beserta file videonya?`)) return;
    setError(null);
    setDeletingIds((prev) => [...prev, item.id]);
    try {
      const res = await fetch(`/api/tiktok/contents/${item.id}`, { method: "DELETE" });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.success) throw new Error(j?.error || "Gagal menghapus konten");
      setContents((prev) => prev.filter((c) => c.id !== item.id));
      setSelectedIds((prev) => prev.filter((x) => x !== item.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menghapus konten");
    } finally {
      setDeletingIds((prev) => prev.filter((x) => x !== item.id));
    }
  };

  const handleDeleteSelected = async () => {
    if (selectedIds.length === 0) return;
    if (!confirm(`Hapus permanen ${selectedIds.length} konten terpilih beserta file videonya?`)) return;
    setError(null);
    const targets = [...selectedIds];
    setDeletingIds(targets);
    const failed: string[] = [];
    try {
      await Promise.all(
        targets.map(async (id) => {
          const res = await fetch(`/api/tiktok/contents/${id}`, { method: "DELETE" });
          if (!res.ok) failed.push(id);
        }),
      );
      const removed = new Set(targets.filter((id) => !failed.includes(id)));
      setContents((prev) => prev.filter((c) => !removed.has(c.id)));
      setSelectedIds(failed);
      if (failed.length > 0) {
        setError(`${failed.length} konten gagal dihapus. Coba ulangi.`);
      }
    } finally {
      setDeletingIds([]);
    }
  };

  const userRole = session?.user?.role || "";
  const canManage = ["SUPER_ADMIN", "EDITOR"].includes(userRole);

  if (!canManage && !loading) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-5 text-red-700">
        Anda tidak memiliki izin untuk mengelola konten TikTok.
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl sm:text-3xl font-bold text-txt-primary">
            <Video size={24} className="text-primary" />
            TikTok Konten
          </h1>
          <p className="text-sm text-txt-secondary">
            Otomasi & jadwal konten TikTok — upload media, atur caption, lalu export atau auto-post.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/panel/tiktok/akun" className="btn-secondary text-sm">
            Kelola Akun
          </Link>
          <button
            type="button"
            onClick={() => setYtOpen(true)}
            className="btn-secondary flex items-center gap-1.5 text-sm"
          >
            <Scissors size={15} className="text-red-600" />
            Clipper Video / Link
          </button>
          <Link href="/panel/tiktok/baru?mode=article" className="btn-primary flex items-center gap-1.5 text-sm">
            <Sparkles size={14} />
            Buat dari Artikel
          </Link>
          <Link href="/panel/tiktok/baru?mode=manual" className="btn-secondary flex items-center gap-1.5 text-sm">
            <Plus size={14} />
            Manual
          </Link>
        </div>
      </div>

      {/* Filters */}
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <div className="relative max-w-xs flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-txt-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari judul / caption..."
            className="input pl-9"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="input max-w-[180px] text-sm"
        >
          <option value="">Semua Status</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        {contents.length > 0 && (
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() =>
                setSelectedIds(selectedIds.length === contents.length ? [] : contents.map((c) => c.id))
              }
              className="btn-ghost px-2.5 py-1.5 text-xs"
            >
              {selectedIds.length === contents.length ? "Batal pilih semua" : "Pilih semua"}
            </button>
            {selectedIds.length > 0 && (
              <button
                type="button"
                onClick={handleDeleteSelected}
                disabled={deletingIds.length > 0}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
              >
                {deletingIds.length > 0 ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                Hapus Terpilih ({selectedIds.length})
              </button>
            )}
          </div>
        )}
      </div>

      {/* Phase warning banner */}
      <div className="mb-5 flex items-start gap-3 rounded-lg border border-yellow-200 bg-yellow-50 p-4">
        <AlertCircle size={18} className="mt-0.5 shrink-0 text-yellow-700" />
        <div className="text-sm text-yellow-800">
          <p className="font-semibold">Fase 1 — Workflow Manual</p>
          <p className="mt-0.5 text-yellow-700">
            Saat ini konten dapat diatur (slot media, caption, hashtag, BGM). Render otomatis (Hyperframes)
            dan posting langsung ke TikTok belum aktif — gunakan tombol <strong>Export</strong> untuk dapatkan
            paket media + caption final, lalu post manual via TikTok app/CapCut.
          </p>
        </div>
      </div>

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
          <button onClick={fetchContents} className="ml-3 font-semibold underline">
            Coba lagi
          </button>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="h-48 animate-pulse rounded-lg border border-border bg-surface"
            />
          ))}
        </div>
      ) : contents.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface p-10 text-center">
          <Inbox size={36} className="mx-auto text-border" />
          <p className="mt-3 text-base text-txt-secondary">Belum ada konten TikTok.</p>
          <Link
            href="/panel/tiktok/baru"
            className="btn-primary mt-4 inline-flex items-center gap-1.5 text-sm"
          >
            <Sparkles size={14} />
            Buat konten pertama
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {contents.map((c) => {
            const cover = c.thumbnailUrl || c.slots[0]?.url || null;
            const slotImg = c.slots.filter((s) => s.kind === "IMAGE").length;
            const slotVid = c.slots.filter((s) => s.kind === "VIDEO").length;
            const isSelected = selectedIds.includes(c.id);
            const isDeleting = deletingIds.includes(c.id);
            return (
              <Link
                key={c.id}
                href={`/panel/tiktok/${c.id}`}
                className={`group flex flex-col overflow-hidden rounded-lg border bg-white shadow-[0_1px_2px_rgba(20,22,24,0.03)] transition-all hover:shadow-lg ${
                  isSelected ? "border-red-400 ring-2 ring-red-200" : "border-stone-200/80"
                } ${isDeleting ? "opacity-50 pointer-events-none" : ""}`}
              >
                <div className="relative aspect-[9/16] max-h-72 bg-surface-secondary">
                  {cover ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={cover}
                      alt={c.title}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center">
                      <Video size={36} className="text-border" />
                    </div>
                  )}
                  <div className="absolute left-2 top-2 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        toggleSelectContent(c.id);
                      }}
                      role="checkbox"
                      aria-checked={isSelected}
                      title="Pilih untuk hapus massal"
                      className={`flex h-6 w-6 items-center justify-center rounded border text-[11px] font-bold backdrop-blur-sm transition ${
                        isSelected
                          ? "border-red-500 bg-red-600 text-white"
                          : "border-white/80 bg-black/50 text-transparent hover:bg-black/75"
                      }`}
                    >
                      ✓
                    </button>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteOne(e, c)}
                      disabled={isDeleting}
                      title="Hapus konten & file video"
                      className="flex h-6 w-6 items-center justify-center rounded bg-red-600/90 text-white shadow-sm backdrop-blur-sm transition hover:bg-red-700 disabled:opacity-50"
                    >
                      {isDeleting ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                    </button>
                  </div>
                  <span
                    className={`absolute right-2 top-2 rounded-full px-2.5 py-0.5 text-[10px] font-bold ${STATUS_COLOR[c.status] || STATUS_COLOR.DRAFT}`}
                  >
                    {STATUS_LABEL[c.status] || c.status}
                  </span>
                  {c._count.slots > 1 && (
                    <span className="absolute bottom-2 left-2 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-white">
                      {c._count.slots} slot
                    </span>
                  )}
                </div>
                <div className="flex flex-1 flex-col p-3">
                  <p className="line-clamp-2 text-sm font-semibold text-txt-primary group-hover:text-primary">
                    {c.title}
                  </p>
                  {c.caption && (
                    <p className="mt-1 line-clamp-2 text-xs text-txt-secondary">{c.caption}</p>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-txt-muted">
                    {c.account ? (
                      <span className="font-semibold text-primary">@{c.account.username}</span>
                    ) : (
                      <span className="italic text-txt-muted">akun belum dipilih</span>
                    )}
                    {slotImg > 0 && (
                      <span className="flex items-center gap-1">
                        <ImageIcon size={11} /> {slotImg}
                      </span>
                    )}
                    {slotVid > 0 && (
                      <span className="flex items-center gap-1">
                        <Video size={11} /> {slotVid}
                      </span>
                    )}
                    {c.scheduledAt && (
                      <span className="flex items-center gap-1">
                        <Clock size={11} /> {new Date(c.scheduledAt).toLocaleString("id-ID")}
                      </span>
                    )}
                  </div>
                  <div className="mt-auto flex items-center justify-between pt-3 text-[10px] text-txt-muted">
                    <span>{formatRelative(c.updatedAt)}</span>
                    {c.outputUrl && (
                      <span className="flex items-center gap-1 text-primary">
                        <Send size={10} /> render siap
                      </span>
                    )}
                    {c.hashtags && (
                      <span className="flex items-center gap-1">
                        <Music2 size={10} className="text-txt-muted" />
                        {c.hashtags.split(",").length} tag
                      </span>
                    )}
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}

      <YoutubeImportModal open={ytOpen} onClose={() => setYtOpen(false)} onDone={fetchContents} />
    </div>
  );
}

interface YtJobStatus {
  status: string;
  stage: string | null;
  progress: number;
  errorMessage?: string | null;
  resultContentIds: string[];
  clipCount?: number;
  contents: Array<{ id: string; title: string; status: string; slots: number }>;
}

const YT_STAGE_LABEL: Record<string, string> = {
  DOWNLOADING: "Mengunduh video",
  TRANSCRIBING: "Transkripsi audio",
  SELECTING: "AI memilih potongan",
  CUTTING: "Memotong klip",
  CREATING_CONTENTS: "Membuat draft konten",
};

function YoutubeImportModal({
  open,
  onClose,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [sourceTab, setSourceTab] = useState<"UPLOAD" | "URL">("UPLOAD");
  const [url, setUrl] = useState("");
  const [uploadedFiles, setUploadedFiles] = useState<
    Array<{ url: string; name: string; kind: "VIDEO" | "IMAGE"; sizeMb: number; selected: boolean }>
  >([]);
  const [uploadProgressText, setUploadProgressText] = useState("");
  const [photoDurationSec, setPhotoDurationSec] = useState(4);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [mode, setMode] = useState<"DIRECT" | "INHOUSE">("DIRECT");
  const [autoSplit, setAutoSplit] = useState(true);
  const [burnCaptions, setBurnCaptions] = useState(true);
  const [frameStyle, setFrameStyle] = useState<"NEWS_FRAME" | "FULL_VERTICAL">("NEWS_FRAME");
  const [startSec, setStartSec] = useState(0);
  const [targetLength, setTargetLength] = useState(48);
  const [clips, setClips] = useState(5);
  const [headline, setHeadline] = useState("");
  const [introScript, setIntroScript] = useState("");
  const [closingScript, setClosingScript] = useState("");
  const [voVoice, setVoVoice] = useState<"kore" | "iapetus" | "aoede" | "charon" | "fenrir" | "puck">("kore");
  const [bgmUrl, setBgmUrl] = useState<string | null>(null);
  const [bgmName, setBgmName] = useState("");
  const [bgmVolume, setBgmVolume] = useState(22);
  const [uploadingBgm, setUploadingBgm] = useState(false);
  const [caption, setCaption] = useState("");
  const [hashtags, setHashtags] = useState("");
  const [aiBrief, setAiBrief] = useState("");
  const [generatingDraft, setGeneratingDraft] = useState(false);
  const [aiDraftInfo, setAiDraftInfo] = useState("");
  const [aiError, setAiError] = useState("");
  const [aiAnalysis, setAiAnalysis] = useState<{
    summary: string;
    purpose: string;
    targetAudience: string;
    recommendedTone: string;
    keyPoints: string[];
    usedVision: boolean;
    usedTranscript: boolean;
    inspectedFrames: number;
    analyzedVideos: number;
    analyzedPhotos: number;
  } | null>(null);
  const [categoryLabel, setCategoryLabel] = useState("BERITA VIDEO");
  const [sourceCredit, setSourceCredit] = useState("");
  const [rightsBasis, setRightsBasis] = useState("");
  const [deepgramReady, setDeepgramReady] = useState<boolean | null>(null);
  const [groqReady, setGroqReady] = useState<boolean | null>(null);
  const [omniReady, setOmniReady] = useState<boolean | null>(null);
  const [sttReady, setSttReady] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<YtJobStatus | null>(null);

  useEffect(() => {
    if (!open) return;
    fetch("/api/tiktok/youtube/status")
      .then((r) => r.json())
      .then((j) => {
        if (j?.success) {
          const dg = Boolean(j.data?.deepgramConfigured);
          const gq = Boolean(j.data?.groqConfigured);
          const om = Boolean(j.data?.omnirouteConfigured);
          const ready = Boolean(j.data?.sttReady ?? (dg || gq || om));
          setDeepgramReady(dg);
          setGroqReady(gq);
          setOmniReady(om);
          setSttReady(ready);
          if (ready) setMode("INHOUSE");
        }
      })
      .catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!jobId) return;
    let active = true;
    const poll = async () => {
      try {
        const res = await fetch(`/api/tiktok/youtube/jobs/${jobId}`);
        const j = await res.json();
        if (active && res.ok && j.success) {
          setJob(j.data as YtJobStatus);
          if (j.data.status === "SUCCEEDED" || j.data.status === "FAILED") {
            onDone();
            return true;
          }
        }
      } catch {
        /* keep polling */
      }
      return false;
    };
    const id = setInterval(async () => {
      if (await poll()) clearInterval(id);
    }, 3500);
    poll();
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [jobId, onDone]);

  if (!open) return null;

  const detectedLabel = (() => {
    const u = url.toLowerCase();
    if (!u.trim()) return "";
    if (u.includes("youtube.com/shorts")) return "YouTube Shorts";
    if (u.includes("youtube.com") || u.includes("youtu.be")) return "YouTube";
    if (u.includes("tiktok.com")) return "TikTok";
    if (u.includes("instagram.com")) return "Instagram";
    if (u.includes("facebook.com") || u.includes("fb.watch")) return "Facebook Video";
    if (u.includes("x.com") || u.includes("twitter.com")) return "X / Twitter";
    if (u.includes("vimeo.com")) return "Vimeo";
    if (/\.(mp4|webm|mov)/.test(u)) return "MP4 Langsung";
    return "Link Video Web";
  })();

  const selectedFiles = uploadedFiles.filter((f) => f.selected);
  const isMontageUpload =
    sourceTab === "UPLOAD" &&
    (selectedFiles.length > 1 ||
      (selectedFiles.length === 1 && selectedFiles[0].kind === "IMAGE"));
  const hasPhotoUpload =
    sourceTab === "UPLOAD" && selectedFiles.some((f) => f.kind === "IMAGE");

  const handleFilesUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError("");
    const incoming = Array.from(fileList);
    if (uploadedFiles.length + incoming.length > 50) {
      setError("Maksimal 50 foto/video per batch upload.");
      return;
    }
    setUploadingFile(true);
    try {
      const added: Array<{ url: string; name: string; kind: "VIDEO" | "IMAGE"; sizeMb: number; selected: boolean }> = [];
      for (let i = 0; i < incoming.length; i++) {
        const file = incoming[i];
        setUploadProgressText(`Mengunggah ${i + 1} / ${incoming.length}: ${file.name}`);
        const isImg = /^image\//i.test(file.type) || /\.(jpe?g|png|webp)$/i.test(file.name);
        if (isImg && file.size > 8 * 1024 * 1024) {
          throw new Error(`Foto "${file.name}" melebihi batas 8MB.`);
        }
        if (!isImg && file.size > 100 * 1024 * 1024) {
          throw new Error(`Video "${file.name}" melebihi batas 100MB.`);
        }
        const fd = new FormData();
        fd.append("file", file);
        fd.append("target", "slot");
        const res = await fetch("/api/tiktok/upload", { method: "POST", body: fd });
        const j = await res.json();
        if (!res.ok || !j.success) throw new Error(j.error || `Gagal upload ${file.name}`);
        added.push({
          url: j.data.url,
          name: file.name,
          kind: j.data.kind === "IMAGE" || isImg ? "IMAGE" : "VIDEO",
          sizeMb: Math.round((file.size / (1024 * 1024)) * 10) / 10,
          selected: true,
        });
      }
      setUploadedFiles((prev) => [...prev, ...added]);
      if (!headline.trim() && added[0]?.name) {
        const base = added[0].name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
        const isGenericCamName = /^(whatsapp\s+(video|image)|img|vid|dsc|pxl|mov|mvi)\b/i.test(base);
        if (base && !isGenericCamName) setHeadline(base.slice(0, 120));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal upload file media");
    } finally {
      setUploadingFile(false);
      setUploadProgressText("");
    }
  };

  const toggleSelected = (idx: number) => {
    setUploadedFiles((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, selected: !item.selected } : item)),
    );
  };

  const setAllSelected = (val: boolean) => {
    setUploadedFiles((prev) => prev.map((item) => ({ ...item, selected: val })));
  };

  const moveUploaded = (idx: number, dir: -1 | 1) => {
    setUploadedFiles((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const removeUploaded = (idx: number) => {
    setUploadedFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleBgmUpload = async (file: File | null) => {
    if (!file) return;
    setError("");
    if (file.size > 25 * 1024 * 1024) {
      setError("Ukuran backsong maksimal 25MB.");
      return;
    }
    setUploadingBgm(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("target", "bgm");
      const res = await fetch("/api/tiktok/upload", { method: "POST", body: fd });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.success) throw new Error(j?.error || "Gagal upload backsong");
      setBgmUrl(j.data.url);
      setBgmName(file.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal upload backsong");
    } finally {
      setUploadingBgm(false);
    }
  };

  const handleGenerateAiDraft = async () => {
    setError("");
    setAiError("");
    setAiDraftInfo("");
    setAiAnalysis(null);

    const isGenericHeadline = /^(whatsapp\s+(video|image)|img|vid|dsc|pxl|mov|mvi)\b/i.test(
      headline.trim(),
    );
    const effectiveBrief =
      aiBrief.trim() || (!isGenericHeadline ? headline.trim() : "") || undefined;
    const hasUploadSelection = sourceTab === "UPLOAD" && selectedFiles.length > 0;
    const hasSourceUrl = sourceTab === "URL" && Boolean(url.trim());
    if (!effectiveBrief && !hasUploadSelection && !hasSourceUrl) {
      setAiError("Unggah & centang foto/video atau isi catatan topik singkat terlebih dahulu.");
      return;
    }

    setGeneratingDraft(true);
    try {
      const firstVideo =
        sourceTab === "UPLOAD"
          ? selectedFiles.find((f) => f.kind === "VIDEO")?.url
          : undefined;
      const res = await fetch("/api/tiktok/clip-ai-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brief: effectiveBrief,
          fileNames: selectedFiles.map((f) => f.name),
          selectedMedia:
            sourceTab === "UPLOAD"
              ? selectedFiles.map((f) => ({ url: f.url, kind: f.kind, name: f.name }))
              : undefined,
          sourceUrl: sourceTab === "URL" ? url.trim() || undefined : undefined,
          localVideoUrl: firstVideo,
          categoryHint: categoryLabel.trim() || undefined,
          sourceCredit: sourceCredit.trim() || undefined,
        }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.success) {
        const msg =
          j?.error ||
          (res.status === 504
            ? "Waktu analisis AI habis (timeout). Coba ulangi atau kurangi jumlah file terpilih."
            : `Gagal generate draft AI (HTTP ${res.status}).`);
        throw new Error(msg);
      }
      if (j.data.headline) setHeadline(j.data.headline);
      if (j.data.introScript) setIntroScript(j.data.introScript);
      if (j.data.closingScript) setClosingScript(j.data.closingScript);
      if (j.data.caption) setCaption(j.data.caption);
      if (j.data.hashtags) setHashtags(j.data.hashtags);
      if (j.data.categoryLabel) setCategoryLabel(j.data.categoryLabel);
      if (j.data.summary || j.data.purpose || (j.data.keyPoints && j.data.keyPoints.length > 0)) {
        setAiAnalysis({
          summary: j.data.summary || "",
          purpose: j.data.purpose || "",
          targetAudience: j.data.targetAudience || "",
          recommendedTone: j.data.recommendedTone || "",
          keyPoints: Array.isArray(j.data.keyPoints) ? j.data.keyPoints : [],
          usedVision: Boolean(j.data.usedVision),
          usedTranscript: Boolean(j.data.usedTranscript),
          inspectedFrames: Number(j.data.inspectedFrames) || 0,
          analyzedVideos: Number(j.data.analyzedVideos) || 0,
          analyzedPhotos: Number(j.data.analyzedPhotos) || 0,
        });
      }
      const parts: string[] = [];
      if (j.data.usedVision) parts.push(`${j.data.inspectedFrames} frame/foto`);
      if (j.data.usedTranscript) parts.push(`audio ${j.data.analyzedVideos} video (Whisper)`);
      const truncNote = j.data.briefTruncated
        ? " (catatan panjang dipotong ke 4.000 karakter pertama)"
        : "";
      setAiDraftInfo(
        parts.length > 0
          ? `Dianalisis dari ${parts.join(" + ")} via ${j.data.provider || "AI"}${truncNote}. Silakan baca & edit sebelum buat video.`
          : `Dibuat oleh AI (${j.data.provider || "AI"})${truncNote}. Silakan baca & edit sebelum buat video.`,
      );
    } catch (e) {
      setAiError(e instanceof Error ? e.message : "Gagal generate headline & caption AI");
    } finally {
      setGeneratingDraft(false);
    }
  };

  const submit = async () => {
    if (sourceTab === "UPLOAD" && selectedFiles.length === 0) {
      setError("Centang minimal 1 foto atau video yang ingin diklip/digabung.");
      return;
    }
    if (sourceTab === "URL" && !url.trim()) {
      setError("Tempel tautan video terlebih dahulu.");
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        mode: isMontageUpload ? "DIRECT" : mode,
        frameStyle,
        reframe: true,
        burnCaptions,
        targetLengthSec: targetLength,
        categoryLabel: categoryLabel.trim() || "BERITA VIDEO",
        sourceCredit: sourceCredit.trim() || null,
        videoTitle: headline.trim() || null,
        introScript: introScript.trim() || null,
        closingScript: closingScript.trim() || null,
        voVoice,
        bgmUrl: bgmUrl || null,
        bgmVolume: bgmUrl ? Math.max(0.05, Math.min(0.8, bgmVolume / 100)) : null,
        caption: caption.trim() || null,
        hashtags: hashtags.trim() || null,
        rightsBasis: rightsBasis.trim() || null,
      };
      if (sourceTab === "UPLOAD") {
        payload.localFiles = selectedFiles.map((f) => ({ url: f.url, kind: f.kind }));
        if (hasPhotoUpload) payload.photoDurationSec = photoDurationSec;
      } else {
        payload.url = url.trim();
      }
      if (!isMontageUpload) {
        if (mode === "DIRECT") {
          payload.autoSplit = autoSplit;
          if (autoSplit) {
            payload.clips = clips;
          } else {
            payload.startSec = Math.max(0, startSec);
            payload.endSec = Math.max(0, startSec) + Math.max(5, Math.min(90, targetLength));
          }
        } else {
          payload.clips = clips;
        }
      }

      const res = await fetch("/api/tiktok/youtube/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || "Gagal memulai clipper");
      setJobId(j.data.jobId);
      setJob({ status: "QUEUED", stage: null, progress: 0, resultContentIds: [], contents: [] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memulai clipper");
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    setJobId(null);
    setJob(null);
  };
  const close = () => {
    reset();
    setUrl("");
    setUploadedFiles([]);
    setHeadline("");
    setIntroScript("");
    setClosingScript("");
    setVoVoice("kore");
    setBgmUrl(null);
    setBgmName("");
    setBgmVolume(22);
    setCaption("");
    setHashtags("");
    setAiBrief("");
    setAiDraftInfo("");
    setAiError("");
    setAiAnalysis(null);
    setSourceCredit("");
    setError("");
    onClose();
  };

  const running = jobId && job && job.status !== "SUCCEEDED" && job.status !== "FAILED";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-stone-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-stone-200/80 p-4">
          <h3 className="flex items-center gap-2 text-base font-bold text-txt-primary">
            <Scissors size={18} className="text-red-600" />
            Auto-Clipper Video → TikTok &amp; Reels 9:16
          </h3>
          <button onClick={close} className="rounded-lg p-1 text-txt-muted hover:bg-stone-100">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <div className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-[11px] text-emerald-900">
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <span>
              <strong>Upload langsung MP4/MOV/WebM</strong> (bebas error YouTube 429 &amp; blokir bot).
              Semua klip otomatis terpotong <strong>~1 menit (9:16)</strong>, berlabel <strong>Sumber:</strong>,
              dan tersimpan sebagai <strong>draft preview</strong> sebelum publish ke TikTok/Reels.
            </span>
          </div>

          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">{error}</div>
          )}

          {!jobId && (
            <>
              {/* Source tabs: Upload MP4 (default) vs Link Video */}
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-stone-100 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setSourceTab("UPLOAD")}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 font-semibold transition ${
                    sourceTab === "UPLOAD" ? "bg-white text-txt-primary shadow-sm" : "text-txt-muted hover:text-txt-primary"
                  }`}
                >
                  <Upload size={13} /> Upload Foto / Video
                </button>
                <button
                  type="button"
                  onClick={() => setSourceTab("URL")}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 font-semibold transition ${
                    sourceTab === "URL" ? "bg-white text-txt-primary shadow-sm" : "text-txt-muted hover:text-txt-primary"
                  }`}
                >
                  Link Video (Opsional)
                </button>
              </div>

              {/* Source input */}
              {sourceTab === "UPLOAD" ? (
                <div className="space-y-2.5">
                  <label className="mb-1 block text-xs font-semibold text-txt-secondary">
                    Upload Foto &amp;/atau Video (maks 50 file — centang yang perlu diklip, Video ≤100MB, Foto ≤8MB)
                  </label>
                  <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-stone-300 bg-stone-50/70 px-4 py-4 text-center transition hover:border-primary/50 hover:bg-primary/5">
                    <input
                      type="file"
                      multiple
                      accept="video/mp4,video/quicktime,video/webm,image/jpeg,image/png,image/webp,.mp4,.mov,.webm,.jpg,.jpeg,.png,.webp"
                      className="hidden"
                      disabled={uploadingFile}
                      onChange={(e) => {
                        handleFilesUpload(e.target.files);
                        e.target.value = "";
                      }}
                    />
                    {uploadingFile ? (
                      <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                        <Loader2 size={16} className="animate-spin" /> {uploadProgressText || "Mengunggah media ke server…"}
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <Upload size={18} className="mx-auto text-txt-muted" />
                        <p className="text-xs font-semibold text-txt-primary">
                          {uploadedFiles.length > 0 ? `Tambah foto / video lagi (${uploadedFiles.length}/50)` : "Klik untuk pilih foto &/atau video (maks 50)"}
                        </p>
                        <p className="text-[10px] text-txt-muted">
                          Centang 1 video → AI Auto-Clip ~1 mnt • Centang &gt;1 file / foto → Montage 9:16
                        </p>
                      </div>
                    )}
                  </label>

                  {uploadedFiles.length > 0 && (
                    <div className="space-y-1.5 rounded-lg border border-stone-200 bg-[#faf9f6] p-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]">
                        <span className="font-semibold text-txt-primary">
                          Dipilih: {selectedFiles.length} / {uploadedFiles.length} file
                        </span>
                        <div className="flex items-center gap-2">
                          <button type="button" onClick={() => setAllSelected(true)} className="text-primary hover:underline font-medium">
                            Pilih semua
                          </button>
                          <button type="button" onClick={() => setAllSelected(false)} className="text-txt-muted hover:underline">
                            Lepas semua
                          </button>
                          <button type="button" onClick={() => setUploadedFiles([])} className="text-red-600 hover:underline">
                            Hapus semua
                          </button>
                        </div>
                      </div>
                      <ul className="max-h-52 space-y-1 overflow-y-auto">
                        {uploadedFiles.map((f, idx) => (
                          <li
                            key={`${f.url}-${idx}`}
                            className={`flex items-center justify-between gap-2 rounded px-2.5 py-1.5 text-[11px] border transition ${
                              f.selected
                                ? "bg-white border-primary/40"
                                : "bg-stone-50/70 border-stone-200/60 opacity-65"
                            }`}
                          >
                            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                              <input
                                type="checkbox"
                                checked={f.selected}
                                onChange={() => toggleSelected(idx)}
                                className="rounded border-stone-300"
                              />
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                                  f.kind === "IMAGE"
                                    ? "bg-blue-100 text-blue-800"
                                    : "bg-red-100 text-red-800"
                                }`}
                              >
                                {f.kind === "IMAGE" ? "Foto" : "Video"}
                              </span>
                              <span className="truncate font-medium text-txt-primary">{f.name}</span>
                              <span className="shrink-0 text-[10px] text-txt-muted">{f.sizeMb} MB</span>
                            </label>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() => moveUploaded(idx, -1)}
                                disabled={idx === 0}
                                className="rounded px-1 text-txt-muted hover:bg-stone-100 disabled:opacity-30"
                                title="Geser naik"
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                onClick={() => moveUploaded(idx, 1)}
                                disabled={idx === uploadedFiles.length - 1}
                                className="rounded px-1 text-txt-muted hover:bg-stone-100 disabled:opacity-30"
                                title="Geser turun"
                              >
                                ↓
                              </button>
                              <button
                                type="button"
                                onClick={() => removeUploaded(idx)}
                                className="rounded px-1 text-red-500 hover:bg-red-50"
                                title="Hapus"
                              >
                                ×
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-xs font-semibold text-txt-secondary">Link Video Sumber</label>
                    {detectedLabel && (
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 border border-emerald-200">
                        {detectedLabel}
                      </span>
                    )}
                  </div>
                  <input
                    type="url"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="Link TikTok, Instagram, X, Vimeo, atau MP4 langsung"
                    className="input w-full text-sm"
                  />
                </div>
              )}

              {/* Mode selector (hidden when assembling a multi-file montage) */}
              {isMontageUpload ? (
                <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900">
                  <p className="font-bold">Mode Montage 9:16 ({selectedFiles.length} file dipilih • maks. 60 detik)</p>
                  <p className="mt-0.5 text-[11px] text-blue-800">
                    Otomatis memilih cuplikan penting, menormalkan volume suara, gaya frame editorial Reels, dan menjaga total durasi ≤ 1 menit (termasuk VO hook pembuka &amp; penutup).
                  </p>
                  {hasPhotoUpload && (
                    <div className="mt-2.5 flex items-center gap-2">
                      <label className="text-[11px] font-semibold">Durasi per foto (detik):</label>
                      <input
                        type="number"
                        min={2}
                        max={10}
                        value={photoDurationSec}
                        onChange={(e) => setPhotoDurationSec(Math.max(2, Math.min(10, parseInt(e.target.value) || 4)))}
                        className="input w-20 py-1 text-xs tabular-nums bg-white"
                      />
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setMode("INHOUSE")}
                    className={`rounded-lg border p-2.5 text-left transition ${
                      mode === "INHOUSE"
                        ? "border-primary bg-primary/5 ring-1 ring-primary/20"
                        : "border-stone-200 hover:bg-stone-50"
                    }`}
                  >
                    <p className="text-xs font-bold text-txt-primary flex items-center gap-1">
                      AI Auto-Clip (~1 mnt)
                      <span className={`rounded px-1 py-0.5 text-[9px] ${sttReady ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>
                        {sttReady ? "Siap" : "Perlu STT Key"}
                      </span>
                    </p>
                    <p className="text-[10px] text-txt-muted mt-0.5">
                      {deepgramReady
                        ? "Deepgram (ID) • pilih momen terbaik"
                        : groqReady
                          ? "Groq Whisper (ID) • pilih momen terbaik"
                          : omniReady
                            ? "OmniRoute • Groq Whisper (ID)"
                            : "Set DEEPGRAM_API_KEY / GROQ_API_KEY / OmniRoute"}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode("DIRECT")}
                    className={`rounded-lg border p-2.5 text-left transition ${
                      mode === "DIRECT"
                        ? "border-primary bg-primary/5 ring-1 ring-primary/20"
                        : "border-stone-200 hover:bg-stone-50"
                    }`}
                  >
                    <p className="text-xs font-bold text-txt-primary">Auto-Bagi / Manual (~1 mnt)</p>
                    <p className="text-[10px] text-txt-muted mt-0.5">Langsung jalan • tanpa API key STT</p>
                  </button>
                </div>
              )}

              {/* Frame style */}
              <div>
                <label className="mb-1 block text-xs font-semibold text-txt-secondary">Gaya Frame TikTok 9:16</label>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setFrameStyle("NEWS_FRAME")}
                    className={`rounded-md border px-3 py-2 text-left transition ${
                      frameStyle === "NEWS_FRAME"
                        ? "border-primary bg-primary/5 text-primary font-semibold"
                        : "border-stone-200 text-txt-secondary hover:bg-stone-50"
                    }`}
                  >
                    News Frame (Blur + Headline)
                    <span className="block text-[10px] font-normal text-txt-muted">Ideal untuk video 16:9 / berita</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFrameStyle("FULL_VERTICAL")}
                    className={`rounded-md border px-3 py-2 text-left transition ${
                      frameStyle === "FULL_VERTICAL"
                        ? "border-primary bg-primary/5 text-primary font-semibold"
                        : "border-stone-200 text-txt-secondary hover:bg-stone-50"
                    }`}
                  >
                    Full Vertikal (Crop 9:16)
                    <span className="block text-[10px] font-normal text-txt-muted">Ideal untuk Shorts / Reels</span>
                  </button>
                </div>
                <label className="mt-2.5 flex items-start gap-2 rounded-md border border-stone-200 bg-stone-50/70 px-3 py-2 text-xs text-txt-primary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={burnCaptions}
                    onChange={(e) => setBurnCaptions(e.target.checked)}
                    className="mt-0.5 rounded border-stone-300"
                  />
                  <span>
                    <strong>Render Voice-to-Text (caption bergerak Whisper)</strong>
                    <span className="block text-[10px] text-txt-muted">
                      Opsional — matikan bila ingin video bersih (video + foto + overlay text + backsong + Voice Over saja, render lebih cepat).
                    </span>
                  </span>
                </label>
                <div className="mt-2.5 rounded-md border border-stone-200 bg-stone-50/70 p-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-txt-primary">
                      <Music2 size={13} className="text-primary" /> Backsong / Musik Latar (Opsional)
                    </span>
                    <label className="cursor-pointer rounded border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-txt-primary hover:bg-stone-100">
                      <input
                        type="file"
                        accept="audio/mpeg,audio/mp3,audio/mp4,audio/aac,audio/wav,audio/x-m4a,.mp3,.m4a,.aac,.wav"
                        className="hidden"
                        disabled={uploadingBgm}
                        onChange={(e) => {
                          handleBgmUpload(e.target.files?.[0] || null);
                          e.target.value = "";
                        }}
                      />
                      {uploadingBgm ? "Mengunggah…" : bgmUrl ? "Ganti Lagu" : "Upload MP3/WAV"}
                    </label>
                  </div>
                  {bgmUrl ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="truncate font-medium text-txt-secondary">{bgmName || bgmUrl}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setBgmUrl(null);
                            setBgmName("");
                          }}
                          className="shrink-0 text-red-600 hover:underline"
                        >
                          Hapus
                        </button>
                      </div>
                      <audio controls src={bgmUrl} className="h-8 w-full" />
                      <div className="flex items-center gap-2 text-[11px] text-txt-secondary">
                        <span className="shrink-0">Volume Backsong:</span>
                        <input
                          type="range"
                          min={5}
                          max={60}
                          value={bgmVolume}
                          onChange={(e) => setBgmVolume(Number(e.target.value))}
                          className="flex-1"
                        />
                        <span className="w-9 text-right font-semibold tabular-nums">{bgmVolume}%</span>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[10px] text-txt-muted">
                      Kosongkan jika tidak perlu musik latar (maks. 25MB — otomatis fade-in/out &amp; looping di bawah Voice Over).
                    </p>
                  )}
                </div>
              </div>

              {/* Timing controls (hidden in montage mode) */}
              {isMontageUpload ? null : mode === "DIRECT" ? (
                <div className="space-y-2.5">
                  <label className="flex items-center gap-2 text-xs font-medium text-txt-primary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoSplit}
                      onChange={(e) => setAutoSplit(e.target.checked)}
                      className="rounded border-stone-300"
                    />
                    Auto-bagi seluruh video menjadi klip per ~{targetLength} detik
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    {autoSplit ? (
                      <div>
                        <label className="mb-1 block text-xs font-medium text-txt-secondary">Maks. jumlah klip</label>
                        <input
                          type="number"
                          min={1}
                          max={20}
                          value={clips}
                          onChange={(e) => setClips(Math.max(1, Math.min(20, parseInt(e.target.value) || 1)))}
                          className="input w-full text-sm tabular-nums"
                        />
                      </div>
                    ) : (
                      <div>
                        <label className="mb-1 block text-xs font-medium text-txt-secondary">Mulai detik ke-</label>
                        <input
                          type="number"
                          min={0}
                          max={36000}
                          value={startSec}
                          onChange={(e) => setStartSec(Math.max(0, parseInt(e.target.value) || 0))}
                          className="input w-full text-sm tabular-nums"
                        />
                      </div>
                    )}
                    <div>
                      <label className="mb-1 block text-xs font-medium text-txt-secondary">Durasi inti (detik, total ≤60s)</label>
                      <input
                        type="number"
                        min={5}
                        max={48}
                        value={targetLength}
                        onChange={(e) => setTargetLength(Math.max(5, Math.min(48, parseInt(e.target.value) || 48)))}
                        className="input w-full text-sm tabular-nums"
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-txt-secondary">Jumlah klip</label>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={clips}
                      onChange={(e) => setClips(Math.max(1, Math.min(20, parseInt(e.target.value) || 1)))}
                      className="input w-full text-sm tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-txt-secondary">Target inti (dtk, total ≤60s)</label>
                    <input
                      type="number"
                      min={5}
                      max={48}
                      value={targetLength}
                      onChange={(e) => setTargetLength(Math.max(5, Math.min(48, parseInt(e.target.value) || 48)))}
                      className="input w-full text-sm tabular-nums"
                    />
                  </div>
                </div>
              )}

              {/* AI Headline & Caption Generator (review/edit BEFORE rendering video) */}
              <div className="space-y-2.5 rounded-lg border border-primary/20 bg-primary/5 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-bold text-primary">
                    <Sparkles size={13} /> Generate Headline &amp; Caption dengan AI
                  </span>
                  <button
                    type="button"
                    onClick={handleGenerateAiDraft}
                    disabled={generatingDraft || uploadingFile}
                    className="btn-primary flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold disabled:opacity-50"
                  >
                    {generatingDraft ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                    {generatingDraft ? "Menganalisis…" : "Generate AI"}
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={aiBrief}
                  onChange={(e) => setAiBrief(e.target.value)}
                  placeholder="Catatan / konteks tambahan untuk AI (opsional — AI otomatis menganalisis isi foto, frame video, dan transkrip audio)"
                  className="input w-full bg-white text-xs"
                />
                {generatingDraft && (
                  <p className="text-[11px] font-medium text-primary">
                    Sedang membaca foto, frame video &amp; audio… (±10–25 detik)
                  </p>
                )}
                {aiError && (
                  <div className="flex items-start gap-1.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] text-red-700">
                    <AlertCircle size={13} className="mt-0.5 shrink-0" />
                    <span>{aiError}</span>
                  </div>
                )}
                {aiBrief.length > 4000 && !generatingDraft && (
                  <p className="text-[10px] text-amber-700">
                    Catatan {aiBrief.length.toLocaleString("id-ID")} karakter — 4.000 karakter pertama akan dipakai sebagai konteks utama AI.
                  </p>
                )}
                {aiDraftInfo && (
                  <p className="text-[11px] font-medium text-emerald-700">✓ {aiDraftInfo}</p>
                )}
                {aiAnalysis && (
                  <div className="space-y-2 rounded-md border border-primary/20 bg-white p-3 text-xs text-txt-primary">
                    <div className="flex flex-wrap items-center justify-between gap-1 border-b border-stone-200/70 pb-1.5">
                      <span className="font-bold text-primary">Pemahaman AI atas Foto &amp; Video</span>
                      <div className="flex flex-wrap gap-1 text-[10px]">
                        {aiAnalysis.usedVision && (
                          <span className="rounded bg-blue-100 px-1.5 py-0.5 font-semibold text-blue-800">
                            Visual: {aiAnalysis.inspectedFrames} frame/foto
                          </span>
                        )}
                        {aiAnalysis.usedTranscript && (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-semibold text-emerald-800">
                            Audio: {aiAnalysis.analyzedVideos} video
                          </span>
                        )}
                      </div>
                    </div>
                    {aiAnalysis.summary && (
                      <div>
                        <span className="block text-[10px] font-bold uppercase tracking-wide text-txt-muted">Isi Konten</span>
                        <p className="mt-0.5 leading-relaxed">{aiAnalysis.summary}</p>
                      </div>
                    )}
                    {aiAnalysis.purpose && (
                      <div>
                        <span className="block text-[10px] font-bold uppercase tracking-wide text-txt-muted">Maksud &amp; Tujuan</span>
                        <p className="mt-0.5 leading-relaxed">{aiAnalysis.purpose}</p>
                      </div>
                    )}
                    {(aiAnalysis.targetAudience || aiAnalysis.recommendedTone) && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {aiAnalysis.targetAudience && (
                          <div>
                            <span className="block text-[10px] font-bold uppercase tracking-wide text-txt-muted">Target Audiens</span>
                            <p className="mt-0.5 text-[11px]">{aiAnalysis.targetAudience}</p>
                          </div>
                        )}
                        {aiAnalysis.recommendedTone && (
                          <div>
                            <span className="block text-[10px] font-bold uppercase tracking-wide text-txt-muted">Gaya / Nada</span>
                            <p className="mt-0.5 text-[11px]">{aiAnalysis.recommendedTone}</p>
                          </div>
                        )}
                      </div>
                    )}
                    {aiAnalysis.keyPoints.length > 0 && (
                      <div>
                        <span className="block text-[10px] font-bold uppercase tracking-wide text-txt-muted">Poin Utama</span>
                        <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-[11px] text-txt-secondary">
                          {aiAnalysis.keyPoints.map((kp, i) => (
                            <li key={i}>{kp}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Branding metadata (editable preview BEFORE creating video) */}
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="mb-1 block text-xs font-medium text-txt-secondary">
                    Headline di Frame Video (bisa diedit sebelum dibuat)
                  </label>
                  <input
                    type="text"
                    value={headline}
                    onChange={(e) => setHeadline(e.target.value)}
                    placeholder="Isi manual atau klik Generate AI di atas"
                    className="input w-full text-sm"
                  />
                </div>
                <div className="col-span-2 rounded-lg border border-primary/25 bg-primary/5 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-primary">
                      Template Wajib: Voice-Over Intro &amp; Closing
                    </span>
                    <select
                      value={voVoice}
                      onChange={(e) => setVoVoice(e.target.value as typeof voVoice)}
                      className="input py-1 px-2 text-[11px] bg-white w-auto"
                    >
                      <option value="kore">Suara: Kore (Wanita • Jernih)</option>
                      <option value="aoede">Suara: Aoede (Wanita • Hangat)</option>
                      <option value="iapetus">Suara: Iapetus (Pria • Netral)</option>
                      <option value="charon">Suara: Charon (Pria • Tegas)</option>
                      <option value="fenrir">Suara: Fenrir (Pria • Dinamis)</option>
                      <option value="puck">Suara: Puck (Energik)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-txt-secondary">
                      VO Hook Pembuka / Clickbait (4–6 detik — otomatis diisi jika kosong)
                    </label>
                    <textarea
                      rows={2}
                      value={introScript}
                      onChange={(e) => setIntroScript(e.target.value)}
                      placeholder="Contoh: Ternyata ini fakta yang baru terungkap! Lihat detik-detiknya sekarang."
                      className="input w-full bg-white text-xs leading-relaxed"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-txt-secondary">
                      VO Penutup Singkat / Closing (3–5 detik — otomatis diisi jika kosong)
                    </label>
                    <textarea
                      rows={2}
                      value={closingScript}
                      onChange={(e) => setClosingScript(e.target.value)}
                      placeholder="Contoh: Menurut kamu gimana? Komen dan cek lengkapnya di kartawarta.com!"
                      className="input w-full bg-white text-xs leading-relaxed"
                    />
                  </div>
                  <p className="text-[10px] text-txt-muted">
                    Gaya frame editorial Reels (tanpa kotak kaku), audio otomatis dinormalisasi (kecil diperbesar / besar diperkecil), total durasi wajib <strong>≤ 60 detik</strong>.
                  </p>
                </div>
                <div className="col-span-2">
                  <label className="mb-1 block text-xs font-medium text-txt-secondary">
                    Caption TikTok / Reels (bisa dibaca &amp; diedit dulu)
                  </label>
                  <textarea
                    rows={4}
                    value={caption}
                    onChange={(e) => setCaption(e.target.value)}
                    placeholder="Otomatis terisi saat klik Generate AI (atau ketik manual)"
                    className="input w-full text-xs leading-relaxed"
                  />
                </div>
                <div className="col-span-2">
                  <label className="mb-1 block text-xs font-medium text-txt-secondary">
                    Hashtags (pisahkan dengan koma)
                  </label>
                  <input
                    type="text"
                    value={hashtags}
                    onChange={(e) => setHashtags(e.target.value)}
                    placeholder="kartawarta, bandung, beritaterkini, fyp"
                    className="input w-full text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-txt-secondary">Label Kategori</label>
                  <input
                    type="text"
                    value={categoryLabel}
                    onChange={(e) => setCategoryLabel(e.target.value)}
                    placeholder="BERITA VIDEO"
                    className="input w-full text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-txt-secondary">Kredit Sumber (Sumber: ...)</label>
                  <input
                    type="text"
                    value={sourceCredit}
                    onChange={(e) => setSourceCredit(e.target.value)}
                    placeholder={detectedLabel || "mis. Humas Pemkot / Antara"}
                    className="input w-full text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-txt-secondary">Dasar hak (opsional, untuk audit redaksi)</label>
                <input
                  type="text"
                  value={rightsBasis}
                  onChange={(e) => setRightsBasis(e.target.value)}
                  placeholder="mis. kanal resmi / rilis pers / kutipan wajar"
                  className="input w-full text-sm"
                />
              </div>
            </>
          )}

          {jobId && job && (
            <div className="space-y-3">
              {running && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium text-txt-primary">
                    <Loader2 size={14} className="animate-spin text-primary" />
                    {job.stage ? YT_STAGE_LABEL[job.stage] || job.stage : "Menunggu antrean worker…"}
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-lg bg-stone-100">
                    <div className="h-full bg-primary transition-all" style={{ width: `${job.progress}%` }} />
                  </div>
                  <p className="text-[11px] text-txt-muted">
                    Sedang mengunduh, memotong, &amp; membungkus frame berita 9:16 di server. Boleh ditutup — hasil otomatis muncul di daftar konten.
                  </p>
                </div>
              )}

              {job.status === "SUCCEEDED" && (
                <div className="space-y-2">
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-emerald-700">
                    <Scissors size={14} /> {job.contents.length} klip siap preview!
                  </p>
                  <ul className="space-y-1.5">
                    {job.contents.map((c) => (
                      <li key={c.id}>
                        <Link
                          href={`/panel/tiktok/${c.id}`}
                          className="flex items-center justify-between rounded-md border border-stone-200 bg-[#faf9f6] px-3 py-2 text-xs hover:border-primary/40"
                        >
                          <span className="truncate font-medium text-txt-primary">{c.title}</span>
                          <span className="ml-2 flex shrink-0 items-center gap-1 font-semibold text-primary">
                            Preview &amp; Publish <ExternalLink size={11} />
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {job.status === "FAILED" && (
                <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-700">
                  <strong>Gagal:</strong> {job.errorMessage || "kesalahan tidak diketahui"}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2 border-t border-stone-200/80 p-4">
          {error && !jobId && (
            <div className="flex items-start gap-1.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] text-red-700">
              <AlertCircle size={13} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          <div className="flex justify-end gap-2">
          {!jobId && (
            <>
              <button onClick={close} className="btn-ghost text-sm" disabled={submitting}>
                Batal
              </button>
              <button
                onClick={submit}
                disabled={submitting}
                className="btn-primary flex items-center gap-1.5 text-sm disabled:opacity-50"
              >
                {submitting ? <Loader2 size={14} className="animate-spin" /> : <Scissors size={14} />}
                {isMontageUpload
                  ? `Gabung ${selectedFiles.length} Media → Video 9:16`
                  : mode === "DIRECT"
                    ? autoSplit
                      ? `Bagi & Buat Klip ~${targetLength}s`
                      : "Buat Klip 9:16"
                    : "Mulai AI Auto-Clip"}
              </button>
            </>
          )}
          {jobId && job?.status === "SUCCEEDED" && (
            <>
              <button onClick={reset} className="btn-secondary text-sm">
                Clip video lain
              </button>
              <button onClick={close} className="btn-primary text-sm">
                Selesai
              </button>
            </>
          )}
          {jobId && job?.status === "FAILED" && (
            <button onClick={reset} className="btn-primary text-sm">
              Coba lagi
            </button>
          )}
          {running && (
            <button onClick={close} className="btn-secondary text-sm">
              Tutup (lanjut di background)
            </button>
          )}
          </div>
        </div>
      </div>
    </div>
  );
}
