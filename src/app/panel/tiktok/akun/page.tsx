"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Plus,
  Trash2,
  AtSign,
  Loader2,
  ShieldCheck,
  Save,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";

interface Account {
  id: string;
  ownerName: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  status: string;
  createdAt: string;
  platformUserId: string | null;
  expiresAt: string | null;
}

interface TiktokApiSettings {
  clientKey: string;
  clientSecretMasked: string;
  hasClientSecret: boolean;
  isOauthConfigured: boolean;
  redirectUri: string;
  publishMode: "INBOX_DRAFT" | "DIRECT_POST";
  privacyLevel: "PUBLIC_TO_EVERYONE" | "SELF_ONLY";
  autoDraftOnArticlePublish: boolean;
  defaultBgmUrl: string | null;
  enableTts: boolean;
  antiBanEnabled: boolean;
  maxPerHour: number;
  maxPerDay: number;
  minGapMinutes: number;
  quietHoursEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
  usage?: {
    lastHour: number;
    last24h: number;
    lastPublishedAt: string | null;
  };
}

interface BgmTrack {
  url: string;
  name: string;
}

function TiktokAccountsContent() {
  const searchParams = useSearchParams();
  const connectedParam = searchParams.get("connected");
  const errorParam = searchParams.get("error");

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // API & Anti-ban settings (SUPER_ADMIN only)
  const [settings, setSettings] = useState<TiktokApiSettings | null>(null);
  const [clientSecretInput, setClientSecretInput] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [bgmTracks, setBgmTracks] = useState<BgmTrack[]>([]);

  const load = async () => {
    setLoading(true);
    try {
      const [accRes, setRes, bgmRes] = await Promise.all([
        fetch("/api/tiktok/accounts"),
        fetch("/api/tiktok/settings"),
        fetch("/api/social/reels/audio-library"),
      ]);
      const accJson = await accRes.json().catch(() => ({}));
      setAccounts(accJson.data || []);

      if (setRes.ok) {
        const setJson = await setRes.json();
        if (setJson.success) setSettings(setJson.data);
      }
      if (bgmRes.ok) {
        const bgmJson = await bgmRes.json();
        if (bgmJson.success) setBgmTracks(bgmJson.data?.tracks || []);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (connectedParam) setNotice(`Akun TikTok @${connectedParam} berhasil terhubung via OAuth.`);
    if (errorParam) setError(`Koneksi OAuth TikTok gagal: ${errorParam}`);
  }, [connectedParam, errorParam]);

  const submit = async () => {
    setError("");
    if (!username.trim() || !displayName.trim()) {
      setError("Username dan nama tampilan wajib diisi");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/tiktok/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim(),
          displayName: displayName.trim(),
          avatarUrl: avatarUrl.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || "Gagal menambah akun");
        return;
      }
      setUsername("");
      setDisplayName("");
      setAvatarUrl("");
      setShowForm(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal terhubung ke server");
    } finally {
      setSubmitting(false);
    }
  };

  const remove = async (id: string, handle: string) => {
    if (!confirm(`Hapus akun @${handle}? Konten yang terhubung tidak dihapus.`)) return;
    setError("");
    try {
      const res = await fetch(`/api/tiktok/accounts/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || "Gagal menghapus akun");
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menghapus akun");
    }
  };

  const saveSettings = async () => {
    if (!settings) return;
    setSavingSettings(true);
    setError("");
    setNotice("");
    try {
      const payload: Record<string, unknown> = {
        clientKey: settings.clientKey,
        publishMode: settings.publishMode,
        privacyLevel: settings.privacyLevel,
        autoDraftOnArticlePublish: settings.autoDraftOnArticlePublish,
        defaultBgmUrl: settings.defaultBgmUrl || null,
        enableTts: settings.enableTts,
        antiBanEnabled: settings.antiBanEnabled,
        maxPerHour: settings.maxPerHour,
        maxPerDay: settings.maxPerDay,
        minGapMinutes: settings.minGapMinutes,
        quietHoursEnabled: settings.quietHoursEnabled,
        quietStartHour: settings.quietStartHour,
        quietEndHour: settings.quietEndHour,
      };
      if (clientSecretInput.trim()) payload.clientSecret = clientSecretInput.trim();

      const res = await fetch("/api/tiktok/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Gagal menyimpan pengaturan TikTok");
      }
      setSettings({ ...json.data, usage: settings.usage });
      setClientSecretInput("");
      setNotice("Pengaturan TikTok & anti-ban berhasil disimpan.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menyimpan pengaturan");
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/panel/tiktok"
          className="mb-3 inline-flex items-center gap-1.5 text-sm text-txt-secondary hover:text-primary"
        >
          <ArrowLeft size={14} />
          Kembali
        </Link>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-xl sm:text-3xl font-bold text-txt-primary">
              <AtSign size={24} className="text-primary" />
              Akun &amp; API TikTok
            </h1>
            <p className="text-sm text-txt-secondary">
              Kelola koneksi OAuth TikTok, mode publikasi otomatis, dan proteksi anti-ban.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {settings?.isOauthConfigured && (
              <a
                href="/api/tiktok/oauth/start"
                className="btn-primary inline-flex items-center gap-1.5 text-sm"
              >
                <ExternalLink size={14} />
                Hubungkan via OAuth TikTok
              </a>
            )}
            <button
              type="button"
              onClick={() => setShowForm(!showForm)}
              className="btn-secondary flex items-center gap-1.5 text-sm"
            >
              <Plus size={14} />
              Tambah Manual
            </button>
          </div>
        </div>
      </div>

      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          <CheckCircle2 size={16} className="shrink-0" />
          {notice}
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertTriangle size={16} className="shrink-0" />
          {error}
        </div>
      )}

      {showForm && (
        <div className="rounded-lg border border-stone-200/80 bg-white p-5 shadow-[0_1px_2px_rgba(20,22,24,0.03)]">
          <h2 className="mb-3 text-base font-bold text-txt-primary">Tambah Akun Manual (Placeholder)</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-txt-primary">Username</label>
              <div className="flex">
                <span className="flex items-center rounded-l-md border border-r-0 border-border bg-surface-container-low px-3 text-sm text-txt-secondary">
                  @
                </span>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="input flex-1 rounded-l-none text-sm"
                  placeholder="kartawarta_id"
                  maxLength={60}
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-txt-primary">Nama Tampilan</label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="input w-full text-sm"
                placeholder="Kartawarta News"
                maxLength={120}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-txt-primary">Avatar URL (opsional)</label>
              <input
                type="url"
                value={avatarUrl}
                onChange={(e) => setAvatarUrl(e.target.value)}
                className="input w-full text-sm"
                placeholder="https://..."
              />
            </div>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="btn-ghost text-sm"
              disabled={submitting}
            >
              Batal
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={submitting}
              className="btn-primary flex items-center gap-1.5 text-sm disabled:opacity-50"
            >
              {submitting && <Loader2 size={12} className="animate-spin" />}
              Simpan
            </button>
          </div>
        </div>
      )}

      {/* Connected Accounts */}
      <div>
        <h2 className="mb-3 text-sm font-bold text-txt-primary">Akun Terdaftar</h2>
        {loading ? (
          <div className="rounded-lg border border-stone-200/80 bg-white p-10 text-center">
            <Loader2 className="mx-auto animate-spin text-primary" size={24} />
          </div>
        ) : accounts.length === 0 ? (
          <div className="rounded-lg border border-stone-200/80 bg-white p-10 text-center text-sm text-txt-secondary">
            Belum ada akun TikTok terdaftar.
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {accounts.map((a) => (
              <div
                key={a.id}
                className="flex items-center gap-3 rounded-lg border border-stone-200/80 bg-white p-4 shadow-[0_1px_2px_rgba(20,22,24,0.03)]"
              >
                <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary text-lg font-bold text-white">
                  {a.avatarUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img src={a.avatarUrl} alt="" className="h-full w-full object-cover" />
                  ) : (
                    a.displayName.charAt(0).toUpperCase()
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-txt-primary">@{a.username}</p>
                  <p className="truncate text-xs text-txt-secondary">{a.displayName}</p>
                  <p className="truncate text-[10px] text-txt-muted">
                    {a.platformUserId ? (
                      <span className="font-semibold text-emerald-700">OAuth Aktif</span>
                    ) : (
                      <span>Placeholder manual</span>
                    )}{" "}
                    · oleh {a.ownerName}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => remove(a.id, a.username)}
                  className="rounded-md p-2 text-red-500 hover:bg-red-50"
                  title="Hapus"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* API + Anti-Ban Settings (SUPER_ADMIN only) */}
      {settings && (
        <div className="rounded-lg border border-stone-200/80 bg-white p-5 shadow-[0_1px_2px_rgba(20,22,24,0.03)] space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-txt-primary">
                <ShieldCheck size={18} className="text-emerald-600" />
                Konfigurasi TikTok API &amp; Proteksi Anti-Ban
              </h2>
              <p className="mt-0.5 text-xs text-txt-muted">
                Redirect URI di TikTok Developers:{" "}
                <code className="rounded bg-[#f4f2ec] px-1.5 py-0.5 font-mono text-[11px] text-txt-primary">
                  {settings.redirectUri}
                </code>
              </p>
            </div>
            {settings.usage && (
              <div className="rounded-md border border-stone-200 bg-[#faf9f6] px-3 py-1.5 text-xs tabular-nums text-txt-secondary">
                Terpakai: <strong>{settings.usage.lastHour}/{settings.maxPerHour}</strong> jam ·{" "}
                <strong>{settings.usage.last24h}/{settings.maxPerDay}</strong> 24 jam
              </div>
            )}
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-txt-secondary">
                TikTok Client Key
              </label>
              <input
                type="text"
                value={settings.clientKey}
                onChange={(e) => setSettings({ ...settings, clientKey: e.target.value })}
                placeholder="aw..."
                className="input w-full text-sm font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-txt-secondary">
                TikTok Client Secret
              </label>
              <input
                type="password"
                autoComplete="new-password"
                value={clientSecretInput}
                onChange={(e) => setClientSecretInput(e.target.value)}
                placeholder={
                  settings.hasClientSecret
                    ? `Tersimpan (${settings.clientSecretMasked}) — kosongkan jika tidak diubah`
                    : "Masukkan Client Secret"
                }
                className="input w-full text-sm font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-txt-secondary">
                Mode Publikasi
              </label>
              <select
                value={settings.publishMode}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    publishMode: e.target.value === "DIRECT_POST" ? "DIRECT_POST" : "INBOX_DRAFT",
                  })
                }
                className="input w-full text-sm"
              >
                <option value="INBOX_DRAFT">Inbox Draft (Aman sebelum lulus audit TikTok)</option>
                <option value="DIRECT_POST">Direct Post (Auto-publish publik setelah audit)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-txt-secondary">
                Privasi (khusus Direct Post)
              </label>
              <select
                value={settings.privacyLevel}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    privacyLevel: e.target.value === "SELF_ONLY" ? "SELF_ONLY" : "PUBLIC_TO_EVERYONE",
                  })
                }
                className="input w-full text-sm"
              >
                <option value="PUBLIC_TO_EVERYONE">Publik (Semua Orang)</option>
                <option value="SELF_ONLY">Privat (Hanya Saya)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-txt-secondary">
                BGM Default Auto-Draft
              </label>
              <select
                value={settings.defaultBgmUrl || ""}
                onChange={(e) => setSettings({ ...settings, defaultBgmUrl: e.target.value || null })}
                className="input w-full text-sm"
              >
                <option value="">— Tanpa musik —</option>
                {bgmTracks.map((t) => (
                  <option key={t.url} value={t.url}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col justify-center gap-2 rounded-lg border border-stone-200/80 bg-[#faf9f6] p-3 text-xs">
              <label className="flex items-center gap-2 cursor-pointer font-medium text-txt-primary">
                <input
                  type="checkbox"
                  checked={settings.autoDraftOnArticlePublish}
                  onChange={(e) =>
                    setSettings({ ...settings, autoDraftOnArticlePublish: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-border"
                />
                Otomatis buat Draft + Preview Video saat artikel terbit
              </label>
              <label className="flex items-center gap-2 cursor-pointer font-medium text-txt-primary">
                <input
                  type="checkbox"
                  checked={settings.enableTts}
                  onChange={(e) => setSettings({ ...settings, enableTts: e.target.checked })}
                  className="h-4 w-4 rounded border-border"
                />
                Aktifkan narasi TTS Indonesia (jika key aktif)
              </label>
            </div>
          </div>

          <div className="border-t border-stone-200/70 pt-4 space-y-3">
            <label className="inline-flex items-center gap-2 text-xs font-bold text-txt-primary cursor-pointer">
              <input
                type="checkbox"
                checked={settings.antiBanEnabled}
                onChange={(e) => setSettings({ ...settings, antiBanEnabled: e.target.checked })}
                className="h-4 w-4 rounded border-border"
              />
              Aktifkan Proteksi Anti-Ban TikTok (Rekomendasi: 1/jam, 4/hari, jeda 120 mnt)
            </label>
            <div className="grid gap-3 sm:grid-cols-5">
              <div>
                <label className="mb-1 block text-[11px] text-txt-secondary">Maks / jam</label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={settings.maxPerHour}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      maxPerHour: Math.max(1, Math.min(10, Number(e.target.value) || 1)),
                    })
                  }
                  className="input w-full text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-txt-secondary">Maks / 24 jam</label>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={settings.maxPerDay}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      maxPerDay: Math.max(1, Math.min(30, Number(e.target.value) || 1)),
                    })
                  }
                  className="input w-full text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-txt-secondary">Jeda (menit)</label>
                <input
                  type="number"
                  min={0}
                  max={480}
                  value={settings.minGapMinutes}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      minGapMinutes: Math.max(0, Math.min(480, Number(e.target.value) || 0)),
                    })
                  }
                  className="input w-full text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-txt-secondary">Jam Tenang Mulai</label>
                <input
                  type="number"
                  min={0}
                  max={23}
                  disabled={!settings.quietHoursEnabled}
                  value={settings.quietStartHour}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      quietStartHour: Math.max(0, Math.min(23, Number(e.target.value) || 0)),
                    })
                  }
                  className="input w-full text-sm tabular-nums disabled:opacity-50"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-txt-secondary">Jam Tenang Selesai</label>
                <input
                  type="number"
                  min={0}
                  max={23}
                  disabled={!settings.quietHoursEnabled}
                  value={settings.quietEndHour}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      quietEndHour: Math.max(0, Math.min(23, Number(e.target.value) || 0)),
                    })
                  }
                  className="input w-full text-sm tabular-nums disabled:opacity-50"
                />
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-txt-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={settings.quietHoursEnabled}
                onChange={(e) => setSettings({ ...settings, quietHoursEnabled: e.target.checked })}
                className="h-4 w-4 rounded border-border"
              />
              Aktifkan Jam Tenang (WIB)
            </label>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={saveSettings}
              disabled={savingSettings}
              className="btn-primary inline-flex items-center gap-2 text-sm disabled:opacity-50"
            >
              {savingSettings ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              Simpan Pengaturan TikTok
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function TiktokAccountsPage() {
  return (
    <Suspense
      fallback={
        <div className="py-16 text-center">
          <Loader2 className="mx-auto animate-spin text-primary" size={24} />
        </div>
      }
    >
      <TiktokAccountsContent />
    </Suspense>
  );
}
