"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { SocialSubNav } from "@/components/panel/SocialSubNav";
import {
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
  Newspaper,
  ArrowUp,
  ArrowDown,
  CheckCircle2,
  Copy,
  Check,
  SlidersHorizontal,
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
  overlayJson?: Record<string, unknown> | null;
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

export function TiktokListView({ embedded = false }: { embedded?: boolean }) {
  const { data: session } = useSession();
  const [contents, setContents] = useState<TiktokContent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [search, setSearch] = useState("");
  const [ytOpen, setYtOpen] = useState(false);
  const [articleOpen, setArticleOpen] = useState(false);
  const [defaultsOpen, setDefaultsOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deletingIds, setDeletingIds] = useState<string[]>([]);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [publishingReelId, setPublishingReelId] = useState<string | null>(null);
  const [publishingYtId, setPublishingYtId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [publishNotice, setPublishNotice] = useState<string | null>(null);
  const [connectedAccount, setConnectedAccount] = useState<{
    id: string;
    username: string;
    displayName: string;
    status: string;
    platformUserId: string | null;
  } | null>(null);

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
    fetch("/api/tiktok/accounts")
      .then((r) => r.json())
      .then((j) => {
        const list = Array.isArray(j?.data) ? j.data : [];
        const oauthAcct = list.find(
          (a: { platformUserId?: string | null; status?: string }) =>
            a.platformUserId && a.status === "CONNECTED",
        );
        setConnectedAccount(oauthAcct || null);
      })
      .catch(() => {});
  }, [fetchContents]);

  const handleQuickPublish = async (e: React.MouseEvent, item: TiktokContent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!item.outputUrl) {
      setError("Video belum selesai dirender.");
      return;
    }
    const targetLabel = connectedAccount ? `@${connectedAccount.username}` : "akun TikTok terhubung";
    if (!confirm(`Publish otomatis "${item.title}" ke ${targetLabel} sekarang?`)) return;
    setPublishingId(item.id);
    setError(null);
    setPublishNotice(null);
    try {
      const res = await fetch(`/api/tiktok/contents/${item.id}/publish`, { method: "POST" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) {
        throw new Error(j.error || "Gagal publish ke TikTok.");
      }
      const modeLabel =
        j.data?.mode === "DIRECT_POST"
          ? "tayang langsung beserta caption & hashtag"
          : "terkirim ke Inbox Draft TikTok — klik 'Salin Caption' lalu tempel di aplikasi TikTok";
      setPublishNotice(`"${item.title}" berhasil ${modeLabel}!`);
      await fetchContents();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal publish ke TikTok.");
    } finally {
      setPublishingId(null);
    }
  };

  const handleCopyCaption = async (e: React.MouseEvent, item: TiktokContent) => {
    e.preventDefault();
    e.stopPropagation();
    const tags = (item.hashtags || "")
      .split(",")
      .map((t) => t.trim().replace(/^#+/, ""))
      .filter(Boolean)
      .map((t) => `#${t}`)
      .join(" ");
    const base = (item.caption || item.title || "").trim();
    const fullText = tags ? `${base}\n\n${tags}`.trim() : base;
    try {
      await navigator.clipboard.writeText(fullText);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = fullText;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopiedId(item.id);
    setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 2000);
  };

  const handlePublishIgReel = async (e: React.MouseEvent, item: TiktokContent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!item.outputUrl) {
      setError("Video belum selesai dirender.");
      return;
    }
    const already = Boolean(item.overlayJson && (item.overlayJson as Record<string, unknown>).igReelPublished);
    if (
      !confirm(
        already
          ? `"${item.title}" sudah pernah diposting ke Instagram Reels. Posting ulang sekarang?`
          : `Publish "${item.title}" ke Instagram Reels (beserta caption & hashtag lengkap)?`,
      )
    ) {
      return;
    }
    setPublishingReelId(item.id);
    setError(null);
    setPublishNotice(null);
    try {
      const res = await fetch(`/api/tiktok/contents/${item.id}/publish-reel`, { method: "POST" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) {
        throw new Error(j.error || "Gagal publish ke Instagram Reels.");
      }
      setPublishNotice(`"${item.title}" berhasil tayang di Instagram Reels beserta caption & hashtag!`);
      await fetchContents();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal publish ke Instagram Reels.");
    } finally {
      setPublishingReelId(null);
    }
  };

  const handlePublishYtShort = async (e: React.MouseEvent, item: TiktokContent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!item.outputUrl) {
      setError("Video belum selesai dirender.");
      return;
    }
    const already = Boolean(item.overlayJson && (item.overlayJson as Record<string, unknown>).ytShortPublished);
    if (
      !confirm(
        already
          ? `"${item.title}" sudah pernah diupload ke YouTube Shorts. Upload ulang sekarang?`
          : `Upload "${item.title}" ke YouTube Shorts (judul + deskripsi + #Shorts)?`,
      )
    ) {
      return;
    }
    setPublishingYtId(item.id);
    setError(null);
    setPublishNotice(null);
    try {
      const res = await fetch(`/api/tiktok/contents/${item.id}/publish-youtube`, { method: "POST" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) {
        throw new Error(j.error || "Gagal upload ke YouTube Shorts.");
      }
      setPublishNotice(`"${item.title}" berhasil tayang di YouTube Shorts (${j.data?.url || "OK"})!`);
      await fetchContents();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal upload ke YouTube Shorts.");
    } finally {
      setPublishingYtId(null);
    }
  };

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
      {!embedded && <SocialSubNav />}
      {!embedded ? (
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Video size={18} />
              </div>
              <h1 className="font-serif text-2xl sm:text-3xl font-bold tracking-tight text-txt-primary">
                Video TikTok &amp; Reels
              </h1>
            </div>
            <p className="mt-1.5 text-sm text-txt-secondary">
              Buat video vertikal 9:16 lengkap dengan voice-over, lalu distribusikan ke TikTok &amp; Instagram Reels.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setArticleOpen(true)}
              className="btn-secondary flex items-center gap-1.5 text-sm"
            >
              <Newspaper size={15} />
              Dari Artikel
            </button>
            <button
              type="button"
              onClick={() => setYtOpen(true)}
              className="btn-primary flex items-center gap-1.5 text-sm"
            >
              <Scissors size={15} />
              Clipper Video
            </button>
          </div>
        </div>
      ) : (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-txt-secondary">
            Buat video vertikal 9:16 dengan voice-over lalu distribusikan ke <strong>TikTok</strong>, <strong>IG Reels</strong>, dan <strong>YouTube Shorts</strong>.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setArticleOpen(true)}
              className="btn-secondary flex items-center gap-1.5 text-xs"
            >
              <Newspaper size={14} />
              Dari Artikel
            </button>
            <button
              type="button"
              onClick={() => setYtOpen(true)}
              className="btn-primary flex items-center gap-1.5 text-xs"
            >
              <Scissors size={14} />
              Clipper Video
            </button>
          </div>
        </div>
      )}

      {/* Compact section toolbar: quick links + OAuth connection badge */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200/80 bg-white px-3.5 py-2.5 text-xs shadow-[0_1px_2px_rgba(20,22,24,0.03)]">
        <div className="flex items-center gap-2">
          <span
            className={`inline-block h-2 w-2 shrink-0 rounded-full ${
              connectedAccount ? "bg-emerald-500" : "bg-amber-500"
            }`}
          />
          {connectedAccount ? (
            <span className="text-txt-secondary">
              TikTok <strong className="text-txt-primary">@{connectedAccount.username}</strong> terhubung · IG Reels aktif
            </span>
          ) : (
            <span className="text-amber-800">
              <strong>TikTok belum terhubung OAuth</strong> · IG Reels siap dipakai
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setDefaultsOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-[#faf9f6] px-2.5 py-1.5 text-xs font-semibold text-txt-primary transition hover:bg-stone-100"
          >
            <SlidersHorizontal size={13} className="text-primary" />
            Pengaturan Umum
          </button>
          <Link
            href={embedded ? "/panel/social?tab=accounts" : "/panel/tiktok/akun"}
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-[#faf9f6] px-2.5 py-1.5 text-xs font-semibold text-txt-primary transition hover:bg-stone-100"
          >
            {connectedAccount ? "Akun & Anti-Ban" : "Hubungkan TikTok"}
          </Link>
        </div>
      </div>

      {publishNotice && (
        <div className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          <span className="flex items-center gap-2">
            <CheckCircle2 size={16} />
            {publishNotice}
          </span>
          <button type="button" onClick={() => setPublishNotice(null)} className="text-emerald-700 hover:opacity-70">
            <X size={14} />
          </button>
        </div>
      )}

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
          <button
            type="button"
            onClick={() => setYtOpen(true)}
            className="btn-primary mt-4 inline-flex items-center gap-1.5 text-sm"
          >
            <Scissors size={14} />
            Buat konten dengan Clipper Video
          </button>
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
                className={`group flex flex-col overflow-hidden rounded-xl border bg-white shadow-[0_1px_2px_rgba(20,22,24,0.03)] transition-all hover:shadow-md ${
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
                  <div className="mt-auto space-y-2 border-t border-stone-100 pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-txt-muted">
                      <span>{formatRelative(c.updatedAt)}</span>
                      <div className="flex items-center gap-1">
                        {Boolean(c.overlayJson && (c.overlayJson as Record<string, unknown>).igReelPublished) && (
                          <span className="rounded-full bg-pink-50 px-1.5 py-0.5 font-semibold text-pink-700">
                            IG ✓
                          </span>
                        )}
                        {Boolean(c.overlayJson && (c.overlayJson as Record<string, unknown>).ytShortPublished) && (
                          <span className="rounded-full bg-red-50 px-1.5 py-0.5 font-semibold text-red-700">
                            YT ✓
                          </span>
                        )}
                      </div>
                    </div>
                    {c.outputUrl && (
                      <div className="grid grid-cols-3 gap-1">
                        {c.status === "READY" || c.status === "PUBLISH_FAILED" ? (
                          <button
                            type="button"
                            onClick={(e) => handleQuickPublish(e, c)}
                            disabled={publishingId === c.id}
                            className="inline-flex items-center justify-center gap-1 rounded-lg bg-primary px-1.5 py-1.5 text-[10px] font-bold text-white shadow-sm transition hover:bg-primary-dark disabled:opacity-50"
                            title="Publish video ke TikTok"
                          >
                            {publishingId === c.id ? <Loader2 size={10} className="animate-spin" /> : <Send size={10} />}
                            TikTok
                          </button>
                        ) : (
                          <span className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-50 px-1.5 py-1.5 text-[10px] font-semibold text-emerald-700">
                            <Check size={10} /> TT ✓
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={(e) => handlePublishIgReel(e, c)}
                          disabled={publishingReelId === c.id}
                          className={`inline-flex items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 text-[10px] font-bold transition disabled:opacity-50 ${
                            Boolean(c.overlayJson && (c.overlayJson as Record<string, unknown>).igReelPublished)
                              ? "border border-pink-300 bg-pink-50 text-pink-700 hover:bg-pink-100"
                              : "bg-gradient-to-r from-fuchsia-600 via-pink-600 to-orange-500 text-white shadow-sm hover:opacity-90"
                          }`}
                          title="Publish video + caption + hashtag langsung ke Instagram Reels"
                        >
                          {publishingReelId === c.id ? (
                            <Loader2 size={10} className="animate-spin" />
                          ) : Boolean(c.overlayJson && (c.overlayJson as Record<string, unknown>).igReelPublished) ? (
                            <Check size={10} />
                          ) : (
                            <Send size={10} />
                          )}
                          {publishingReelId === c.id ? "..." : "Reels"}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => handlePublishYtShort(e, c)}
                          disabled={publishingYtId === c.id}
                          className={`inline-flex items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 text-[10px] font-bold transition disabled:opacity-50 ${
                            Boolean(c.overlayJson && (c.overlayJson as Record<string, unknown>).ytShortPublished)
                              ? "border border-red-300 bg-red-50 text-red-700 hover:bg-red-100"
                              : "bg-red-600 text-white shadow-sm hover:bg-red-700"
                          }`}
                          title="Upload video + judul + deskripsi #Shorts ke YouTube Shorts"
                        >
                          {publishingYtId === c.id ? (
                            <Loader2 size={10} className="animate-spin" />
                          ) : Boolean(c.overlayJson && (c.overlayJson as Record<string, unknown>).ytShortPublished) ? (
                            <Check size={10} />
                          ) : (
                            <Send size={10} />
                          )}
                          {publishingYtId === c.id ? "..." : "Shorts"}
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={(e) => handleCopyCaption(e, c)}
                      className={`flex w-full items-center justify-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                        copiedId === c.id
                          ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                          : "border-stone-200 bg-[#faf9f6] text-txt-secondary hover:bg-stone-100 hover:text-txt-primary"
                      }`}
                      title="Salin Caption + Hashtag"
                    >
                      {copiedId === c.id ? <Check size={11} /> : <Copy size={11} />}
                      {copiedId === c.id ? "Caption Tersalin!" : "Salin Caption & Hashtag"}
                    </button>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}

      <YoutubeImportModal open={ytOpen} onClose={() => setYtOpen(false)} onDone={fetchContents} />
      <ArticleToTiktokModal open={articleOpen} onClose={() => setArticleOpen(false)} onDone={fetchContents} />
      <TiktokDefaultsModal open={defaultsOpen} onClose={() => setDefaultsOpen(false)} />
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
  const [uploadedFiles, setUploadedFiles] = useState<
    Array<{ url: string; name: string; kind: "VIDEO" | "IMAGE"; sizeMb: number; selected: boolean }>
  >([]);
  const [uploadProgressText, setUploadProgressText] = useState("");
  const [photoDurationSec, setPhotoDurationSec] = useState(4);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [burnCaptions, setBurnCaptions] = useState(false);
  const [headline, setHeadline] = useState("");
  const [introScript, setIntroScript] = useState("");
  const [mainScript, setMainScript] = useState("");
  const [closingScript, setClosingScript] = useState("");
  const [voVoice, setVoVoice] = useState<"kore" | "iapetus" | "aoede" | "charon" | "fenrir" | "puck">("kore");
  const [bgmUrl, setBgmUrl] = useState<string | null>(null);
  const [bgmName, setBgmName] = useState("");
  const [bgmTracks, setBgmTracks] = useState<Array<{ url: string; name: string; size?: number }>>([]);
  const [bgmVolume, setBgmVolume] = useState(22);
  const [uploadingBgm, setUploadingBgm] = useState(false);
  const [rubrikList, setRubrikList] = useState<Array<{ id: string; name: string; slug: string }>>([]);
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
  const [categoryLabel, setCategoryLabel] = useState("");
  const [sourceCredit, setSourceCredit] = useState("");
  const [rightsBasis, setRightsBasis] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<YtJobStatus | null>(null);

  useEffect(() => {
    if (!open) return;
    // Load Kartawarta rubriks + global content defaults + permanent BGM library
    Promise.all([
      fetch("/api/categories").then((r) => r.json()).catch(() => ({})),
      fetch("/api/tiktok/defaults").then((r) => r.json()).catch(() => ({})),
      fetch("/api/tiktok/bgm").then((r) => r.json()).catch(() => ({})),
    ]).then(([catRes, defRes, bgmRes]) => {
      const list = Array.isArray(catRes?.data) ? catRes.data : [];
      setRubrikList(list);
      const def = defRes?.success ? defRes.data : null;
      const tracks = Array.isArray(bgmRes?.data?.tracks) ? bgmRes.data.tracks : [];
      setBgmTracks(tracks);

      if (def?.defaultCategoryLabel) {
        setCategoryLabel((prev) => prev || String(def.defaultCategoryLabel).toUpperCase());
      } else if (list.length > 0) {
        setCategoryLabel((prev) => prev || String(list[0].name).toUpperCase());
      }
      if (def?.defaultVoVoice) setVoVoice(def.defaultVoVoice);
      if (def?.defaultSourceCredit) setSourceCredit((prev) => prev || def.defaultSourceCredit);
      if (def?.defaultHashtags) setHashtags((prev) => prev || def.defaultHashtags);
      if (def?.defaultClosingScript) setClosingScript((prev) => prev || def.defaultClosingScript);
      if (def?.defaultPhotoDurationSec) setPhotoDurationSec(Number(def.defaultPhotoDurationSec));
      if (def?.defaultBgmVolume) setBgmVolume(Number(def.defaultBgmVolume));

      if (tracks.length > 0) {
        const lastUrl =
          typeof window !== "undefined" ? window.localStorage.getItem("kw_tiktok_last_bgm") : null;
        const match =
          (def?.defaultBgmUrl && tracks.find((t: { url: string; name: string }) => t.url === def.defaultBgmUrl)) ||
          tracks.find((t: { url: string; name: string }) => t.url === lastUrl) ||
          tracks[0];
        setBgmUrl((prev) => prev || match.url);
        setBgmName((prev) => prev || match.name);
      }
    });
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

  const selectedFiles = uploadedFiles.filter((f) => f.selected);
  const isMontageUpload =
    selectedFiles.length > 1 ||
    (selectedFiles.length === 1 && selectedFiles[0].kind === "IMAGE");
  const hasPhotoUpload = selectedFiles.some((f) => f.kind === "IMAGE");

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
      setBgmTracks((prev) => [
        { url: j.data.url, name: file.name, size: file.size },
        ...prev.filter((t) => t.url !== j.data.url),
      ]);
      if (typeof window !== "undefined") {
        window.localStorage.setItem("kw_tiktok_last_bgm", j.data.url);
      }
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
    if (!effectiveBrief && selectedFiles.length === 0) {
      setAiError("Unggah & centang foto/video atau isi catatan topik singkat terlebih dahulu.");
      return;
    }

    setGeneratingDraft(true);
    try {
      const firstVideo = selectedFiles.find((f) => f.kind === "VIDEO")?.url;
      const res = await fetch("/api/tiktok/clip-ai-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brief: effectiveBrief,
          fileNames: selectedFiles.map((f) => f.name),
          selectedMedia: selectedFiles.map((f) => ({ url: f.url, kind: f.kind, name: f.name })),
          localVideoUrl: firstVideo,
          categoryHint: categoryLabel.trim() || undefined,
          availableCategories: rubrikList.map((r) => r.name.toUpperCase()),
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
      if (j.data.mainScript) setMainScript(j.data.mainScript);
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
    if (selectedFiles.length === 0) {
      setError("Centang minimal 1 foto atau video yang ingin diklip/digabung.");
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        mode: "DIRECT",
        autoSplit: false,
        frameStyle: "FULL_VERTICAL",
        reframe: true,
        burnCaptions,
        targetLengthSec: 48,
        categoryLabel: categoryLabel.trim() || "BERITA VIDEO",
        sourceCredit: sourceCredit.trim() || null,
        videoTitle: headline.trim() || null,
        introScript: introScript.trim() || null,
        mainScript: mainScript.trim() || null,
        contentNotes: aiBrief.trim() ? aiBrief.trim().slice(0, 1500) : null,
        closingScript: closingScript.trim() || null,
        voVoice,
        bgmUrl: bgmUrl || null,
        bgmVolume: bgmUrl ? Math.max(0.05, Math.min(0.8, bgmVolume / 100)) : null,
        caption: caption.trim() || null,
        hashtags: hashtags.trim() || null,
        rightsBasis: rightsBasis.trim() || null,
        localFiles: selectedFiles.map((f) => ({ url: f.url, kind: f.kind })),
      };
      if (hasPhotoUpload) payload.photoDurationSec = photoDurationSec;
      if (typeof window !== "undefined" && bgmUrl) {
        window.localStorage.setItem("kw_tiktok_last_bgm", bgmUrl);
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
    setUploadedFiles([]);
    setHeadline("");
    setIntroScript("");
    setMainScript("");
    setClosingScript("");
    setVoVoice("kore");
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
              <strong>Upload langsung foto &amp; video</strong> (MP4/MOV/WebM/JPG/PNG/WebP, maks 50 file).
              Otomatis dibungkus frame editorial 9:16 <strong>≤ 60 detik</strong> dengan VO hook intro &amp; closing,
              opsional backsong &amp; caption bergerak, siap preview sebelum publish.
            </span>
          </div>

          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">{error}</div>
          )}

          {!jobId && (
            <>
              {/* Direct media upload */}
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

              {/* Format info (always full-screen portrait 9:16, max 60s) */}
              <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2.5 text-xs text-blue-900 space-y-2">
                <p className="font-bold">
                  Format Otomatis: Full Portrait 9:16 • Maks. 60 Detik
                  {selectedFiles.length > 0 ? ` (${selectedFiles.length} media dipilih)` : ""}
                </p>
                <p className="text-[11px] text-blue-800">
                  Foto/video otomatis tampil <strong>penuh layar tanpa blur kiri/kanan</strong>, dilengkapi
                  Opening VO, Konten Tengah (VO + teks atau suara asli + Whisper), Closing VO, dan audio seimbang.
                </p>
                {hasPhotoUpload && (
                  <div className="flex items-center gap-2">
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

              {/* Voice-to-Text & Saved Backsong library */}
              <div className="space-y-2.5">
                <label className="flex items-start gap-2 rounded-md border border-stone-200 bg-stone-50/70 px-3 py-2 text-xs text-txt-primary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={burnCaptions}
                    onChange={(e) => setBurnCaptions(e.target.checked)}
                    className="mt-0.5 rounded border-stone-300"
                  />
                  <span>
                    <strong>Render Voice-to-Text dari Video Upload (Whisper)</strong>
                    <span className="block text-[10px] text-txt-muted">
                      {burnCaptions
                        ? "Aktif: suara asli video dipertahankan + subtitle Whisper dari ucapan video (VO tengah dilewati agar tidak tabrakan)."
                        : "Nonaktif: video yang diupload otomatis di-mute, diganti VO + teks isi konten (tengah) agar tidak tabrakan dengan musik & Voice Over."}
                    </span>
                  </span>
                </label>
                <div className="rounded-md border border-stone-200 bg-stone-50/70 p-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-txt-primary">
                      <Music2 size={13} className="text-primary" /> Backsong Tersimpan (Otomatis)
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
                      {uploadingBgm ? "Mengunggah…" : "+ Upload Lagu Baru"}
                    </label>
                  </div>
                  {bgmTracks.length > 0 && (
                    <select
                      value={bgmUrl || ""}
                      onChange={(e) => {
                        const val = e.target.value || null;
                        setBgmUrl(val);
                        const found = bgmTracks.find((t) => t.url === val);
                        setBgmName(found?.name || "");
                        if (typeof window !== "undefined") {
                          if (val) window.localStorage.setItem("kw_tiktok_last_bgm", val);
                          else window.localStorage.removeItem("kw_tiktok_last_bgm");
                        }
                      }}
                      className="input w-full bg-white text-xs"
                    >
                      <option value="">— Tanpa Backsong —</option>
                      {bgmTracks.map((t) => (
                        <option key={t.url} value={t.url}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {bgmUrl ? (
                    <div className="space-y-1.5">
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
                      Lagu yang di-upload otomatis tersimpan permanen di server — tidak perlu upload ulang di video berikutnya.
                    </p>
                  )}
                </div>
              </div>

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
                      VO &amp; Teks Isi Konten — Tengah{" "}
                      <span className={burnCaptions ? "text-amber-700 font-normal" : "text-emerald-700 font-normal"}>
                        {burnCaptions
                          ? "(dilewati karena mode Voice-to-Text suara asli video aktif)"
                          : "(aktif — video asli di-mute, teks & VO diambil dari catatan/konteks)"}
                      </span>
                    </label>
                    <textarea
                      rows={3}
                      value={mainScript}
                      onChange={(e) => setMainScript(e.target.value)}
                      placeholder="Otomatis diringkas dari Catatan / Konteks di atas saat klik Generate AI (atau ketik manual narasi untuk bagian tengah video/foto)"
                      className={`input w-full text-xs leading-relaxed ${burnCaptions ? "bg-stone-100 opacity-70" : "bg-white"}`}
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
                  <label className="mb-1 block text-xs font-medium text-txt-secondary">Rubrik / Kategori</label>
                  {rubrikList.length > 0 ? (
                    <select
                      value={categoryLabel}
                      onChange={(e) => setCategoryLabel(e.target.value)}
                      className="input w-full bg-white text-sm"
                    >
                      {!rubrikList.some((r) => r.name.toUpperCase() === categoryLabel.toUpperCase()) &&
                        categoryLabel && <option value={categoryLabel}>{categoryLabel}</option>}
                      {rubrikList.map((r) => (
                        <option key={r.id} value={r.name.toUpperCase()}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={categoryLabel}
                      onChange={(e) => setCategoryLabel(e.target.value)}
                      placeholder="BERITA VIDEO"
                      className="input w-full text-sm"
                    />
                  )}
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-txt-secondary">Kredit Sumber (Sumber: ...)</label>
                  <input
                    type="text"
                    value={sourceCredit}
                    onChange={(e) => setSourceCredit(e.target.value)}
                    placeholder="mis. Humas Pemkot / Antara"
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
                  ? `Gabung ${selectedFiles.length} Media → Portrait 9:16`
                  : "Buat Video Portrait 9:16"}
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

const MIN_ARTICLE_IMAGES = 5;

interface ArticleSummaryItem {
  id: string;
  title: string;
  slug: string;
  excerpt: string | null;
  featuredImage: string | null;
  publishedAt: string | null;
  category: { name: string } | null;
}

interface ArticleDetailData extends ArticleSummaryItem {
  bodySummary: string;
  extractedImages: string[];
}

interface ArticleImageItem {
  url: string;
  name: string;
  fromArticle: boolean;
}

function ArticleToTiktokModal({
  open,
  onClose,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [articleQuery, setArticleQuery] = useState("");
  const [articles, setArticles] = useState<ArticleSummaryItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [loadingArticle, setLoadingArticle] = useState(false);
  const [selectedArticle, setSelectedArticle] = useState<ArticleDetailData | null>(null);

  const [images, setImages] = useState<ArticleImageItem[]>([]);
  const [uploadingImages, setUploadingImages] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState("");

  const [rubrikList, setRubrikList] = useState<Array<{ id: string; name: string; slug: string }>>([]);
  const [categoryLabel, setCategoryLabel] = useState("");
  const [headline, setHeadline] = useState("");
  const [introScript, setIntroScript] = useState("");
  const [mainScript, setMainScript] = useState("");
  const [closingScript, setClosingScript] = useState("");
  const [caption, setCaption] = useState("");
  const [hashtags, setHashtags] = useState("kartawarta,beritaterkini,infobandung,fyp");
  const [sourceCredit, setSourceCredit] = useState("Kartawarta");
  const [voVoice, setVoVoice] = useState<"kore" | "iapetus" | "aoede" | "charon" | "fenrir" | "puck">("kore");

  const [bgmUrl, setBgmUrl] = useState<string | null>(null);
  const [bgmName, setBgmName] = useState("");
  const [bgmTracks, setBgmTracks] = useState<Array<{ url: string; name: string; size?: number }>>([]);
  const [bgmVolume, setBgmVolume] = useState(22);
  const [uploadingBgm, setUploadingBgm] = useState(false);

  const [generatingAi, setGeneratingAi] = useState(false);
  const [aiError, setAiError] = useState("");
  const [aiInfo, setAiInfo] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<YtJobStatus | null>(null);

  const fetchArticles = useCallback(async (q: string) => {
    setSearching(true);
    try {
      const res = await fetch(`/api/tiktok/articles?q=${encodeURIComponent(q.trim())}`);
      const j = await res.json();
      if (res.ok && j.success && Array.isArray(j.data)) {
        setArticles(j.data as ArticleSummaryItem[]);
      }
    } catch {
      /* ignore */
    } finally {
      setSearching(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    fetchArticles("");
    Promise.all([
      fetch("/api/categories").then((r) => r.json()).catch(() => ({})),
      fetch("/api/tiktok/defaults").then((r) => r.json()).catch(() => ({})),
      fetch("/api/tiktok/bgm").then((r) => r.json()).catch(() => ({})),
    ]).then(([catRes, defRes, bgmRes]) => {
      setRubrikList(Array.isArray(catRes?.data) ? catRes.data : []);
      const def = defRes?.success ? defRes.data : null;
      const tracks = Array.isArray(bgmRes?.data?.tracks) ? bgmRes.data.tracks : [];
      setBgmTracks(tracks);
      if (def?.defaultVoVoice) setVoVoice(def.defaultVoVoice);
      if (def?.defaultSourceCredit) setSourceCredit(def.defaultSourceCredit);
      if (def?.defaultHashtags) setHashtags(def.defaultHashtags);
      if (def?.defaultClosingScript) setClosingScript((prev) => prev || def.defaultClosingScript);
      if (def?.defaultBgmVolume) setBgmVolume(Number(def.defaultBgmVolume));
      if (tracks.length > 0) {
        const lastUrl =
          typeof window !== "undefined" ? window.localStorage.getItem("kw_tiktok_last_bgm") : null;
        const match =
          (def?.defaultBgmUrl && tracks.find((t: { url: string; name: string }) => t.url === def.defaultBgmUrl)) ||
          tracks.find((t: { url: string; name: string }) => t.url === lastUrl) ||
          tracks[0];
        setBgmUrl((prev) => prev || match.url);
        setBgmName((prev) => prev || match.name);
      }
    });
  }, [open, fetchArticles]);

  useEffect(() => {
    if (!open || selectedArticle) return;
    const t = setTimeout(() => fetchArticles(articleQuery), 300);
    return () => clearTimeout(t);
  }, [open, articleQuery, selectedArticle, fetchArticles]);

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

  const selectArticle = async (item: ArticleSummaryItem) => {
    setLoadingArticle(true);
    setError("");
    setAiError("");
    setAiInfo("");
    try {
      const res = await fetch(`/api/tiktok/articles?id=${encodeURIComponent(item.id)}`);
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || "Gagal memuat detail artikel");
      const detail = j.data as ArticleDetailData;
      setSelectedArticle(detail);
      setHeadline(detail.title.slice(0, 120));
      setCategoryLabel((detail.category?.name || "BERITA VIDEO").toUpperCase());
      setSourceCredit("Kartawarta");
      setIntroScript("");
      setMainScript(
        detail.excerpt
          ? detail.excerpt.trim().slice(0, 560)
          : detail.bodySummary.slice(0, 420),
      );
      setClosingScript("Bagaimana pendapatmu? Komen dan baca lengkapnya di kartawarta.com!");
      setCaption(
        [
          detail.title,
          detail.excerpt || "",
          `Baca selengkapnya di kartawarta.com\nSumber: Kartawarta`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
      setImages(
        (detail.extractedImages || []).map((url, idx) => ({
          url,
          name: idx === 0 ? "Foto Utama Artikel" : `Gambar Artikel #${idx + 1}`,
          fromArticle: true,
        })),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memuat artikel");
    } finally {
      setLoadingArticle(false);
    }
  };

  const handleUploadSupportingImages = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).filter((f) =>
      /^image\/(jpeg|jpg|png|webp)$/i.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name),
    );
    if (files.length === 0) {
      setError("Hanya file gambar (JPG, PNG, WebP) yang didukung.");
      return;
    }
    const remainingSlots = Math.max(0, 50 - images.length);
    const toUpload = files.slice(0, remainingSlots);
    if (toUpload.length === 0) {
      setError("Maksimal 50 gambar per video.");
      return;
    }

    setUploadingImages(true);
    setError("");
    const added: ArticleImageItem[] = [];
    try {
      for (let i = 0; i < toUpload.length; i++) {
        const f = toUpload[i];
        setUploadProgressText(`Mengunggah ${i + 1}/${toUpload.length}: ${f.name}`);
        const fd = new FormData();
        fd.append("file", f);
        fd.append("target", "slot");
        const res = await fetch("/api/tiktok/upload", { method: "POST", body: fd });
        const j = await res.json();
        if (!res.ok || !j.success) {
          throw new Error(j.error || `Gagal unggah ${f.name}`);
        }
        added.push({ url: j.data.url, name: f.name, fromArticle: false });
      }
      setImages((prev) => [...prev, ...added]);
    } catch (e) {
      if (added.length > 0) setImages((prev) => [...prev, ...added]);
      setError(e instanceof Error ? e.message : "Gagal mengunggah gambar pendukung");
    } finally {
      setUploadingImages(false);
      setUploadProgressText("");
    }
  };

  const handleUploadBgm = async (file: File | undefined) => {
    if (!file) return;
    setUploadingBgm(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("target", "bgm");
      const res = await fetch("/api/tiktok/upload", { method: "POST", body: fd });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || "Gagal unggah backsong");
      setBgmUrl(j.data.url);
      setBgmName(file.name);
      setBgmTracks((prev) =>
        [{ url: j.data.url, name: file.name, size: j.data.size }, ...prev.filter((t) => t.url !== j.data.url)],
      );
      if (typeof window !== "undefined") {
        window.localStorage.setItem("kw_tiktok_last_bgm", j.data.url);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal unggah backsong");
    } finally {
      setUploadingBgm(false);
    }
  };

  const moveImage = (idx: number, dir: -1 | 1) => {
    setImages((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const generateAiFromArticle = async () => {
    if (!selectedArticle) return;
    setGeneratingAi(true);
    setAiError("");
    setAiInfo("");
    try {
      const brief = [
        `JUDUL ARTIKEL: ${selectedArticle.title}`,
        selectedArticle.excerpt ? `RINGKASAN: ${selectedArticle.excerpt}` : "",
        selectedArticle.bodySummary ? `ISI ARTIKEL:\n${selectedArticle.bodySummary}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      const res = await fetch("/api/tiktok/clip-ai-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brief,
          selectedMedia: images.slice(0, 6).map((img) => ({
            url: img.url,
            kind: "IMAGE",
            name: img.name,
          })),
          categoryHint: categoryLabel || selectedArticle.category?.name || undefined,
          availableCategories: rubrikList.map((r) => r.name),
          sourceCredit: sourceCredit.trim() || "Kartawarta",
        }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) {
        throw new Error(j.error || `Gagal generate AI (HTTP ${res.status})`);
      }
      if (j.data.headline) setHeadline(j.data.headline);
      if (j.data.introScript) setIntroScript(j.data.introScript);
      if (j.data.mainScript) setMainScript(j.data.mainScript);
      if (j.data.closingScript) setClosingScript(j.data.closingScript);
      if (j.data.caption) setCaption(j.data.caption);
      if (j.data.hashtags) setHashtags(j.data.hashtags);
      if (j.data.categoryLabel) setCategoryLabel(j.data.categoryLabel);
      setAiInfo(
        j.data.usedVision
          ? `Selesai! AI membaca isi artikel + ${j.data.analyzedPhotos} foto (${j.data.provider}).`
          : `Selesai! Naskah dibuat dari isi artikel (${j.data.provider}).`,
      );
    } catch (e) {
      setAiError(e instanceof Error ? e.message : "Gagal generate AI");
    } finally {
      setGeneratingAi(false);
    }
  };

  const submit = async () => {
    if (!selectedArticle) {
      setError("Pilih artikel terlebih dahulu.");
      return;
    }
    if (images.length < MIN_ARTICLE_IMAGES) {
      setError(`Minimal ${MIN_ARTICLE_IMAGES} gambar pendukung wajib ditambahkan (saat ini ${images.length}/${MIN_ARTICLE_IMAGES}).`);
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/tiktok/youtube/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceArticleId: selectedArticle.id,
          localFiles: images.map((img) => ({ url: img.url, kind: "IMAGE" })),
          mode: "DIRECT",
          frameStyle: "FULL_VERTICAL",
          burnCaptions: false,
          photoDurationSec: 5,
          videoTitle: headline.trim() || selectedArticle.title,
          categoryLabel: categoryLabel.trim() || selectedArticle.category?.name || "BERITA VIDEO",
          sourceCredit: sourceCredit.trim() || "Kartawarta",
          introScript: introScript.trim() || null,
          mainScript: mainScript.trim() || null,
          contentNotes: selectedArticle.excerpt || selectedArticle.bodySummary.slice(0, 1200) || null,
          closingScript: closingScript.trim() || null,
          voVoice,
          bgmUrl: bgmUrl || null,
          bgmVolume: bgmUrl ? bgmVolume / 100 : null,
          caption: caption.trim() || null,
          hashtags: hashtags.trim() || null,
          rightsBasis: `artikel:${selectedArticle.slug}`,
        }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) {
        throw new Error(j.error || "Gagal memulai pembuatan video");
      }
      setJobId(j.data.jobId);
      setJob({ status: "QUEUED", stage: null, progress: 0, resultContentIds: [], contents: [] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal membuat video dari artikel");
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    setSelectedArticle(null);
    setImages([]);
    setHeadline("");
    setIntroScript("");
    setMainScript("");
    setClosingScript("");
    setCaption("");
    setAiError("");
    setAiInfo("");
    setError("");
    setJobId(null);
    setJob(null);
  };

  const close = () => {
    if (!jobId || job?.status === "SUCCEEDED" || job?.status === "FAILED") {
      reset();
    }
    onClose();
  };

  const running = Boolean(jobId && job?.status !== "SUCCEEDED" && job?.status !== "FAILED");
  const missingCount = Math.max(0, MIN_ARTICLE_IMAGES - images.length);
  const meetsMinImages = images.length >= MIN_ARTICLE_IMAGES;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Newspaper size={18} className="text-primary" />
            <div>
              <h2 className="text-sm font-bold text-txt-primary">Buat Konten TikTok dari Artikel</h2>
              <p className="text-[11px] text-txt-muted">
                Format Portrait 9:16 • Wajib minimal {MIN_ARTICLE_IMAGES} gambar pendukung + VO Intro/Tengah/Closing
              </p>
            </div>
          </div>
          <button onClick={close} className="rounded-md p-1.5 text-txt-muted hover:bg-surface-container">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {jobId ? (
            <div className="space-y-4 py-4">
              <div className="flex items-center gap-3">
                {job?.status === "SUCCEEDED" ? (
                  <CheckCircle2 size={24} className="text-emerald-600" />
                ) : job?.status === "FAILED" ? (
                  <AlertCircle size={24} className="text-red-600" />
                ) : (
                  <Loader2 size={24} className="animate-spin text-primary" />
                )}
                <div>
                  <p className="text-sm font-bold text-txt-primary">
                    {job?.status === "SUCCEEDED"
                      ? "Video TikTok 9:16 dari Artikel Selesai!"
                      : job?.status === "FAILED"
                        ? "Pembuatan Video Gagal"
                        : YT_STAGE_LABEL[job?.stage || ""] || "Menyiapkan antrean render..."}
                  </p>
                  <p className="text-xs text-txt-muted">
                    {job?.status === "SUCCEEDED"
                      ? "Video siap di-preview di daftar konten."
                      : job?.status === "FAILED"
                        ? job.errorMessage || "Terjadi kesalahan saat merender."
                        : `Progress ${job?.progress ?? 0}%`}
                  </p>
                </div>
              </div>
              {running && (
                <div className="h-2 w-full overflow-hidden rounded-full bg-surface-tertiary">
                  <div
                    className="h-full bg-primary transition-all duration-500"
                    style={{ width: `${Math.max(6, job?.progress ?? 0)}%` }}
                  />
                </div>
              )}
            </div>
          ) : !selectedArticle ? (
            <div className="space-y-3">
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-txt-muted" />
                <input
                  type="text"
                  value={articleQuery}
                  onChange={(e) => setArticleQuery(e.target.value)}
                  placeholder="Cari judul artikel yang sudah terbit..."
                  className="input w-full pl-9 text-sm"
                  autoFocus
                />
              </div>
              {searching || loadingArticle ? (
                <div className="flex items-center justify-center py-10 text-xs text-txt-muted gap-2">
                  <Loader2 size={16} className="animate-spin text-primary" />
                  {loadingArticle ? "Memuat isi & gambar artikel..." : "Mencari artikel..."}
                </div>
              ) : articles.length === 0 ? (
                <p className="py-8 text-center text-xs text-txt-muted">Tidak ada artikel PUBLISHED yang cocok.</p>
              ) : (
                <ul className="divide-y divide-border rounded-lg border border-border overflow-hidden">
                  {articles.map((art) => (
                    <li key={art.id}>
                      <button
                        type="button"
                        onClick={() => selectArticle(art)}
                        className="flex w-full items-center gap-3 p-3 text-left transition hover:bg-surface-container-low"
                      >
                        {art.featuredImage ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={art.featuredImage}
                            alt=""
                            className="h-12 w-16 shrink-0 rounded object-cover bg-stone-100"
                          />
                        ) : (
                          <div className="flex h-12 w-16 shrink-0 items-center justify-center rounded bg-stone-100 text-txt-muted">
                            <ImageIcon size={16} />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="line-clamp-2 text-xs font-semibold text-txt-primary">{art.title}</p>
                          <p className="mt-0.5 text-[10px] text-txt-muted">
                            {art.category?.name || "Umum"}
                            {art.publishedAt ? ` • ${formatRelative(art.publishedAt)}` : ""}
                          </p>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Selected article summary */}
              <div className="flex items-start justify-between gap-3 rounded-lg border border-border bg-surface-container-low p-3">
                <div className="min-w-0">
                  <span className="inline-block rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary">
                    {selectedArticle.category?.name || "BERITA"}
                  </span>
                  <p className="mt-1 text-xs font-bold text-txt-primary line-clamp-2">{selectedArticle.title}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedArticle(null)}
                  className="shrink-0 text-[11px] font-semibold text-primary hover:underline"
                >
                  Ganti Artikel
                </button>
              </div>

              {/* Mandatory minimum 5 supporting images */}
              <div
                className={`rounded-lg border p-3 space-y-3 ${
                  meetsMinImages
                    ? "border-emerald-200 bg-emerald-50/50"
                    : "border-amber-300 bg-amber-50/70"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-txt-primary">
                      Gambar Pendukung Konteks TikTok ({images.length}/{MIN_ARTICLE_IMAGES} minimal)
                    </p>
                    <p className={`text-[11px] ${meetsMinImages ? "text-emerald-700" : "text-amber-800"}`}>
                      {meetsMinImages
                        ? `Syarat terpenuhi! ${images.length} gambar akan dibagi merata mengikuti durasi VO tengah.`
                        : `Artikel ini baru punya ${images.length} gambar. Wajib tambahkan minimal ${missingCount} gambar pendukung lagi (JPG/PNG/WebP).`}
                    </p>
                  </div>
                  <label className="btn-primary flex cursor-pointer items-center gap-1.5 px-3 py-1.5 text-xs">
                    {uploadingImages ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                    {uploadingImages ? "Mengunggah..." : "+ Upload Gambar"}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      multiple
                      disabled={uploadingImages}
                      className="hidden"
                      onChange={(e) => {
                        handleUploadSupportingImages(e.target.files);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>

                {uploadProgressText && (
                  <p className="text-[11px] font-medium text-primary">{uploadProgressText}</p>
                )}

                {images.length > 0 && (
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                    {images.map((img, idx) => (
                      <div
                        key={`${img.url}-${idx}`}
                        className="group relative overflow-hidden rounded-md border border-border bg-white"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={img.url} alt={img.name} className="h-20 w-full object-cover" />
                        <span className="absolute left-1 top-1 rounded bg-black/70 px-1 text-[9px] font-bold text-white">
                          #{idx + 1}
                        </span>
                        {img.fromArticle && (
                          <span className="absolute bottom-1 left-1 rounded bg-primary/85 px-1 text-[8px] font-bold text-white">
                            Artikel
                          </span>
                        )}
                        <div className="absolute right-1 top-1 flex gap-0.5 opacity-90">
                          <button
                            type="button"
                            onClick={() => moveImage(idx, -1)}
                            disabled={idx === 0}
                            className="rounded bg-black/70 p-0.5 text-white disabled:opacity-30"
                            title="Geser kiri"
                          >
                            <ArrowUp size={10} className="-rotate-90" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveImage(idx, 1)}
                            disabled={idx === images.length - 1}
                            className="rounded bg-black/70 p-0.5 text-white disabled:opacity-30"
                            title="Geser kanan"
                          >
                            <ArrowDown size={10} className="-rotate-90" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                            className="rounded bg-red-600/90 p-0.5 text-white"
                            title="Hapus gambar"
                          >
                            <X size={10} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* AI Draft generator */}
              <div className="rounded-lg border border-primary/25 bg-primary/5 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-primary">Generate Naskah VO, Headline &amp; Caption dengan AI</p>
                    <p className="text-[10px] text-txt-muted">
                      AI membaca isi lengkap artikel + gambar pendukung untuk menyusun hook, VO tengah, closing, dan caption.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={generateAiFromArticle}
                    disabled={generatingAi}
                    className="btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50"
                  >
                    {generatingAi ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                    {generatingAi ? "Menyusun..." : "Generate AI dari Artikel"}
                  </button>
                </div>
                {aiInfo && <p className="text-[11px] font-medium text-emerald-700">{aiInfo}</p>}
                {aiError && <p className="text-[11px] font-medium text-red-600">{aiError}</p>}
              </div>

              {/* Editable fields */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-txt-secondary">Rubrik / Kategori</label>
                  <select
                    value={categoryLabel}
                    onChange={(e) => setCategoryLabel(e.target.value)}
                    className="input w-full text-xs"
                  >
                    {categoryLabel && !rubrikList.some((r) => r.name.toUpperCase() === categoryLabel.toUpperCase()) && (
                      <option value={categoryLabel}>{categoryLabel}</option>
                    )}
                    {rubrikList.map((r) => (
                      <option key={r.id} value={r.name.toUpperCase()}>
                        {r.name.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-txt-secondary">Kredit Sumber</label>
                  <input
                    type="text"
                    value={sourceCredit}
                    onChange={(e) => setSourceCredit(e.target.value)}
                    className="input w-full text-xs"
                    placeholder="Kartawarta"
                  />
                </div>
                <div className="col-span-2">
                  <label className="mb-1 block text-xs font-medium text-txt-secondary">Headline di Frame Video</label>
                  <input
                    type="text"
                    value={headline}
                    onChange={(e) => setHeadline(e.target.value)}
                    className="input w-full text-sm"
                  />
                </div>

                {/* VO Section */}
                <div className="col-span-2 rounded-lg border border-primary/25 bg-primary/5 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-primary">Voice-Over Intro, Tengah &amp; Closing</span>
                    <select
                      value={voVoice}
                      onChange={(e) => setVoVoice(e.target.value as typeof voVoice)}
                      className="input w-auto bg-white px-2 py-1 text-[11px]"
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
                      VO Hook Pembuka / Clickbait
                    </label>
                    <textarea
                      rows={2}
                      value={introScript}
                      onChange={(e) => setIntroScript(e.target.value)}
                      placeholder="Otomatis dibuat jika dikosongkan"
                      className="input w-full bg-white text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-txt-secondary">
                      VO &amp; Teks Isi Konten — Tengah (otomatis menyetel durasi seluruh gambar)
                    </label>
                    <textarea
                      rows={3}
                      value={mainScript}
                      onChange={(e) => setMainScript(e.target.value)}
                      className="input w-full bg-white text-xs leading-relaxed"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-txt-secondary">
                      VO Penutup Singkat / Closing
                    </label>
                    <textarea
                      rows={2}
                      value={closingScript}
                      onChange={(e) => setClosingScript(e.target.value)}
                      className="input w-full bg-white text-xs"
                    />
                  </div>
                </div>

                {/* Backsong (shared permanent library) */}
                <div className="col-span-2 rounded-lg border border-border bg-surface-container-low p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-txt-primary">
                      <Music2 size={13} className="text-primary" />
                      Backsong / Musik Latar
                    </span>
                    <label className="cursor-pointer rounded border border-border bg-white px-2 py-1 text-[11px] font-medium text-txt-primary hover:bg-stone-50">
                      {uploadingBgm ? "Mengunggah..." : "+ Upload Lagu Baru"}
                      <input
                        type="file"
                        accept="audio/mpeg,audio/mp3,audio/mp4,audio/m4a,audio/wav,audio/aac"
                        className="hidden"
                        disabled={uploadingBgm}
                        onChange={(e) => {
                          handleUploadBgm(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={bgmUrl || ""}
                      onChange={(e) => {
                        const val = e.target.value || null;
                        setBgmUrl(val);
                        const match = bgmTracks.find((t) => t.url === val);
                        setBgmName(match?.name || "");
                        if (val && typeof window !== "undefined") {
                          window.localStorage.setItem("kw_tiktok_last_bgm", val);
                        }
                      }}
                      className="input flex-1 text-xs bg-white"
                    >
                      <option value="">Tanpa Backsong</option>
                      {bgmTracks.map((t) => (
                        <option key={t.url} value={t.url}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    {bgmUrl && (
                      <div className="flex items-center gap-1.5 text-[11px] text-txt-secondary">
                        <span>Vol {bgmVolume}%</span>
                        <input
                          type="range"
                          min={5}
                          max={60}
                          value={bgmVolume}
                          onChange={(e) => setBgmVolume(Number(e.target.value))}
                          className="w-20"
                        />
                      </div>
                    )}
                  </div>
                  {bgmName && bgmUrl && <p className="text-[10px] text-txt-muted">Aktif: {bgmName}</p>}
                </div>

                <div className="col-span-2">
                  <label className="mb-1 block text-xs font-medium text-txt-secondary">Caption TikTok / Reels</label>
                  <textarea
                    rows={3}
                    value={caption}
                    onChange={(e) => setCaption(e.target.value)}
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
                    className="input w-full text-xs"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-col gap-2 border-t border-border bg-surface-container-low px-5 py-3">
          {error && !jobId && (
            <div className="flex items-start gap-1.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] text-red-700">
              <AlertCircle size={13} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            {!jobId && selectedArticle && (
              <span
                className={`text-[11px] font-semibold ${
                  meetsMinImages ? "text-emerald-700" : "text-amber-700"
                }`}
              >
                {meetsMinImages
                  ? `✓ ${images.length} gambar siap`
                  : `Kurang ${missingCount} gambar lagi (min. ${MIN_ARTICLE_IMAGES})`}
              </span>
            )}
            <div className="ml-auto flex gap-2">
              {!jobId && (
                <>
                  <button onClick={close} className="btn-ghost text-sm" disabled={submitting}>
                    Batal
                  </button>
                  <button
                    onClick={submit}
                    disabled={!selectedArticle || !meetsMinImages || submitting || uploadingImages}
                    className="btn-primary flex items-center gap-1.5 text-sm disabled:opacity-50"
                  >
                    {submitting ? <Loader2 size={14} className="animate-spin" /> : <Newspaper size={14} />}
                    Buat Video 9:16 dari Artikel
                  </button>
                </>
              )}
              {jobId && job?.status === "SUCCEEDED" && (
                <>
                  <button onClick={reset} className="btn-secondary text-sm">
                    Buat dari artikel lain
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
    </div>
  );
}

interface TiktokDefaultsState {
  layoutTheme: "EDITORIAL_NAVY" | "CRIMSON_BREAKING" | "DARK_MINIMAL";
  showHeaderBrand: boolean;
  showCategoryBadge: boolean;
  showSourceCredit: boolean;
  brandLabel: string;
  watermarkText: string;
  ctaClosingText: string;
  captionHighlightColor: "#FACC15" | "#38BDF8" | "#4ADE80" | "#FB7185" | "#FFFFFF";
  captionFontSize: number;
  defaultBgmUrl: string | null;
  defaultBgmVolume: number;
  defaultVoVoice: "kore" | "aoede" | "iapetus" | "charon" | "fenrir" | "puck";
  defaultCategoryLabel: string;
  defaultSourceCredit: string;
  defaultHashtags: string;
  defaultClosingScript: string;
  defaultPhotoDurationSec: number;
  maxTotalDurationSec: number;
}

const THEME_PRESETS: Array<{
  key: TiktokDefaultsState["layoutTheme"];
  label: string;
  desc: string;
  scrim: string;
  bar: string;
  badge: string;
}> = [
  {
    key: "EDITORIAL_NAVY",
    label: "Editorial Navy",
    desc: "Navy gelap + aksen merah & kuning",
    scrim: "#001530",
    bar: "#e11d48",
    badge: "#b7102a",
  },
  {
    key: "CRIMSON_BREAKING",
    label: "Crimson Breaking",
    desc: "Merah marun tegas (Breaking News)",
    scrim: "#24060d",
    bar: "#ef4444",
    badge: "#dc2626",
  },
  {
    key: "DARK_MINIMAL",
    label: "Dark Minimal",
    desc: "Hitam elegan + aksen kuning",
    scrim: "#0b0f17",
    bar: "#facc15",
    badge: "#1f2937",
  },
];

const HIGHLIGHT_SWATCHES: Array<{ hex: TiktokDefaultsState["captionHighlightColor"]; name: string }> = [
  { hex: "#FACC15", name: "Kuning" },
  { hex: "#38BDF8", name: "Biru Muda" },
  { hex: "#4ADE80", name: "Hijau" },
  { hex: "#FB7185", name: "Merah Muda" },
  { hex: "#FFFFFF", name: "Putih" },
];

function TiktokDefaultsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [form, setForm] = useState<TiktokDefaultsState>({
    layoutTheme: "EDITORIAL_NAVY",
    showHeaderBrand: true,
    showCategoryBadge: true,
    showSourceCredit: true,
    brandLabel: "KARTAWARTA",
    watermarkText: "kartawarta.com",
    ctaClosingText: "Ikuti @kartawarta • Tulis pendapatmu di komentar",
    captionHighlightColor: "#FACC15",
    captionFontSize: 54,
    defaultBgmUrl: null,
    defaultBgmVolume: 22,
    defaultVoVoice: "kore",
    defaultCategoryLabel: "",
    defaultSourceCredit: "Kartawarta",
    defaultHashtags: "kartawarta,beritaterkini,infobandung,fyp",
    defaultClosingScript: "Menurut kamu gimana? Komen sekarang dan cek detailnya di kartawarta.com!",
    defaultPhotoDurationSec: 4,
    maxTotalDurationSec: 60,
  });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState("");
  const [previewTab, setPreviewTab] = useState<"opening" | "main" | "closing">("main");
  const [bgmTracks, setBgmTracks] = useState<Array<{ url: string; name: string; size?: number }>>([]);
  const [uploadingBgm, setUploadingBgm] = useState(false);
  const [rubrikList, setRubrikList] = useState<Array<{ id: string; name: string; slug: string }>>([]);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError("");
    setSavedNotice("");
    Promise.all([
      fetch("/api/tiktok/defaults").then((r) => r.json()).catch(() => ({})),
      fetch("/api/tiktok/bgm").then((r) => r.json()).catch(() => ({})),
      fetch("/api/categories").then((r) => r.json()).catch(() => ({})),
    ])
      .then(([defRes, bgmRes, catRes]) => {
        if (defRes?.success && defRes.data) {
          setForm((prev) => ({ ...prev, ...defRes.data }));
        }
        setBgmTracks(Array.isArray(bgmRes?.data?.tracks) ? bgmRes.data.tracks : []);
        setRubrikList(Array.isArray(catRes?.data) ? catRes.data : []);
      })
      .finally(() => setLoading(false));
  }, [open]);

  if (!open) return null;

  const activeTheme = THEME_PRESETS.find((t) => t.key === form.layoutTheme) || THEME_PRESETS[0];

  const handleUploadBgm = async (file: File | undefined) => {
    if (!file) return;
    setUploadingBgm(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("target", "bgm");
      const res = await fetch("/api/tiktok/upload", { method: "POST", body: fd });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || "Gagal upload backsong");
      setBgmTracks((prev) => [
        { url: j.data.url, name: file.name, size: j.data.size },
        ...prev.filter((t) => t.url !== j.data.url),
      ]);
      setForm((prev) => ({ ...prev, defaultBgmUrl: j.data.url }));
      if (typeof window !== "undefined") {
        window.localStorage.setItem("kw_tiktok_last_bgm", j.data.url);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal upload backsong");
    } finally {
      setUploadingBgm(false);
    }
  };

  const handleDeleteBgm = async (url: string) => {
    if (!confirm("Hapus lagu backsong ini dari library server?")) return;
    try {
      const res = await fetch("/api/tiktok/bgm", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      if (!res.ok) throw new Error("Gagal menghapus backsong");
      setBgmTracks((prev) => prev.filter((t) => t.url !== url));
      if (form.defaultBgmUrl === url) {
        setForm((prev) => ({ ...prev, defaultBgmUrl: null }));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal menghapus backsong");
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setError("");
    setSavedNotice("");
    try {
      const res = await fetch("/api/tiktok/defaults", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || "Gagal menyimpan pengaturan umum");
      setForm((prev) => ({ ...prev, ...j.data }));
      if (form.defaultBgmUrl && typeof window !== "undefined") {
        window.localStorage.setItem("kw_tiktok_last_bgm", form.defaultBgmUrl);
      }
      setSavedNotice("Pengaturan umum disimpan! Semua video baru dari Clipper Video & Dari Artikel otomatis memakai pengaturan ini.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal menyimpan pengaturan umum");
    } finally {
      setSaving(false);
    }
  };

  const previewBadgeText = (form.defaultCategoryLabel || "HUKUM").toUpperCase().slice(0, 14);
  const previewBrand = (form.brandLabel || "KARTAWARTA").toUpperCase().slice(0, 20);
  const previewFontPx = form.captionFontSize >= 60 ? 12 : form.captionFontSize <= 48 ? 9.5 : 10.5;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div className="flex items-center gap-2">
            <SlidersHorizontal size={18} className="text-primary" />
            <div>
              <h2 className="text-sm font-bold text-txt-primary">Pengaturan Umum Konten TikTok</h2>
              <p className="text-[11px] text-txt-muted">
                Default global untuk backsong, template frame/layout, subtitle, suara VO, watermark &amp; durasi video.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="rounded-md p-1.5 text-txt-muted hover:bg-surface-container">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="flex items-center justify-center py-16 text-xs text-txt-muted gap-2">
              <Loader2 size={16} className="animate-spin text-primary" />
              Memuat pengaturan...
            </div>
          ) : (
            <div className="grid gap-5 lg:grid-cols-12">
              {/* Left: Controls (8 cols) */}
              <div className="space-y-4 lg:col-span-8">
                {/* 1. Template Frame & Layout */}
                <section className="rounded-lg border border-border bg-surface-container-low p-3.5 space-y-3">
                  <h3 className="text-xs font-bold text-txt-primary">1. Template Frame / Layout Portrait 9:16</h3>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {THEME_PRESETS.map((t) => (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => setForm((p) => ({ ...p, layoutTheme: t.key }))}
                        className={`rounded-lg border p-2.5 text-left transition ${
                          form.layoutTheme === t.key
                            ? "border-primary bg-white ring-2 ring-primary/20"
                            : "border-border bg-white/70 hover:bg-white"
                        }`}
                      >
                        <div className="mb-1.5 flex items-center gap-1.5">
                          <span className="h-3.5 w-3.5 rounded-full border border-white/40" style={{ background: t.scrim }} />
                          <span className="h-3.5 w-3.5 rounded-full" style={{ background: t.badge }} />
                          <span className="h-3.5 w-3.5 rounded-full" style={{ background: t.bar }} />
                        </div>
                        <p className="text-[11px] font-bold text-txt-primary">{t.label}</p>
                        <p className="text-[10px] text-txt-muted">{t.desc}</p>
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-4 pt-1 text-xs">
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={form.showHeaderBrand}
                        onChange={(e) => setForm((p) => ({ ...p, showHeaderBrand: e.target.checked }))}
                        className="h-3.5 w-3.5 rounded border-border"
                      />
                      Tampilkan Brand Kiri Atas
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={form.showCategoryBadge}
                        onChange={(e) => setForm((p) => ({ ...p, showCategoryBadge: e.target.checked }))}
                        className="h-3.5 w-3.5 rounded border-border"
                      />
                      Tampilkan Pil Rubrik Kanan Atas
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={form.showSourceCredit}
                        onChange={(e) => setForm((p) => ({ ...p, showSourceCredit: e.target.checked }))}
                        className="h-3.5 w-3.5 rounded border-border"
                      />
                      Tampilkan Kredit Sumber
                    </label>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-txt-secondary">Teks Brand (Header &amp; Closing)</label>
                      <input
                        type="text"
                        value={form.brandLabel}
                        onChange={(e) => setForm((p) => ({ ...p, brandLabel: e.target.value }))}
                        maxLength={32}
                        className="input w-full bg-white text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-txt-secondary">Watermark Bawah Kanan</label>
                      <input
                        type="text"
                        value={form.watermarkText}
                        onChange={(e) => setForm((p) => ({ ...p, watermarkText: e.target.value }))}
                        maxLength={48}
                        placeholder="kartawarta.com"
                        className="input w-full bg-white text-xs"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] font-medium text-txt-secondary">Teks Ajakan (CTA) di Layar Closing</label>
                      <input
                        type="text"
                        value={form.ctaClosingText}
                        onChange={(e) => setForm((p) => ({ ...p, ctaClosingText: e.target.value }))}
                        maxLength={90}
                        className="input w-full bg-white text-xs"
                      />
                    </div>
                  </div>
                </section>

                {/* 2. Subtitle / Teks Berjalan */}
                <section className="rounded-lg border border-border bg-surface-container-low p-3.5 space-y-2.5">
                  <h3 className="text-xs font-bold text-txt-primary">2. Gaya Teks Berjalan (Subtitle VO)</h3>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <span className="mb-1.5 block text-[11px] font-medium text-txt-secondary">Warna Sorotan Kata Aktif</span>
                      <div className="flex items-center gap-2">
                        {HIGHLIGHT_SWATCHES.map((sw) => (
                          <button
                            key={sw.hex}
                            type="button"
                            onClick={() => setForm((p) => ({ ...p, captionHighlightColor: sw.hex }))}
                            title={sw.name}
                            className={`h-7 w-7 rounded-full border-2 transition ${
                              form.captionHighlightColor === sw.hex
                                ? "scale-110 border-primary ring-2 ring-primary/30"
                                : "border-stone-300"
                            }`}
                            style={{ background: sw.hex }}
                          />
                        ))}
                      </div>
                    </div>
                    <div>
                      <span className="mb-1.5 block text-[11px] font-medium text-txt-secondary">Ukuran Font</span>
                      <div className="flex gap-1.5">
                        {[
                          { v: 46, label: "Kecil" },
                          { v: 54, label: "Sedang" },
                          { v: 62, label: "Besar" },
                        ].map((opt) => (
                          <button
                            key={opt.v}
                            type="button"
                            onClick={() => setForm((p) => ({ ...p, captionFontSize: opt.v }))}
                            className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold ${
                              form.captionFontSize === opt.v
                                ? "border-primary bg-primary text-white"
                                : "border-border bg-white text-txt-secondary"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>

                {/* 3. Backsong & Suara VO Default */}
                <section className="rounded-lg border border-border bg-surface-container-low p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-xs font-bold text-txt-primary">
                      <Music2 size={13} className="text-primary" />
                      3. Backsong &amp; Suara Voice-Over Default
                    </h3>
                    <label className="cursor-pointer rounded border border-border bg-white px-2 py-1 text-[11px] font-medium hover:bg-stone-50">
                      {uploadingBgm ? "Mengunggah..." : "+ Upload Lagu Baru"}
                      <input
                        type="file"
                        accept="audio/mpeg,audio/mp3,audio/mp4,audio/m4a,audio/wav,audio/aac"
                        className="hidden"
                        disabled={uploadingBgm}
                        onChange={(e) => {
                          handleUploadBgm(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={form.defaultBgmUrl || ""}
                      onChange={(e) => setForm((p) => ({ ...p, defaultBgmUrl: e.target.value || null }))}
                      className="input flex-1 bg-white text-xs"
                    >
                      <option value="">Tanpa Backsong Default</option>
                      {bgmTracks.map((t) => (
                        <option key={t.url} value={t.url}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    {form.defaultBgmUrl && (
                      <button
                        type="button"
                        onClick={() => handleDeleteBgm(form.defaultBgmUrl!)}
                        className="rounded-md border border-red-200 bg-red-50 p-1.5 text-red-600 hover:bg-red-100"
                        title="Hapus lagu ini dari library"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                  {form.defaultBgmUrl && (
                    <div className="space-y-1.5">
                      <audio controls src={form.defaultBgmUrl} className="h-8 w-full" />
                      <div className="flex items-center gap-2 text-[11px] text-txt-secondary">
                        <span>Volume Default:</span>
                        <input
                          type="range"
                          min={5}
                          max={60}
                          value={form.defaultBgmVolume}
                          onChange={(e) => setForm((p) => ({ ...p, defaultBgmVolume: Number(e.target.value) }))}
                          className="flex-1"
                        />
                        <span className="w-9 text-right font-semibold">{form.defaultBgmVolume}%</span>
                      </div>
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-txt-secondary">Suara Voice-Over Default</label>
                    <select
                      value={form.defaultVoVoice}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, defaultVoVoice: e.target.value as TiktokDefaultsState["defaultVoVoice"] }))
                      }
                      className="input w-full bg-white text-xs"
                    >
                      <option value="kore">Kore (Wanita • Jernih)</option>
                      <option value="aoede">Aoede (Wanita • Hangat)</option>
                      <option value="iapetus">Iapetus (Pria • Netral)</option>
                      <option value="charon">Charon (Pria • Tegas)</option>
                      <option value="fenrir">Fenrir (Pria • Dinamis)</option>
                      <option value="puck">Puck (Energik)</option>
                    </select>
                  </div>
                </section>

                {/* 4. Metadata & Durasi Default */}
                <section className="rounded-lg border border-border bg-surface-container-low p-3.5 space-y-2.5">
                  <h3 className="text-xs font-bold text-txt-primary">4. Metadata, Closing VO &amp; Durasi Default</h3>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-txt-secondary">Rubrik Default</label>
                      <select
                        value={form.defaultCategoryLabel}
                        onChange={(e) => setForm((p) => ({ ...p, defaultCategoryLabel: e.target.value }))}
                        className="input w-full bg-white text-xs"
                      >
                        <option value="">Otomatis (Rubrik pertama / AI)</option>
                        {rubrikList.map((r) => (
                          <option key={r.id} value={r.name.toUpperCase()}>
                            {r.name.toUpperCase()}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-txt-secondary">Kredit Sumber Default</label>
                      <input
                        type="text"
                        value={form.defaultSourceCredit}
                        onChange={(e) => setForm((p) => ({ ...p, defaultSourceCredit: e.target.value }))}
                        maxLength={64}
                        className="input w-full bg-white text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-txt-secondary">Durasi Default per Foto (detik)</label>
                      <input
                        type="number"
                        min={2}
                        max={10}
                        step={0.5}
                        value={form.defaultPhotoDurationSec}
                        onChange={(e) =>
                          setForm((p) => ({ ...p, defaultPhotoDurationSec: Math.max(2, Math.min(10, Number(e.target.value) || 4)) }))
                        }
                        className="input w-full bg-white text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-txt-secondary">Batas Maksimal Durasi Total</label>
                      <select
                        value={form.maxTotalDurationSec}
                        onChange={(e) => setForm((p) => ({ ...p, maxTotalDurationSec: Number(e.target.value) }))}
                        className="input w-full bg-white text-xs"
                      >
                        <option value={30}>30 detik (super singkat)</option>
                        <option value={45}>45 detik</option>
                        <option value={60}>60 detik (rekomendasi TikTok/Reels)</option>
                        <option value={90}>90 detik</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] font-medium text-txt-secondary">Hashtag Default (pisahkan dengan koma)</label>
                      <input
                        type="text"
                        value={form.defaultHashtags}
                        onChange={(e) => setForm((p) => ({ ...p, defaultHashtags: e.target.value }))}
                        className="input w-full bg-white text-xs"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] font-medium text-txt-secondary">Naskah VO Closing Default</label>
                      <textarea
                        rows={2}
                        value={form.defaultClosingScript}
                        onChange={(e) => setForm((p) => ({ ...p, defaultClosingScript: e.target.value }))}
                        maxLength={180}
                        className="input w-full bg-white text-xs"
                      />
                    </div>
                  </div>
                </section>
              </div>

              {/* Right: Live 9:16 Mini Preview (4 cols) */}
              <div className="lg:col-span-4">
                <div className="sticky top-0 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-txt-primary">Preview Layout 9:16</span>
                    <div className="flex rounded-md border border-border bg-white p-0.5 text-[10px] font-semibold">
                      {(["opening", "main", "closing"] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setPreviewTab(t)}
                          className={`rounded px-1.5 py-0.5 capitalize ${
                            previewTab === t ? "bg-primary text-white" : "text-txt-muted"
                          }`}
                        >
                          {t === "main" ? "Tengah" : t === "opening" ? "Awal" : "Akhir"}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div
                    className="relative mx-auto aspect-[9/16] w-full max-w-[230px] overflow-hidden rounded-xl border border-stone-300 shadow-md"
                    style={{
                      background: `linear-gradient(180deg, #4b5563 0%, ${activeTheme.scrim} 100%)`,
                    }}
                  >
                    {/* Top scrim */}
                    <div
                      className="absolute inset-x-0 top-0 h-16"
                      style={{
                        background: `linear-gradient(180deg, ${activeTheme.scrim}cc 0%, transparent 100%)`,
                      }}
                    />
                    {/* Bottom scrim */}
                    <div
                      className="absolute inset-x-0 bottom-0 h-[58%]"
                      style={{
                        background: `linear-gradient(180deg, transparent 0%, ${activeTheme.scrim}aa 40%, ${activeTheme.scrim}f5 100%)`,
                      }}
                    />
                    {/* Header row */}
                    <div className="absolute inset-x-3 top-4 flex items-center justify-between">
                      {form.showHeaderBrand ? (
                        <div className="flex items-center gap-1">
                          <span className="h-3.5 w-[3px] rounded-full" style={{ background: activeTheme.bar }} />
                          <span className="text-[10px] font-extrabold tracking-wider text-white">
                            {previewBrand}
                          </span>
                        </div>
                      ) : <span />}
                      {form.showCategoryBadge && (
                        <span
                          className="rounded px-1.5 py-0.5 text-[7px] font-extrabold tracking-wider text-white"
                          style={{ background: activeTheme.badge }}
                        >
                          {previewBadgeText}
                        </span>
                      )}
                    </div>

                    {/* Body by tab */}
                    {previewTab === "opening" && (
                      <div className="absolute inset-x-3 bottom-12 text-center space-y-1.5">
                        <p className="text-[13px] font-extrabold leading-tight text-white">
                          Ternyata Ini Fakta Baru di Balik Kasus Besar!
                        </p>
                        <div
                          className="mx-auto h-0.5 w-10 rounded"
                          style={{ background: form.captionHighlightColor }}
                        />
                        {form.showSourceCredit && (
                          <p className="text-[8px] text-slate-200">
                            Sumber: {form.defaultSourceCredit || "Kartawarta"}
                          </p>
                        )}
                        <p className="pt-2 font-extrabold tracking-tight text-white" style={{ fontSize: `${previewFontPx}px` }}>
                          LIHAT <span style={{ color: form.captionHighlightColor }}>FAKTA</span> INI
                        </p>
                      </div>
                    )}
                    {previewTab === "main" && (
                      <div className="absolute inset-x-3 bottom-10 space-y-2">
                        <div>
                          <div
                            className="mb-1 h-0.5 w-5 rounded"
                            style={{ background: form.captionHighlightColor }}
                          />
                          <p className="text-[10.5px] font-extrabold leading-snug text-white">
                            Headline Berita Singkat di Atas Teks Berjalan
                          </p>
                        </div>
                        <p className="text-center font-extrabold tracking-tight text-white" style={{ fontSize: `${previewFontPx}px` }}>
                          TEKS <span style={{ color: form.captionHighlightColor }}>BERJALAN</span> VO
                        </p>
                        <div className="flex items-center justify-between text-[7.5px]">
                          <span className="text-slate-200">
                            {form.showSourceCredit ? `Sumber: ${form.defaultSourceCredit || "Kartawarta"}` : ""}
                          </span>
                          <span className="font-bold" style={{ color: form.captionHighlightColor }}>
                            {form.watermarkText}
                          </span>
                        </div>
                      </div>
                    )}
                    {previewTab === "closing" && (
                      <div className="absolute inset-x-3 inset-y-0 flex flex-col items-center justify-center text-center gap-1.5">
                        <p className="text-[18px] font-extrabold tracking-wider text-white">
                          {previewBrand}
                        </p>
                        <div className="h-0.5 w-14" style={{ background: activeTheme.bar }} />
                        {form.watermarkText && (
                          <p className="text-[10px] font-bold" style={{ color: form.captionHighlightColor }}>
                            {form.watermarkText}
                          </p>
                        )}
                        <p className="px-2 text-[7.5px] text-slate-200 leading-snug">
                          {form.ctaClosingText}
                        </p>
                        <p className="pt-5 font-extrabold tracking-tight text-white" style={{ fontSize: `${previewFontPx}px` }}>
                          DI <span style={{ color: form.captionHighlightColor }}>KARTAWARTA.COM</span>
                        </p>
                      </div>
                    )}
                  </div>
                  <p className="text-center text-[10px] text-txt-muted">
                    Pratinjau cepat — berlaku untuk semua video baru dari <strong>Clipper Video</strong> &amp; <strong>Dari Artikel</strong>.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2 border-t border-border bg-surface-container-low px-5 py-3">
          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700">
              {error}
            </div>
          )}
          {savedNotice && (
            <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800">
              {savedNotice}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button onClick={onClose} className="btn-ghost text-sm" disabled={saving}>
              Tutup
            </button>
            <button
              onClick={handleSave}
              disabled={saving || loading}
              className="btn-primary flex items-center gap-1.5 text-sm disabled:opacity-50"
            >
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
              Simpan Pengaturan Umum
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
