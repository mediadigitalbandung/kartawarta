"use client";

/**
 * Pengaturan Sistem — SUPER_ADMIN only.
 *
 * Sections:
 *  1. Umum
 *  2. AI Providers (Anthropic + DeepSeek)
 *  3. Google Services (Indexing + GA4 + GSC)
 *  4. Meta (Instagram + Facebook) — uses /api/social/settings
 *  5. Twitter / X
 *  6. Cloudflare
 *  7. Resend (Email)
 *  8. Auto-Artikel
 *  9. Toggle Global
 *
 * Save per section. Sensitive fields hidden by default with eye toggle.
 * Test Connection buttons per integrasi.
 */

import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { redirect } from "next/navigation";
import {
  Settings,
  Save,
  Eye,
  EyeOff,
  Sparkles,
  Globe,
  Instagram,
  Facebook,
  Twitter,
  Share2,
  Cloud,
  Mail,
  ToggleRight,
  CreditCard,
  Loader2,
  CheckCircle2,
  XCircle,
  ChevronDown,
  ChevronRight,
  PlugZap,
  AlertTriangle,
  Trash2,
} from "lucide-react";
import { useToast } from "@/components/ui/Toast";

// =====================================================================
// Types
// =====================================================================

type SettingsMap = Record<string, string>;

interface SocialSettings {
  global: {
    draftMode: boolean;
    autoPublishIG: boolean;
    autoPublishFB: boolean;
    autoPublishTwitter: boolean;
    defaultHashtags: string | null;
    defaultCTA: string | null;
  };
  instagram: {
    accessToken: string | null;
    hasAccessToken: boolean;
    igUserId: string | null;
    enabled: boolean;
    captionMaxLen: number;
    hashtagCount: number;
  };
  facebook: {
    accessToken: string | null;
    hasAccessToken: boolean;
    pageId: string | null;
    postMode: "link" | "photo" | "both";
    enabled: boolean;
  };
  threads: {
    accessToken: string | null;
    hasAccessToken: boolean;
    threadsUserId: string | null;
    enabled: boolean;
  };
}

interface TestResult {
  loading: boolean;
  success?: boolean;
  message?: string;
}

// =====================================================================
// Helpers
// =====================================================================

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;

function isValidEmail(s: string): boolean {
  return EMAIL_RE.test(s.trim());
}

function isValidUrl(s: string): boolean {
  return URL_RE.test(s.trim());
}

function isValidServiceAccountJson(text: string): { ok: boolean; error?: string } {
  if (!text || text.trim().length === 0) return { ok: true }; // empty allowed (clear)
  
  // Biarkan nilai yang di-mask lolos validasi (karena sudah tersimpan secara aman di DB)
  const trimmed = text.trim();
  if (trimmed.startsWith("•") || trimmed.startsWith("·") || trimmed.startsWith("*")) {
    return { ok: true };
  }

  try {
    const obj = JSON.parse(text);
    if (typeof obj !== "object" || obj === null) {
      return { ok: false, error: "JSON harus berupa objek." };
    }
    if (obj.type !== "service_account") {
      return { ok: false, error: "Field `type` harus 'service_account'." };
    }
    if (typeof obj.private_key !== "string" || obj.private_key.length < 20) {
      return { ok: false, error: "Field `private_key` tidak valid." };
    }
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: `JSON parse error: ${e instanceof Error ? e.message : "invalid"}`,
    };
  }
}

// =====================================================================
// Reusable bits
// =====================================================================

function KtaImageField({
  label,
  url,
  uploading,
  onPick,
  onClear,
}: {
  label: string;
  url: string;
  uploading: boolean;
  onPick: (file: File) => void;
  onClear: () => void;
}) {
  return (
    <div>
      <label className="mb-1.5 block text-sm font-medium text-txt-secondary">{label}</label>
      <div className="flex items-center gap-3 rounded-lg border border-border bg-surface-secondary p-3">
        <div className="flex h-14 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[repeating-conic-gradient(#e8eaeb_0_25%,#fff_0_50%)] bg-[length:16px_16px]">
          {url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={url} alt={label} className="max-h-14 max-w-24 object-contain" />
          ) : (
            <span className="text-[10px] text-txt-muted">kosong</span>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <label className="cursor-pointer text-xs font-semibold text-primary hover:underline">
            {uploading ? "Mengupload…" : url ? "Ganti" : "Upload"}
            <input
              type="file"
              accept="image/png,image/webp,image/jpeg"
              className="hidden"
              disabled={uploading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onPick(f);
                e.target.value = "";
              }}
            />
          </label>
          {url && (
            <button type="button" onClick={onClear} className="text-left text-[11px] text-red-500 hover:underline">
              Hapus
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Section({
  icon,
  title,
  description,
  defaultOpen = false,
  active,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  description?: string;
  defaultOpen?: boolean;
  /**
   * Tabbed mode: when provided, the parent tab nav controls visibility.
   * `false` → render nothing; `true` → render always-expanded with a static
   * header (no accordion toggle). When omitted, falls back to the legacy
   * collapsible accordion behaviour.
   */
  active?: boolean;
  children: React.ReactNode;
}) {
  const tabbed = active !== undefined;
  const [open, setOpen] = useState(defaultOpen);

  if (tabbed && !active) return null;
  const isOpen = tabbed ? true : open;

  return (
    <div className="rounded-lg border border-stone-200/80 bg-white shadow-[0_1px_2px_rgba(20,22,24,0.03)] overflow-hidden">
      {tabbed ? (
        <div className="flex items-center gap-3 px-5 py-4">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-light text-primary">
            {icon}
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-txt-primary">{title}</h2>
            {description && (
              <p className="text-xs text-txt-secondary">{description}</p>
            )}
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="w-full flex items-center justify-between gap-3 px-5 py-4 hover:bg-surface-secondary/40 transition-colors text-left"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-light text-primary">
              {icon}
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-txt-primary">{title}</h2>
              {description && (
                <p className="text-xs text-txt-secondary truncate">{description}</p>
              )}
            </div>
          </div>
          {open ? (
            <ChevronDown size={18} className="text-txt-muted shrink-0" />
          ) : (
            <ChevronRight size={18} className="text-txt-muted shrink-0" />
          )}
        </button>
      )}
      {isOpen && (
        <div className="border-t border-border px-5 py-5 space-y-4">
          {children}
        </div>
      )}
    </div>
  );
}

function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: React.ReactNode;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="mb-1.5 block text-sm font-medium text-txt-primary">
        {label}
      </label>
      {children}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      {!error && hint && <p className="mt-1 text-xs text-txt-muted">{hint}</p>}
    </div>
  );
}

function SecretInput({
  value,
  onChange,
  placeholder,
  monospace = true,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  monospace?: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="flex gap-2">
      <input
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`input flex-1 ${monospace ? "font-mono text-sm" : ""}`}
        autoComplete="off"
      />
      <button
        type="button"
        onClick={() => setShow(!show)}
        className="btn-ghost px-3"
        aria-label={show ? "Sembunyikan" : "Tampilkan"}
        title={show ? "Sembunyikan" : "Tampilkan"}
      >
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          className="btn-ghost px-3 text-red-500"
          aria-label="Hapus"
          title="Hapus nilai"
        >
          <Trash2 size={16} />
        </button>
      )}
    </div>
  );
}

function ToggleSwitch({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50 ${
        checked ? "bg-primary" : "bg-surface-tertiary"
      }`}
    >
      <span
        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-5" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

function SaveBar({
  onSave,
  saving,
  dirty,
  testResult,
  testButton,
}: {
  onSave: () => void;
  saving: boolean;
  dirty: boolean;
  testResult?: TestResult;
  testButton?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
      <div className="flex items-center gap-3 text-xs">
        {testResult?.loading && (
          <span className="flex items-center gap-1.5 text-txt-secondary">
            <Loader2 size={12} className="animate-spin" /> Menguji…
          </span>
        )}
        {testResult && !testResult.loading && testResult.success === true && (
          <span className="flex items-center gap-1.5 text-green-600">
            <CheckCircle2 size={12} /> {testResult.message || "OK"}
          </span>
        )}
        {testResult && !testResult.loading && testResult.success === false && (
          <span className="flex items-center gap-1.5 text-red-600">
            <XCircle size={12} /> {testResult.message || "Gagal"}
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        {testButton}
        <button
          onClick={onSave}
          disabled={saving || !dirty}
          className="btn-primary flex items-center gap-2 disabled:opacity-50"
        >
          {saving ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <Save size={14} />
          )}
          {saving ? "Menyimpan..." : "Simpan"}
        </button>
      </div>
    </div>
  );
}

// =====================================================================
// Tab / sub-tab layout — groups the settings sections so the page is a
// compact tabbed UI instead of one long accordion scroll. Each `id` matches
// the `active` flag passed to its <Section>.
// =====================================================================
const SETTINGS_TABS: {
  key: string;
  label: string;
  subs: { id: string; label: string }[];
}[] = [
  {
    key: "umum",
    label: "Umum",
    subs: [
      { id: "umum", label: "Identitas Situs" },
      { id: "global", label: "Fitur Situs" },
    ],
  },
  {
    key: "ai",
    label: "AI & Otomasi",
    subs: [{ id: "ai", label: "Penyedia AI" }],
  },
  {
    key: "google",
    label: "Google",
    subs: [{ id: "google", label: "Layanan Google" }],
  },
  {
    key: "sosial",
    label: "Media Sosial",
    subs: [
      { id: "social", label: "Meta / Instagram" },
      { id: "twitter", label: "Twitter / X" },
    ],
  },
  {
    key: "sistem",
    label: "Sistem",
    subs: [
      { id: "email", label: "Email" },
      { id: "cloudflare", label: "Cloudflare" },
    ],
  },
  {
    key: "kta",
    label: "Kartu Pers",
    subs: [{ id: "kta", label: "Konfigurasi KTA" }],
  },
];

// =====================================================================
// Main page
// =====================================================================

export default function PengaturanPage() {
  const { data: session, status: sessionStatus } = useSession();
  const userRole = session?.user?.role || "";
  const { success: showSuccess, error: showError } = useToast();

  const [loaded, setLoaded] = useState(false);
  const [allSettings, setAllSettings] = useState<SettingsMap>({});

  // Per-section dirty flags
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});

  // Test results per integration
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});

  // Tabbed navigation — which top tab + sub-tab (section) is visible.
  const [activeTab, setActiveTab] = useState<string>(SETTINGS_TABS[0].key);
  const [activeSub, setActiveSub] = useState<string>(SETTINGS_TABS[0].subs[0].id);
  const subTabs =
    SETTINGS_TABS.find((t) => t.key === activeTab)?.subs ?? SETTINGS_TABS[0].subs;

  // Social settings (separate API)
  const [socialSettings, setSocialSettings] = useState<SocialSettings | null>(null);

  // ---------------- Section state ----------------
  // Umum
  const [siteName, setSiteName] = useState("");
  const [siteDescription, setSiteDescription] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [alamatRedaksi, setAlamatRedaksi] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");

  // AI
  const [aiPrimaryProvider, setAiPrimaryProvider] = useState("qwen");
  const [aiWriterInstructions, setAiWriterInstructions] = useState("");
  const [aiMaxTokens, setAiMaxTokens] = useState("1000");
  const [anthropicKey, setAnthropicKey] = useState("");
  const [deepseekKey, setDeepseekKey] = useState("");
  const [qwenKey, setQwenKey] = useState("");
  const [qwenEndpoint, setQwenEndpoint] = useState("https://ws-0yaoz0jn6a2nc9ah.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1");
  const [qwenModel, setQwenModel] = useState("qwen-max");
  // OmniRoute — self-hosted AI gateway on localhost:20128
  const [omnirouteEnabled, setOmnirouteEnabled] = useState(false);
  const [omnirouteBaseUrl, setOmnirouteBaseUrl] = useState("http://127.0.0.1:20128/v1");
  const [omnirouteApiKey, setOmnirouteApiKey] = useState("");
  const [omnirouteModel, setOmnirouteModel] = useState("auto");
  const [geminiKey, setGeminiKey] = useState("");
  const [perplexityKey, setPerplexityKey] = useState("");
  const [perplexityInstructions, setPerplexityInstructions] = useState("");
  // Perplexity cost controls (token-saving)
  const [perplexityModel, setPerplexityModel] = useState("");
  const [perplexityMaxTokens, setPerplexityMaxTokens] = useState("");
  const [perplexitySearchContext, setPerplexitySearchContext] = useState("");
  const [perplexityComboEnabled, setPerplexityComboEnabled] = useState(false);
  const [perplexityResearchModel, setPerplexityResearchModel] = useState("");
  const [perplexitySmallFieldsDeepseek, setPerplexitySmallFieldsDeepseek] = useState(false);
  // Local / self-hosted AI (OpenAI-compatible, e.g. Ollama/LM Studio via Tailscale)
  const [localaiEnabled, setLocalaiEnabled] = useState(false);
  const [localaiBaseUrl, setLocalaiBaseUrl] = useState("");
  const [localaiModel, setLocalaiModel] = useState("");
  const [localaiKey, setLocalaiKey] = useState("");
  const [localaiPrefer, setLocalaiPrefer] = useState(false);
  const [elevenlabsKey, setElevenlabsKey] = useState("");
  const [elevenlabsVoiceId, setElevenlabsVoiceId] = useState("");
  const [ttsProvider, setTtsProvider] = useState("auto");
  const [enableAi, setEnableAi] = useState(true);

  // Google
  const [googleCredentials, setGoogleCredentials] = useState("");
  const [googleIndexingEnabled, setGoogleIndexingEnabled] = useState(false);
  const [ga4PropertyId, setGa4PropertyId] = useState("");
  const [ga4MeasurementId, setGa4MeasurementId] = useState("");
  const [gscSiteUrl, setGscSiteUrl] = useState("");

  // Meta — IG
  const [igAccessToken, setIgAccessToken] = useState("");
  const [igUserId, setIgUserId] = useState("");
  const [igEnabled, setIgEnabled] = useState(false);
  const [igHasToken, setIgHasToken] = useState(false);

  // Meta — FB
  const [fbAccessToken, setFbAccessToken] = useState("");
  const [fbPageId, setFbPageId] = useState("");
  const [fbPostMode, setFbPostMode] = useState<"link" | "photo" | "both">("link");
  const [fbEnabled, setFbEnabled] = useState(false);
  const [fbHasToken, setFbHasToken] = useState(false);

  // Meta — Threads
  const [threadsAccessToken, setThreadsAccessToken] = useState("");
  const [threadsUserId, setThreadsUserId] = useState("");
  const [threadsEnabled, setThreadsEnabled] = useState(false);
  const [threadsHasToken, setThreadsHasToken] = useState(false);

  // Twitter
  const [twBearer, setTwBearer] = useState("");
  const [twAccessToken, setTwAccessToken] = useState("");
  const [twAccessSecret, setTwAccessSecret] = useState("");
  const [twConsumerKey, setTwConsumerKey] = useState("");
  const [twConsumerSecret, setTwConsumerSecret] = useState("");

  // Cloudflare
  const [cfApiToken, setCfApiToken] = useState("");
  const [cfZoneId, setCfZoneId] = useState("");

  // KTA (membership card) officials + signatures
  const [ktaDirectorName, setKtaDirectorName] = useState("");
  const [ktaDirectorSig, setKtaDirectorSig] = useState("");
  const [ktaPwiName, setKtaPwiName] = useState("");
  const [ktaPwiSig, setKtaPwiSig] = useState("");
  const [ktaCardLogo, setKtaCardLogo] = useState("");
  const [ktaDewanPersLogo, setKtaDewanPersLogo] = useState("");
  const [ktaDewanPersNumber, setKtaDewanPersNumber] = useState("");
  const [ktaIssuePlace, setKtaIssuePlace] = useState("");
  const [ktaUploading, setKtaUploading] = useState<string | null>(null);

  // Resend
  const [resendKey, setResendKey] = useState("");
  const [emailFrom, setEmailFrom] = useState("");

  // Toggle Global
  const [enableComments, setEnableComments] = useState(true);
  const [maintenanceMode, setMaintenanceMode] = useState(false);

  const isSuperAdmin = userRole === "SUPER_ADMIN";

  // ---------------- Load settings ----------------
  const loadAll = useCallback(async () => {
    try {
      const [settingsRes, socialRes] = await Promise.all([
        fetch("/api/settings"),
        fetch("/api/social/settings"),
      ]);

      if (settingsRes.ok) {
        const json = await settingsRes.json();
        const map: SettingsMap = json.data || {};
        setAllSettings(map);
        setSiteName(map.site_name || "");
        setSiteDescription(map.site_description || "");
        setContactEmail(map.contact_email || "");
        setAlamatRedaksi(map.alamat_redaksi || "");
        setWebsiteUrl(map.website_url || "");

        setAiPrimaryProvider(map.ai_primary_provider || "qwen");
        setAiWriterInstructions(map.ai_writer_instructions || map.perplexity_instructions || "");
        setAiMaxTokens(map.ai_max_tokens || "1000");
        setAnthropicKey(map.anthropic_api_key || "");
        setDeepseekKey(map.deepseek_api_key || "");
        setQwenKey(map.qwen_api_key || "");
        setQwenEndpoint(map.qwen_endpoint || "https://ws-0yaoz0jn6a2nc9ah.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1");
        setQwenModel(map.qwen_model || "qwen-max");
        setOmnirouteEnabled(map.omniroute_enabled === "true");
        setOmnirouteBaseUrl(map.omniroute_base_url || "http://127.0.0.1:20128/v1");
        setOmnirouteApiKey(map.omniroute_api_key || "");
        setOmnirouteModel(map.omniroute_model || "auto");
        setGeminiKey(map.gemini_api_key || "");
        setPerplexityKey(map.perplexity_api_key || "");
        setPerplexityInstructions(map.perplexity_instructions || "");
        setPerplexityModel(map.perplexity_model || "");
        setPerplexityMaxTokens(map.perplexity_max_tokens || "");
        setPerplexitySearchContext(map.perplexity_search_context || "");
        setPerplexityComboEnabled(map.perplexity_combo_enabled === "true");
        setPerplexityResearchModel(map.perplexity_research_model || "");
        setPerplexitySmallFieldsDeepseek(map.perplexity_small_fields_deepseek === "true");
        setLocalaiEnabled(map.localai_enabled === "true");
        setLocalaiBaseUrl(map.localai_base_url || "");
        setLocalaiModel(map.localai_model || "");
        setLocalaiKey(map.localai_api_key || "");
        setLocalaiPrefer(map.localai_prefer === "true");
        setElevenlabsKey(map.elevenlabs_api_key || "");
        setElevenlabsVoiceId(map.elevenlabs_voice_id || "");
        setTtsProvider(map.tts_provider || "auto");
        setEnableAi(map.enable_ai !== "false");

        setGoogleCredentials(map.google_credentials_json || "");
        setGoogleIndexingEnabled(map.google_indexing_enabled === "true");
        setGa4PropertyId(map.ga4_property_id || "");
        setGa4MeasurementId(map.ga4_measurement_id || "");
        setGscSiteUrl(map.gsc_site_url || "");

        setTwBearer(map.twitter_bearer_token || "");
        setTwAccessToken(map.twitter_access_token || "");
        setTwAccessSecret(map.twitter_access_secret || "");
        setTwConsumerKey(map.twitter_consumer_key || "");
        setTwConsumerSecret(map.twitter_consumer_secret || "");

        setCfApiToken(map.cloudflare_api_token || "");
        setCfZoneId(map.cloudflare_zone_id || "");
        setKtaDirectorName(map.kta_director_name || "");
        setKtaDirectorSig(map.kta_director_signature || "");
        setKtaPwiName(map.kta_pwi_chairman_name || "");
        setKtaPwiSig(map.kta_pwi_chairman_signature || "");
        setKtaCardLogo(map.kta_card_logo || "");
        setKtaDewanPersLogo(map.kta_dewan_pers_logo || "");
        setKtaDewanPersNumber(map.kta_dewan_pers_number || "");
        setKtaIssuePlace(map.kta_issue_place || "");

        setResendKey(map.resend_api_key || "");
        setEmailFrom(map.notification_email_from || "");

        setEnableComments(map.enable_comments !== "false");
        setMaintenanceMode(map.maintenance_mode === "true");
      }

      if (socialRes.ok) {
        const json = await socialRes.json();
        const s = json.data as SocialSettings;
        setSocialSettings(s);
        setIgUserId(s.instagram?.igUserId || "");
        setIgEnabled(Boolean(s.instagram?.enabled));
        setIgHasToken(Boolean(s.instagram?.hasAccessToken));
        setIgAccessToken(""); // never load actual token
        setFbPageId(s.facebook?.pageId || "");
        setFbPostMode(s.facebook?.postMode || "link");
        setFbEnabled(Boolean(s.facebook?.enabled));
        setFbHasToken(Boolean(s.facebook?.hasAccessToken));
        setFbAccessToken("");

        setThreadsUserId(s.threads?.threadsUserId || "");
        setThreadsEnabled(Boolean(s.threads?.enabled));
        setThreadsHasToken(Boolean(s.threads?.hasAccessToken));
        setThreadsAccessToken("");
      }
    } catch {
      /* ignore */
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (sessionStatus === "authenticated" && isSuperAdmin) {
      loadAll();
    }
  }, [sessionStatus, isSuperAdmin, loadAll]);

  // ---------------- Save helpers ----------------
  function markDirty(section: string) {
    setDirty((prev) => ({ ...prev, [section]: true }));
  }

  async function putSetting(key: string, value: string): Promise<boolean> {
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value }),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || "Gagal menyimpan");
      return true;
    } catch (err) {
      showError(
        `Gagal menyimpan ${key}: ${err instanceof Error ? err.message : "error"}`,
      );
      return false;
    }
  }

  async function saveSection(section: string, fields: Array<[string, string]>) {
    setSaving((p) => ({ ...p, [section]: true }));
    try {
      let allOk = true;
      for (const [key, value] of fields) {
        const prev = allSettings[key] ?? "";
        if (prev === value) continue;
        const ok = await putSetting(key, value);
        if (!ok) allOk = false;
      }
      if (allOk) {
        // Refresh local cache
        const next: SettingsMap = { ...allSettings };
        for (const [k, v] of fields) next[k] = v;
        setAllSettings(next);
        setDirty((p) => ({ ...p, [section]: false }));
        showSuccess("Pengaturan tersimpan.");
      }
    } finally {
      setSaving((p) => ({ ...p, [section]: false }));
    }
  }

  // Upload an image (signature/logo) for the KTA section → returns its URL.
  async function uploadKtaImage(slot: string, file: File, setter: (url: string) => void) {
    setKtaUploading(slot);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const json = await res.json();
      const url = json.url || json.data?.url;
      if (!res.ok || !url) throw new Error(json.error || "Upload gagal");
      setter(url);
      markDirty("kta");
      showSuccess("Gambar terupload. Jangan lupa Simpan.");
    } catch (err) {
      showError(err instanceof Error ? err.message : "Gagal upload gambar");
    } finally {
      setKtaUploading(null);
    }
  }

  async function saveSocialScope(
    scope: "global" | "instagram" | "facebook" | "threads",
    data: Record<string, unknown>,
  ) {
    const sectionKey = `social_${scope}`;
    setSaving((p) => ({ ...p, [sectionKey]: true }));
    try {
      const res = await fetch("/api/social/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope, data }),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || "Gagal menyimpan");
      showSuccess("Pengaturan sosial tersimpan.");
      setDirty((p) => ({ ...p, [sectionKey]: false }));
      // Refresh
      loadAll();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Gagal menyimpan");
    } finally {
      setSaving((p) => ({ ...p, [sectionKey]: false }));
    }
  }

  // ---------------- Test buttons ----------------
  function setTest(key: string, value: TestResult) {
    setTestResults((p) => ({ ...p, [key]: value }));
  }

  async function handleTestAi() {
    setTest("ai", { loading: true });
    try {
      const res = await fetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!json.success) {
        setTest("ai", {
          loading: false,
          success: false,
          message: json.error || "Test gagal",
        });
        return;
      }
      const r = json.data?.results;
      if (r) {
        const om = r.omniroute;
        const qwen = r.qwen;
        const ant = r.anthropic;
        const ds = r.deepseek;
        const parts: string[] = [];
        if (om) {
          parts.push(
            om.success
              ? `OmniRoute OK (${om.durationMs}ms)`
              : `OmniRoute FAIL: ${om.error?.slice(0, 60) || "?"}`,
          );
        }
        if (qwen) {
          parts.push(
            qwen.success
              ? `Qwen OK (${qwen.durationMs}ms)`
              : `Qwen FAIL: ${qwen.error?.slice(0, 60) || "?"}`,
          );
        }
        parts.push(
          ant?.success
            ? `Anthropic OK (${ant.durationMs}ms)`
            : `Anthropic FAIL: ${ant?.error?.slice(0, 60) || "?"}`,
        );
        parts.push(
          ds?.success
            ? `DeepSeek OK (${ds.durationMs}ms)`
            : `DeepSeek FAIL: ${ds?.error?.slice(0, 60) || "?"}`,
        );
        setTest("ai", {
          loading: false,
          success: Boolean(om?.success || qwen?.success || ant?.success || ds?.success),
          message: parts.join(" · "),
        });
      } else {
        setTest("ai", {
          loading: false,
          success: json.data?.success,
          message: json.data?.success
            ? `${json.data.provider} OK`
            : json.data?.error,
        });
      }
    } catch (err) {
      setTest("ai", {
        loading: false,
        success: false,
        message: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async function handleTestPerplexity() {
    setTest("perplexity", { loading: true });
    try {
      const res = await fetch("/api/ai/test-perplexity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      const d = json.data;
      setTest("perplexity", {
        loading: false,
        success: !!(json.success && d?.success),
        message: d?.message || json.error || "Test gagal",
      });
    } catch (err) {
      setTest("perplexity", {
        loading: false,
        success: false,
        message: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async function handleTestLocalAI() {
    setTest("localai", { loading: true });
    try {
      const res = await fetch("/api/ai/test-localai", { method: "POST" });
      const json = await res.json();
      const d = json.data;
      setTest("localai", {
        loading: false,
        success: !!(json.success && d?.success),
        message: d?.message || json.error || "Test gagal",
      });
    } catch (err) {
      setTest("localai", {
        loading: false,
        success: false,
        message: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async function handleTestQwen() {
    setTest("qwen", { loading: true });
    try {
      const res = await fetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "qwen" }),
      });
      const json = await res.json();
      const d = json.data;
      setTest("qwen", {
        loading: false,
        success: !!(json.success && d?.success),
        message: d?.success ? `Sukses (${d?.durationMs}ms): ${d?.response}` : d?.error || json.error || "Test Qwen gagal",
      });
    } catch (err) {
      setTest("qwen", {
        loading: false,
        success: false,
        message: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async function handleTestOmniRoute() {
    setTest("omniroute", { loading: true });
    try {
      const res = await fetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "omniroute" }),
      });
      const json = await res.json();
      const d = json.data;
      setTest("omniroute", {
        loading: false,
        success: !!(json.success && d?.success),
        message: d?.success
          ? `Sukses (${d?.durationMs}ms${d?.model ? ` · ${d.model}` : ""}): ${d?.response}`
          : d?.error || json.error || "Test OmniRoute gagal",
      });
    } catch (err) {
      setTest("omniroute", {
        loading: false,
        success: false,
        message: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async function handleTestGoogle() {
    setTest("google", { loading: true });
    try {
      const res = await fetch("/api/seo/test-credentials", { method: "POST" });
      const json = await res.json();
      const data = json.data || json;
      const ok = json.success && (data?.ok ?? data?.success ?? true);
      setTest("google", {
        loading: false,
        success: ok,
        message: ok
          ? "Kredensial Google valid."
          : data?.error || json.error || "Gagal validasi",
      });
    } catch (err) {
      setTest("google", {
        loading: false,
        success: false,
        message: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async function handleTestMeta() {
    setTest("meta", { loading: true });
    try {
      const res = await fetch("/api/social/test-publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!json.success) {
        setTest("meta", {
          loading: false,
          success: false,
          message: json.error || "Test gagal",
        });
        return;
      }
      const results = json.data?.results;
      if (Array.isArray(results)) {
        const platforms =
          results.length > 0
            ? results
                .map((item: { platform?: string; status?: string; error?: string }) => {
                  const label = item.platform || "PLATFORM";
                  if (item.status === "POSTED" || item.status === "APPROVED" || item.status === "PENDING") {
                    return `${label} OK (${item.status})`;
                  }
                  if (item.status === "SKIPPED") {
                    return `${label} SKIPPED`;
                  }
                  return `${label} FAIL${item.error ? `: ${item.error.slice(0, 60)}` : ""}`;
                })
                .join(" · ")
            : "tidak ada platform aktif";
        const hasAnyFail = results.some((item: { status?: string }) => item.status === "FAILED");
        setTest("meta", {
          loading: false,
          success: !hasAnyFail,
          message: platforms,
        });
      } else {
        const platforms = results
          ? Object.entries(results)
              .map(([p, r]) => {
                const obj = r as { success?: boolean; error?: string };
                return obj.success ? `${p} OK` : `${p} FAIL`;
              })
              .join(" · ")
          : "selesai";
        setTest("meta", {
          loading: false,
          success: true,
          message: platforms,
        });
      }
    } catch (err) {
      setTest("meta", {
        loading: false,
        success: false,
        message: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async function handleTestCloudflare() {
    setTest("cloudflare", { loading: true });
    try {
      const res = await fetch("/api/cloudflare/purge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls: ["https://kartawarta.com/?test=1"] }),
      });
      const json = await res.json();
      if (!json.success) {
        setTest("cloudflare", {
          loading: false,
          success: false,
          message: json.error || "Test gagal",
        });
        return;
      }
      const ok = json.data?.success ?? true;
      setTest("cloudflare", {
        loading: false,
        success: ok,
        message: ok
          ? "Purge berhasil dikirim ke Cloudflare."
          : json.data?.error || "Purge gagal",
      });
    } catch (err) {
      setTest("cloudflare", {
        loading: false,
        success: false,
        message: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async function handleTestEmail() {
    setTest("email", { loading: true });
    try {
      const res = await fetch("/api/email/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      const data = json.data || {};
      const ok = json.success && data.success;
      setTest("email", {
        loading: false,
        success: ok,
        message: ok
          ? `Email tes terkirim ke ${data.to}.`
          : data.error || json.error || "Test gagal",
      });
    } catch (err) {
      setTest("email", {
        loading: false,
        success: false,
        message: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  // ---------------- Validation memos ----------------
  const contactEmailErr =
    contactEmail && !isValidEmail(contactEmail) ? "Email tidak valid" : "";
  const websiteUrlErr =
    websiteUrl && !isValidUrl(websiteUrl) ? "URL harus diawali http(s)://" : "";
  const emailFromErr =
    emailFrom &&
    !/^[^<>]+<[^\s@]+@[^\s@]+\.[^\s@]+>$|^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
      emailFrom.trim(),
    )
      ? "Format: 'Nama <email@domain>' atau 'email@domain'"
      : "";
  const googleCredentialsValidation = isValidServiceAccountJson(googleCredentials);

  // ---------------- Render ----------------
  if (sessionStatus !== "loading" && session && !isSuperAdmin) {
    redirect("/panel/dashboard");
  }

  if (sessionStatus === "loading" || !loaded) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  return (
    <div>
      {/* Header */}
      <div className="mb-6">
        <div className="flex items-center gap-2">
          <Settings size={24} className="text-primary" />
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-on-surface tracking-tight">
            Pengaturan Sistem
          </h1>
        </div>
        <p className="mt-1 text-sm text-txt-secondary">
          Kelola integrasi & konfigurasi platform. Field sensitif tersembunyi
          secara default — klik ikon mata untuk menampilkan.
        </p>
      </div>

      {/* Top tabs */}
      <div className="mb-4 flex flex-wrap gap-1 border-b border-border">
        {SETTINGS_TABS.map((t) => {
          const isActive = activeTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setActiveTab(t.key);
                setActiveSub(t.subs[0].id);
              }}
              className={`-mb-px border-b-2 px-3.5 py-2.5 text-sm font-semibold transition-colors ${
                isActive
                  ? "border-primary text-primary"
                  : "border-transparent text-txt-secondary hover:text-txt-primary"
              }`}
            >
              <span className="flex items-center gap-1.5">
                {t.label}
                {t.subs.some((s) => dirty[s.id]) && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-amber-500"
                    title="Ada perubahan belum disimpan"
                  />
                )}
              </span>
            </button>
          );
        })}
      </div>

      {/* Sub-tabs (only when the active tab has more than one section) */}
      {subTabs.length > 1 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {subTabs.map((s) => {
            const isActive = activeSub === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setActiveSub(s.id)}
                className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ${
                  isActive
                    ? "bg-primary text-white"
                    : "bg-surface-secondary text-txt-secondary hover:bg-surface-tertiary"
                }`}
              >
                {s.label}
                {dirty[s.id] && (
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${isActive ? "bg-white" : "bg-amber-500"}`}
                    title="Ada perubahan belum disimpan"
                  />
                )}
              </button>
            );
          })}
        </div>
      )}

      <div className="space-y-3">
        {/* ============== 1. Umum ============== */}
        <Section
          icon={<Globe size={18} />}
          title="1. Umum"
          description="Identitas situs, kontak redaksi"
          active={activeSub === "umum"}
          defaultOpen
        >
          <Field label="Nama Situs">
            <input
              type="text"
              value={siteName}
              onChange={(e) => {
                setSiteName(e.target.value);
                markDirty("umum");
              }}
              className="input"
              placeholder="Kartawarta"
            />
          </Field>
          <Field label="Deskripsi Situs">
            <textarea
              rows={3}
              value={siteDescription}
              onChange={(e) => {
                setSiteDescription(e.target.value);
                markDirty("umum");
              }}
              className="input resize-none"
              placeholder="Portal berita digital Bandung — bisnis, ekonomi, pemerintahan, hukum, dan topik general lain..."
            />
          </Field>
          <Field label="Email Kontak" error={contactEmailErr}>
            <input
              type="email"
              value={contactEmail}
              onChange={(e) => {
                setContactEmail(e.target.value);
                markDirty("umum");
              }}
              className="input"
              placeholder="redaksi@kartawarta.com"
            />
          </Field>
          <Field label="Alamat Redaksi">
            <textarea
              rows={2}
              value={alamatRedaksi}
              onChange={(e) => {
                setAlamatRedaksi(e.target.value);
                markDirty("umum");
              }}
              className="input resize-none"
            />
          </Field>
          <Field label="URL Website" error={websiteUrlErr}>
            <input
              type="url"
              value={websiteUrl}
              onChange={(e) => {
                setWebsiteUrl(e.target.value);
                markDirty("umum");
              }}
              className="input"
              placeholder="https://kartawarta.com"
            />
          </Field>
          <SaveBar
            onSave={() =>
              saveSection("umum", [
                ["site_name", siteName],
                ["site_description", siteDescription],
                ["contact_email", contactEmail],
                ["alamat_redaksi", alamatRedaksi],
                ["website_url", websiteUrl],
              ])
            }
            saving={!!saving.umum}
            dirty={!!dirty.umum && !contactEmailErr && !websiteUrlErr}
          />
        </Section>

        {/* ============== 2. AI ============== */}
        <Section
          icon={<Sparkles size={18} />}
          title="2. AI Providers"
          description="Konfigurasi prioritas mesin AI (Qwen / Anthropic / DeepSeek) & API keys"
          active={activeSub === "ai"}
        >
          <Field
            label="Penyedia AI Utama (Primary AI Engine)"
            hint="Mesin AI utama yang dieksekusi pertama kali untuk semua fitur (generate draf, sorotan, SEO title, meta description, FAQ, dll). Bila penyedia utama mengalami gangguan/kuota habis, sistem otomatis berpindah ke provider cadangan."
          >
            <select
              value={aiPrimaryProvider}
              onChange={(e) => {
                setAiPrimaryProvider(e.target.value);
                markDirty("ai");
              }}
              className="input font-semibold text-primary"
            >
              <option value="omniroute">OmniRoute — AI Gateway Lokal (Auto-Fallback / Multi-Provider)</option>
              <option value="qwen">Qwen — Alibaba Cloud Model Studio (Disarankan / Utama)</option>
              <option value="anthropic">Anthropic — Claude Haiku</option>
              <option value="deepseek">DeepSeek — DeepSeek Chat</option>
            </select>
          </Field>
          <Field
            label="Arahan Penulis AI General (Gaya, Karakter & Norma Jurnalistik)"
            hint="Arahan universal untuk SEMUA mesin AI (Qwen, Claude, DeepSeek, Perplexity, Local AI) saat membuat draf berita: gaya bahasa, tone, aturan 5W1H, norma jurnalistik, dan hal yang harus/dihindari. Dipakai otomatis di setiap pembuatan konten AI."
          >
            <textarea
              rows={5}
              value={aiWriterInstructions}
              onChange={(e) => {
                setAiWriterInstructions(e.target.value);
                markDirty("ai");
              }}
              className="input resize-none"
              placeholder={"Contoh: Tulis dengan gaya jurnalistik ringkas, tegas, dan obyektif. Gunakan kalimat aktif, hindari istilah asing tanpa penjelasan. Sertakan konteks lokal Bandung/Jawa Barat bila relevan. Buka artikel dengan lead 5W1H yang kuat di paragraf pertama. Hindari bahasa promosi atau clickbait."}
            />
          </Field>
          <Field
            label="Batas Maksimum Token Output AI (Default: 1000)"
            hint="Batas maksimum panjang jawaban untuk pemanggilan AI secara universal (menghemat kuota & biaya API). Default disarankan: 1000 token."
          >
            <input
              type="number"
              min={100}
              max={8000}
              step={100}
              value={aiMaxTokens}
              onChange={(e) => {
                setAiMaxTokens(e.target.value);
                markDirty("ai");
              }}
              className="input"
              placeholder="1000"
            />
          </Field>
          <Field
            label="Anthropic API Key"
            hint={
              <>
                Dapatkan di{" "}
                <a
                  href="https://console.anthropic.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  console.anthropic.com
                </a>
              </>
            }
          >
            <SecretInput
              value={anthropicKey}
              onChange={(v) => {
                setAnthropicKey(v);
                markDirty("ai");
              }}
              placeholder="sk-ant-..."
            />
          </Field>
          <Field
            label="DeepSeek API Key"
            hint={
              <>
                Dapatkan di{" "}
                <a
                  href="https://platform.deepseek.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  platform.deepseek.com
                </a>
              </>
            }
          >
            <SecretInput
              value={deepseekKey}
              onChange={(v) => {
                setDeepseekKey(v);
                markDirty("ai");
              }}
              placeholder="sk-..."
            />
          </Field>
          {/* Qwen (Alibaba Cloud Model Studio / DashScope) */}
          <div className="space-y-3 rounded-lg border border-border bg-surface-secondary/60 p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-txt-primary">Qwen (Alibaba Cloud Model Studio)</p>
                <p className="text-xs text-txt-muted">
                  Model AI berperforma tinggi dari Alibaba Cloud sebagai cadangan/opsi pemrosesan draf & fitur AI.
                </p>
              </div>
            </div>
            <Field
              label="Qwen API Key"
              hint={
                <>
                  Dapatkan di{" "}
                  <a
                    href="https://bailian.console.aliyun.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary hover:underline"
                  >
                    Alibaba Cloud Model Studio (Bailian)
                  </a>
                  . Format: sk-ws-...
                </>
              }
            >
              <SecretInput
                value={qwenKey}
                onChange={(v) => {
                  setQwenKey(v);
                  markDirty("ai");
                }}
                placeholder="sk-ws-..."
              />
            </Field>
            <Field
              label="Qwen Endpoint / API Host"
              hint="Endpoint OpenAI-compatible dari Alibaba Cloud Studio. Default: https://ws-0yaoz0jn6a2nc9ah.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1"
            >
              <input
                type="text"
                value={qwenEndpoint}
                onChange={(e) => {
                  setQwenEndpoint(e.target.value);
                  markDirty("ai");
                }}
                className="input"
                placeholder="https://ws-0yaoz0jn6a2nc9ah.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1"
              />
            </Field>
            <Field
              label="Qwen Model"
              hint="Model yang digunakan untuk penulisan & riset. 'qwen-max' adalah model flagship paling cerdas & terbaik."
            >
              <select
                value={qwenModel}
                onChange={(e) => {
                  setQwenModel(e.target.value);
                  markDirty("ai");
                }}
                className="input"
              >
                <option value="qwen-max">qwen-max (Disarankan — Flagship Model Terhebat & Paling Cerdas)</option>
                <option value="qwen-plus">qwen-plus (Model Standar & Seimbang)</option>
                <option value="qwen-turbo">qwen-turbo (Ultra Cepat)</option>
                <option value="qwen2.5-72b-instruct">qwen2.5-72b-instruct</option>
              </select>
            </Field>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={handleTestQwen}
                disabled={testResults.qwen?.loading}
                className="btn-secondary flex items-center gap-2 text-xs"
              >
                {testResults.qwen?.loading ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />}
                Tes Koneksi Qwen
              </button>
              {testResults.qwen && !testResults.qwen.loading && (
                <span className={`inline-flex items-center gap-1 text-xs ${testResults.qwen.success ? "text-green-600" : "text-red-600"}`}>
                  {testResults.qwen.success ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                  {testResults.qwen.message}
                </span>
              )}
            </div>
          </div>
          <Field
            label="Gemini API Key (suara Reel / TTS)"
            hint={
              <>
                Untuk voiceover Bahasa Indonesia pada Reel. Dapatkan di{" "}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  aistudio.google.com
                </a>
                . Kosongkan = Reel tanpa suara.
              </>
            }
          >
            <SecretInput
              value={geminiKey}
              onChange={(v) => {
                setGeminiKey(v);
                markDirty("ai");
              }}
              placeholder="AIza..."
            />
          </Field>
          <Field
            label="Perplexity API Key (riset & tulis artikel)"
            hint={
              <>
                Untuk riset web real-time + draf artikel bersumber di editor. Dapatkan di{" "}
                <a
                  href="https://www.perplexity.ai/settings/api"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  perplexity.ai/settings/api
                </a>{" "}
                (perlu kredit). Kosongkan = fitur Perplexity nonaktif.
              </>
            }
          >
            <SecretInput
              value={perplexityKey}
              onChange={(v) => {
                setPerplexityKey(v);
                markDirty("ai");
              }}
              placeholder="pplx-..."
            />
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleTestPerplexity}
                disabled={testResults.perplexity?.loading}
                className="btn-secondary flex items-center gap-2 text-xs"
              >
                {testResults.perplexity?.loading ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <PlugZap size={14} />
                )}
                Tes Koneksi Perplexity
              </button>
              {testResults.perplexity && !testResults.perplexity.loading && (
                <span
                  className={`inline-flex items-center gap-1 text-xs ${
                    testResults.perplexity.success ? "text-green-600" : "text-red-600"
                  }`}
                >
                  {testResults.perplexity.success ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                  {testResults.perplexity.message}
                </span>
              )}
            </div>
            <p className="mt-1 text-[10px] text-txt-muted">
              Simpan key dulu sebelum tes (tes memakai key yang tersimpan).
            </p>
          </Field>
          <Field
            label="Arahan Penulis Perplexity (gaya & karakter)"
            hint="Arahan untuk agent Perplexity saat meriset & menulis: gaya bahasa, sudut pandang, panjang, hal yang harus/dihindari. Dipakai di setiap 'Riset & Tulis'. Kosongkan untuk gaya default Kartawarta."
          >
            <textarea
              rows={5}
              value={perplexityInstructions}
              onChange={(e) => {
                setPerplexityInstructions(e.target.value);
                markDirty("ai");
              }}
              className="input resize-none"
              placeholder={"Contoh: Tulis dengan gaya jurnalistik ringkas dan tegas. Gunakan kalimat aktif, hindari jargon. Sertakan konteks lokal Bandung bila relevan. Buka dengan lead yang kuat (5W1H) di paragraf pertama. Hindari bahasa promosi/clickbait. DILARANG KERAS menyertakan kalimat atau disclaimer bahwa artikel ini dibuat atau ditulis ulang oleh AI."}
            />
          </Field>
          <Field
            label="Model Perplexity (hemat token)"
            hint="Default sekarang sonar = paling hemat: token output ~15× lebih murah dari sonar-pro, dan cukup untuk draf berita. Naikkan ke sonar-pro hanya bila butuh riset lebih dalam (jauh lebih boros)."
          >
            <select
              value={perplexityModel}
              onChange={(e) => {
                setPerplexityModel(e.target.value);
                markDirty("ai");
              }}
              className="input"
            >
              <option value="">Default (sonar — Hemat)</option>
              <option value="sonar">sonar — Hemat (disarankan)</option>
              <option value="sonar-pro">sonar-pro — Kualitas tinggi (boros)</option>
              <option value="sonar-reasoning">sonar-reasoning — Penalaran (lebih boros)</option>
              <option value="sonar-reasoning-pro">sonar-reasoning-pro — Paling boros</option>
            </select>
          </Field>
          <Field
            label="Mode Kombinasi (riset bagus → tulis hemat)"
            hint="Saat AKTIF: tahap-1 RISET pakai 'Model Riset' (sumber lebih berkualitas, output pendek = murah), tahap-2 MENULIS pakai model di atas yang hemat. Hasil: kualitas riset mendekati sonar-pro dengan biaya jauh di bawahnya — di antara sonar & sonar-pro. Hanya berlaku untuk PEMBUATAN ARTIKEL PENUH (Riset & Tulis mode draf + auto-artikel); tombol Generate AI kecil tetap 1 panggilan. MATI = satu model saja (paling hemat)."
          >
            <label className="flex items-center gap-2 text-sm text-txt-secondary">
              <input
                type="checkbox"
                checked={perplexityComboEnabled}
                onChange={(e) => {
                  setPerplexityComboEnabled(e.target.checked);
                  markDirty("ai");
                }}
                className="h-4 w-4 accent-primary"
              />
              Aktifkan kombinasi 2-tahap (riset + tulis pakai 2 model)
            </label>
            {perplexityComboEnabled && (
              <select
                value={perplexityResearchModel}
                onChange={(e) => {
                  setPerplexityResearchModel(e.target.value);
                  markDirty("ai");
                }}
                className="input mt-3"
              >
                <option value="">Model Riset: Default (sonar-pro)</option>
                <option value="sonar-pro">Model Riset: sonar-pro (disarankan)</option>
                <option value="sonar-reasoning">Model Riset: sonar-reasoning</option>
                <option value="sonar-reasoning-pro">Model Riset: sonar-reasoning-pro</option>
              </select>
            )}
          </Field>
          <Field
            label="Batas Token Output Perplexity"
            hint="Batas maksimum panjang jawaban — token output adalah biaya terbesar. Mis. isi 1500 untuk draf ringkas & hemat. Kosong/0 = tanpa batas tambahan (pakai bawaan tiap fitur)."
          >
            <input
              type="number"
              min={0}
              step={100}
              value={perplexityMaxTokens}
              onChange={(e) => {
                setPerplexityMaxTokens(e.target.value);
                markDirty("ai");
              }}
              className="input"
              placeholder="mis. 1500"
            />
          </Field>
          <Field
            label="Kedalaman Pencarian Web Perplexity"
            hint="low = paling hemat (biaya pencarian kecil), high = sumber lebih kaya tapi lebih mahal. Kosongkan = high (default)."
          >
            <select
              value={perplexitySearchContext}
              onChange={(e) => {
                setPerplexitySearchContext(e.target.value);
                markDirty("ai");
              }}
              className="input"
            >
              <option value="">Default (high)</option>
              <option value="low">low — Hemat</option>
              <option value="medium">medium — Seimbang</option>
              <option value="high">high — Kaya sumber (boros)</option>
            </select>
          </Field>
          <Field
            label="Field kecil (meta/SEO/tag) via DeepSeek"
            hint="Saat AKTIF: ringkasan, tag, judul SEO, dan meta description tidak lagi dibuat Perplexity, melainkan diturunkan dari isi artikel oleh DeepSeek yang JAUH lebih murah (field kecil tak butuh riset web). Konten utama tetap dari Perplexity. Butuh DeepSeek API Key terisi; kalau gagal, otomatis pakai field bawaan Perplexity."
          >
            <label className="flex items-center gap-2 text-sm text-txt-secondary">
              <input
                type="checkbox"
                checked={perplexitySmallFieldsDeepseek}
                onChange={(e) => {
                  setPerplexitySmallFieldsDeepseek(e.target.checked);
                  markDirty("ai");
                }}
                className="h-4 w-4 accent-primary"
              />
              Pakai DeepSeek untuk ringkasan, tag, SEO title & meta description
            </label>
          </Field>
          <Field
            label="ElevenLabs API Key (alternatif suara Reel)"
            hint={
              <>
                Suara TTS alternatif (sangat natural). Dapatkan di{" "}
                <a
                  href="https://elevenlabs.io/app/settings/api-keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  elevenlabs.io
                </a>
                .
              </>
            }
          >
            <SecretInput
              value={elevenlabsKey}
              onChange={(v) => {
                setElevenlabsKey(v);
                markDirty("ai");
              }}
              placeholder="sk_..."
            />
          </Field>
          <Field
            label="ElevenLabs Voice ID (opsional)"
            hint="Kosongkan = suara default. Salin Voice ID dari halaman Voices di ElevenLabs."
          >
            <input
              type="text"
              value={elevenlabsVoiceId}
              onChange={(e) => {
                setElevenlabsVoiceId(e.target.value);
                markDirty("ai");
              }}
              className="input"
              placeholder="21m00Tcm4TlvDq8ikWAM"
            />
          </Field>
          <Field
            label="Penyedia Suara Reel (TTS)"
            hint="Otomatis = pakai Qwen bila key terisi, lalu ElevenLabs → Gemini."
          >
            <select
              value={ttsProvider}
              onChange={(e) => {
                setTtsProvider(e.target.value);
                markDirty("ai");
              }}
              className="input"
            >
              <option value="auto">Otomatis (Qwen → ElevenLabs → Gemini)</option>
              <option value="qwen">Qwen / CosyVoice (Alibaba Cloud)</option>
              <option value="elevenlabs">ElevenLabs</option>
              <option value="gemini">Gemini</option>
              <option value="off">Nonaktif (tanpa suara)</option>
            </select>
          </Field>
          {/* Local / self-hosted AI (OpenAI-compatible) — extra drafting engine */}
          <div className="space-y-3 rounded-lg border border-border bg-surface-secondary p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-txt-primary">Local AI (self-hosted / Tailscale)</p>
                <p className="text-xs text-txt-muted">
                  Server AI pribadi (Ollama / LM Studio / vLLM) sebagai opsi tulis artikel selain Perplexity —
                  gratis (self-hosted), tapi tanpa akses web (riset bersumber tetap Perplexity).
                </p>
              </div>
              <ToggleSwitch
                checked={localaiEnabled}
                onChange={(v) => { setLocalaiEnabled(v); markDirty("ai"); }}
              />
            </div>

            {localaiEnabled && (
              <div className="space-y-3">
                <Field
                  label="Base URL"
                  hint="URL server OpenAI-compatible. Pakai IP Tailscale Mac mini — mis. http://100.81.47.91:11434 (Ollama) atau :1234 (LM Studio). PENTING: VPS produksi harus berada di tailnet yang sama agar bisa menjangkaunya."
                >
                  <input
                    className="input"
                    value={localaiBaseUrl}
                    onChange={(e) => { setLocalaiBaseUrl(e.target.value); markDirty("ai"); }}
                    placeholder="http://100.81.47.91:11434"
                  />
                </Field>
                <Field label="Model" hint="Nama model di server tersebut, mis. hermes3, llama3.1:8b, qwen2.5.">
                  <input
                    className="input"
                    value={localaiModel}
                    onChange={(e) => { setLocalaiModel(e.target.value); markDirty("ai"); }}
                    placeholder="hermes3"
                  />
                </Field>
                <Field label="API Key (opsional)" hint="Kosongkan bila server tak butuh auth (Ollama default). Isi bila server Anda memakai token bearer.">
                  <SecretInput
                    value={localaiKey}
                    onChange={(v) => { setLocalaiKey(v); markDirty("ai"); }}
                    placeholder="(opsional)"
                  />
                </Field>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-txt-primary">Utamakan Local AI</p>
                    <p className="text-xs text-txt-muted">Pakai Local AI lebih dulu daripada Perplexity saat menulis field artikel.</p>
                  </div>
                  <ToggleSwitch
                    checked={localaiPrefer}
                    onChange={(v) => { setLocalaiPrefer(v); markDirty("ai"); }}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleTestLocalAI}
                    disabled={testResults.localai?.loading}
                    className="btn-secondary flex items-center gap-2 text-xs"
                  >
                    {testResults.localai?.loading ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />}
                    Tes Koneksi Local AI
                  </button>
                  {testResults.localai && !testResults.localai.loading && (
                    <span className={`inline-flex items-center gap-1 text-xs ${testResults.localai.success ? "text-green-600" : "text-red-600"}`}>
                      {testResults.localai.success ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                      {testResults.localai.message}
                    </span>
                  )}
                </div>
                <p className="text-[10px] text-txt-muted">Simpan dulu sebelum tes (tes memakai konfigurasi tersimpan).</p>
              </div>
            )}
          </div>

          {/* OmniRoute — self-hosted local AI gateway */}
          <div className="space-y-3 rounded-lg border border-border bg-surface-secondary p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-txt-primary">OmniRoute (AI Gateway Lokal VPS)</p>
                <p className="text-xs text-txt-muted">
                  Router multi-provider lokal di <code className="rounded bg-surface px-1 py-0.5 text-[11px]">127.0.0.1:20128</code> untuk auto-fallback antar API/akun AI. Akses dashboard lewat SSH tunnel agar tetap aman.
                </p>
              </div>
              <ToggleSwitch
                checked={omnirouteEnabled}
                onChange={(v) => { setOmnirouteEnabled(v); markDirty("ai"); }}
              />
            </div>

            {omnirouteEnabled && (
              <div className="space-y-3">
                <Field
                  label="Base URL OmniRoute"
                  hint="Default lokal VPS: http://127.0.0.1:20128/v1 (jangan ekspos port ini ke publik)."
                >
                  <input
                    className="input"
                    value={omnirouteBaseUrl}
                    onChange={(e) => { setOmnirouteBaseUrl(e.target.value); markDirty("ai"); }}
                    placeholder="http://127.0.0.1:20128/v1"
                  />
                </Field>
                <Field
                  label="Model / Combo Alias"
                  hint="Default: auto. Combo bawaan OmniRoute v3.8.56: auto/gemini, auto/glm, auto/gpt, auto/llama, auto/minimax, auto/kimi — atau nama model provider yang sudah dihubungkan di dashboard OmniRoute."
                >
                  <input
                    className="input"
                    value={omnirouteModel}
                    onChange={(e) => { setOmnirouteModel(e.target.value); markDirty("ai"); }}
                    placeholder="auto"
                  />
                </Field>
                <Field
                  label="API Key OmniRoute (opsional)"
                  hint="Kosongkan jika OmniRoute lokal tidak mewajibkan API key, atau tempel key dari dashboard OmniRoute."
                >
                  <SecretInput
                    value={omnirouteApiKey}
                    onChange={(v) => { setOmnirouteApiKey(v); markDirty("ai"); }}
                    placeholder="(opsional)"
                  />
                </Field>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleTestOmniRoute}
                    disabled={testResults.omniroute?.loading}
                    className="btn-secondary flex items-center gap-2 text-xs"
                  >
                    {testResults.omniroute?.loading ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />}
                    Tes Koneksi OmniRoute
                  </button>
                  {testResults.omniroute && !testResults.omniroute.loading && (
                    <span className={`inline-flex items-center gap-1 text-xs ${testResults.omniroute.success ? "text-green-600" : "text-red-600"}`}>
                      {testResults.omniroute.success ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                      {testResults.omniroute.message}
                    </span>
                  )}
                </div>
                <p className="text-[10px] text-txt-muted">Simpan dulu sebelum tes (tes memakai konfigurasi tersimpan).</p>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border bg-surface-secondary px-4 py-3">
            <div>
              <p className="text-sm font-medium text-txt-primary">
                Aktifkan AI
              </p>
              <p className="text-xs text-txt-muted">
                Master switch untuk semua fitur AI (generate, sorotan, dst).
              </p>
            </div>
            <ToggleSwitch
              checked={enableAi}
              onChange={(v) => {
                setEnableAi(v);
                markDirty("ai");
              }}
            />
          </div>
          <SaveBar
            onSave={() =>
              saveSection("ai", [
                ["ai_primary_provider", aiPrimaryProvider],
                ["ai_writer_instructions", aiWriterInstructions],
                ["ai_max_tokens", aiMaxTokens],
                ["anthropic_api_key", anthropicKey],
                ["deepseek_api_key", deepseekKey],
                ["qwen_api_key", qwenKey],
                ["qwen_endpoint", qwenEndpoint],
                ["qwen_model", qwenModel],
                ["omniroute_enabled", omnirouteEnabled ? "true" : "false"],
                ["omniroute_base_url", omnirouteBaseUrl],
                ["omniroute_api_key", omnirouteApiKey],
                ["omniroute_model", omnirouteModel],
                ["gemini_api_key", geminiKey],
                ["perplexity_api_key", perplexityKey],
                ["perplexity_instructions", perplexityInstructions],
                ["perplexity_model", perplexityModel],
                ["perplexity_max_tokens", perplexityMaxTokens],
                ["perplexity_search_context", perplexitySearchContext],
                ["perplexity_combo_enabled", perplexityComboEnabled ? "true" : "false"],
                ["perplexity_research_model", perplexityResearchModel],
                ["perplexity_small_fields_deepseek", perplexitySmallFieldsDeepseek ? "true" : "false"],
                ["localai_enabled", localaiEnabled ? "true" : "false"],
                ["localai_base_url", localaiBaseUrl],
                ["localai_model", localaiModel],
                ["localai_api_key", localaiKey],
                ["localai_prefer", localaiPrefer ? "true" : "false"],
                ["elevenlabs_api_key", elevenlabsKey],
                ["elevenlabs_voice_id", elevenlabsVoiceId],
                ["tts_provider", ttsProvider],
                ["enable_ai", enableAi ? "true" : "false"],
              ])
            }
            saving={!!saving.ai}
            dirty={!!dirty.ai}
            testResult={testResults.ai}
            testButton={
              <button
                type="button"
                onClick={handleTestAi}
                disabled={testResults.ai?.loading}
                className="btn-secondary flex items-center gap-2"
              >
                <PlugZap size={14} />
                Test AI
              </button>
            }
          />
        </Section>

        {/* ============== 3. Google ============== */}
        <Section
          icon={<Globe size={18} />}
          title="3. Google Services"
          description="Indexing API + GA4 + Search Console (service account JSON)"
          active={activeSub === "google"}
        >
          <Field
            label="Service Account JSON"
            hint="Tempel JSON service account dengan field type='service_account' & private_key. Pastikan service account ditambahkan sebagai Owner di GSC + Viewer di GA4."
            error={
              googleCredentials && !googleCredentialsValidation.ok
                ? googleCredentialsValidation.error
                : ""
            }
          >
            <textarea
              rows={10}
              value={googleCredentials}
              onChange={(e) => {
                setGoogleCredentials(e.target.value);
                markDirty("google");
              }}
              className="input resize-y font-mono text-xs"
              placeholder='{"type":"service_account","project_id":"...","private_key":"-----BEGIN PRIVATE KEY-----\\n...","client_email":"..."}'
            />
          </Field>

          <div className="flex items-center justify-between rounded-lg border border-border bg-surface-secondary px-4 py-3">
            <div>
              <p className="text-sm font-medium text-txt-primary">
                Google Indexing API
              </p>
              <p className="text-xs text-txt-muted">
                Aktifkan submit URL otomatis ke Google saat artikel publish.
              </p>
            </div>
            <ToggleSwitch
              checked={googleIndexingEnabled}
              onChange={(v) => {
                setGoogleIndexingEnabled(v);
                markDirty("google");
              }}
            />
          </div>
          <Field
            label="GA4 Property ID"
            hint="Format angka, mis. 123456789. Cek di GA4 → Admin → Property Settings."
          >
            <input
              type="text"
              value={ga4PropertyId}
              onChange={(e) => {
                setGa4PropertyId(e.target.value.replace(/[^0-9]/g, ""));
                markDirty("google");
              }}
              className="input font-mono text-sm"
              placeholder="123456789"
            />
          </Field>
          <Field
            label="GA4 Measurement ID (tag pelacak)"
            hint="Format G-XXXXXXX. Cek di GA4 → Admin → Data Streams → pilih stream web. WAJIB diisi agar Google Analytics benar-benar menghitung pengunjung situs (tag dipasang otomatis di semua halaman publik)."
          >
            <input
              type="text"
              value={ga4MeasurementId}
              onChange={(e) => {
                setGa4MeasurementId(e.target.value.trim());
                markDirty("google");
              }}
              className="input font-mono text-sm"
              placeholder="G-XXXXXXXXXX"
            />
          </Field>
          <Field
            label="GSC Site URL (opsional)"
            hint="Domain property cukup masukkan 'sc-domain:kartawarta.com'. URL property masukkan 'https://kartawarta.com/'."
          >
            <input
              type="text"
              value={gscSiteUrl}
              onChange={(e) => {
                setGscSiteUrl(e.target.value);
                markDirty("google");
              }}
              className="input font-mono text-sm"
              placeholder="sc-domain:kartawarta.com"
            />
          </Field>
          <SaveBar
            onSave={() => {
              if (googleCredentials && !googleCredentialsValidation.ok) {
                showError(
                  googleCredentialsValidation.error ||
                    "JSON kredensial tidak valid",
                );
                return;
              }
              saveSection("google", [
                ["google_credentials_json", googleCredentials],
                [
                  "google_indexing_enabled",
                  googleIndexingEnabled ? "true" : "false",
                ],
                ["ga4_property_id", ga4PropertyId],
                ["ga4_measurement_id", ga4MeasurementId],
                ["gsc_site_url", gscSiteUrl],
              ]);
            }}
            saving={!!saving.google}
            dirty={!!dirty.google}
            testResult={testResults.google}
            testButton={
              <button
                type="button"
                onClick={handleTestGoogle}
                disabled={testResults.google?.loading}
                className="btn-secondary flex items-center gap-2"
              >
                <PlugZap size={14} />
                Test Google
              </button>
            }
          />
        </Section>

        {/* ============== 4. Meta ============== */}
        <Section
          icon={<Instagram size={18} />}
          title="4. Meta (Instagram + Facebook)"
          description="Token Meta Graph API v21 untuk auto-publish"
          active={activeSub === "social"}
        >
          {/* Instagram */}
          <div className="rounded-lg border border-border bg-surface-secondary/40 p-4 space-y-4">
            <div className="flex items-center gap-2">
              <Instagram size={16} className="text-primary" />
              <h3 className="text-sm font-bold text-txt-primary">Instagram</h3>
              {igHasToken && !igAccessToken && (
                <span className="ml-auto text-[10px] text-txt-muted">
                  (token sudah disimpan — kosongkan untuk pertahankan)
                </span>
              )}
            </div>
            <Field
              label="Instagram Access Token"
              hint="Long-lived token dari Meta Business / Graph Explorer. Berlaku ~60 hari."
            >
              <SecretInput
                value={igAccessToken}
                onChange={(v) => {
                  setIgAccessToken(v);
                  markDirty("social_instagram");
                }}
                placeholder={
                  igHasToken ? "(tetap pakai token tersimpan)" : "EAAB..."
                }
              />
            </Field>
            <Field
              label="IG User ID (Business Account)"
              hint="ID akun bisnis IG, bukan username. Lihat dokumentasi Meta Graph."
            >
              <input
                type="text"
                value={igUserId}
                onChange={(e) => {
                  setIgUserId(e.target.value.trim());
                  markDirty("social_instagram");
                }}
                className="input font-mono text-sm"
                placeholder="17841400000000000"
              />
            </Field>
            <div className="flex items-center justify-between rounded-lg border border-border bg-surface px-4 py-3">
              <p className="text-sm font-medium text-txt-primary">
                Aktifkan Instagram
              </p>
              <ToggleSwitch
                checked={igEnabled}
                onChange={(v) => {
                  setIgEnabled(v);
                  markDirty("social_instagram");
                }}
              />
            </div>
            <div className="flex justify-end">
              <button
                onClick={() =>
                  saveSocialScope("instagram", {
                    ...(igAccessToken
                      ? { accessToken: igAccessToken }
                      : {}),
                    igUserId: igUserId || null,
                    enabled: igEnabled,
                  })
                }
                disabled={!!saving.social_instagram || !dirty.social_instagram}
                className="btn-primary flex items-center gap-2 disabled:opacity-50"
              >
                {saving.social_instagram ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Save size={14} />
                )}
                Simpan Instagram
              </button>
            </div>
          </div>

          {/* Facebook */}
          <div className="rounded-lg border border-border bg-surface-secondary/40 p-4 space-y-4">
            <div className="flex items-center gap-2">
              <Facebook size={16} className="text-primary" />
              <h3 className="text-sm font-bold text-txt-primary">Facebook</h3>
              {fbHasToken && !fbAccessToken && (
                <span className="ml-auto text-[10px] text-txt-muted">
                  (token sudah disimpan)
                </span>
              )}
            </div>
            <Field
              label="Facebook Page Access Token"
              hint="Page-level token dari Meta Business / Graph Explorer."
            >
              <SecretInput
                value={fbAccessToken}
                onChange={(v) => {
                  setFbAccessToken(v);
                  markDirty("social_facebook");
                }}
                placeholder={
                  fbHasToken ? "(tetap pakai token tersimpan)" : "EAAB..."
                }
              />
            </Field>
            <Field label="Facebook Page ID">
              <input
                type="text"
                value={fbPageId}
                onChange={(e) => {
                  setFbPageId(e.target.value.trim());
                  markDirty("social_facebook");
                }}
                className="input font-mono text-sm"
                placeholder="100012345678901"
              />
            </Field>
            <div className="space-y-2">
              <label className="block text-sm font-medium text-txt-primary">
                Mode Posting Facebook
              </label>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <label 
                  className={`flex flex-col p-4 rounded-lg border transition-all cursor-pointer select-none ${
                    fbPostMode === "link" ? "border-primary bg-primary/5" : "border-border hover:border-slate-400"
                  }`}
                >
                  <div className="flex items-center gap-2 mb-1.5">
                    <input
                      type="radio"
                      name="fbPostMode"
                      className="accent-primary h-4 w-4 shrink-0"
                      checked={fbPostMode === "link"}
                      onChange={() => {
                        setFbPostMode("link");
                        markDirty("social_facebook");
                      }}
                    />
                    <span className="text-sm font-semibold text-txt-primary">Link Share</span>
                  </div>
                  <span className="text-xs text-txt-secondary leading-relaxed pl-6">
                    Membagikan artikel dengan kartu pratinjau (*link card*) standard Facebook. Gambar diambil otomatis dari Open Graph artikel.
                  </span>
                </label>

                <label 
                  className={`flex flex-col p-4 rounded-lg border transition-all cursor-pointer select-none ${
                    fbPostMode === "photo" ? "border-primary bg-primary/5" : "border-border hover:border-slate-400"
                  }`}
                >
                  <div className="flex items-center gap-2 mb-1.5">
                    <input
                      type="radio"
                      name="fbPostMode"
                      className="accent-primary h-4 w-4 shrink-0"
                      checked={fbPostMode === "photo"}
                      onChange={() => {
                        setFbPostMode("photo");
                        markDirty("social_facebook");
                      }}
                    />
                    <span className="text-sm font-semibold text-txt-primary">Single Photo</span>
                  </div>
                  <span className="text-xs text-txt-secondary leading-relaxed pl-6">
                    Mengunggah gambar templat kustom Anda yang cantik sebagai **Foto** tunggal, dengan tautan baca otomatis tersemat di teks caption.
                  </span>
                </label>

                <label 
                  className={`flex flex-col p-4 rounded-lg border transition-all cursor-pointer select-none ${
                    fbPostMode === "both" ? "border-primary bg-primary/5" : "border-border hover:border-slate-400"
                  }`}
                >
                  <div className="flex items-center gap-2 mb-1.5">
                    <input
                      type="radio"
                      name="fbPostMode"
                      className="accent-primary h-4 w-4 shrink-0"
                      checked={fbPostMode === "both"}
                      onChange={() => {
                        setFbPostMode("both");
                        markDirty("social_facebook");
                      }}
                    />
                    <span className="text-sm font-semibold text-txt-primary">Keduanya (Dua Post)</span>
                  </div>
                  <span className="text-xs text-txt-secondary leading-relaxed pl-6">
                    Menerbitkan **dua postingan terpisah sekaligus** sekali klik: 1 post Link Share bawaan, dan 1 post Foto kustom templat Anda.
                  </span>
                </label>
              </div>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border bg-surface px-4 py-3">
              <p className="text-sm font-medium text-txt-primary">
                Aktifkan Facebook
              </p>
              <ToggleSwitch
                checked={fbEnabled}
                onChange={(v) => {
                  setFbEnabled(v);
                  markDirty("social_facebook");
                }}
              />
            </div>
            <div className="flex justify-end">
              <button
                onClick={() =>
                  saveSocialScope("facebook", {
                    ...(fbAccessToken
                      ? { accessToken: fbAccessToken }
                      : {}),
                    pageId: fbPageId || null,
                    postMode: fbPostMode,
                    enabled: fbEnabled,
                  })
                }
                disabled={!!saving.social_facebook || !dirty.social_facebook}
                className="btn-primary flex items-center gap-2 disabled:opacity-50"
              >
                {saving.social_facebook ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Save size={14} />
                )}
                Simpan Facebook
              </button>
            </div>
          </div>

          {/* Threads */}
          <div className="rounded-lg border border-border bg-surface-secondary/40 p-4 space-y-4">
            <div className="flex items-center gap-2">
              <Share2 size={16} className="text-primary" />
              <h3 className="text-sm font-bold text-txt-primary">Threads</h3>
              {threadsHasToken && !threadsAccessToken && (
                <span className="ml-auto text-[10px] text-txt-muted">
                  (token sudah disimpan — kosongkan untuk pertahankan)
                </span>
              )}
            </div>
            <Field
              label="Threads Access Token"
              hint="Long-lived token dari Meta Developers / Threads API Explorer."
            >
              <SecretInput
                value={threadsAccessToken}
                onChange={(v) => {
                  setThreadsAccessToken(v);
                  markDirty("social_threads");
                }}
                placeholder={
                  threadsHasToken ? "(tetap pakai token tersimpan)" : "THAB..."
                }
              />
            </Field>
            <Field label="Threads User ID">
              <input
                type="text"
                value={threadsUserId}
                onChange={(e) => {
                  setThreadsUserId(e.target.value.trim());
                  markDirty("social_threads");
                }}
                className="input font-mono text-sm"
                placeholder="100012345678901"
              />
            </Field>
            <div className="flex items-center justify-between rounded-lg border border-border bg-surface px-4 py-3">
              <p className="text-sm font-medium text-txt-primary">
                Aktifkan Threads
              </p>
              <ToggleSwitch
                checked={threadsEnabled}
                onChange={(v) => {
                  setThreadsEnabled(v);
                  markDirty("social_threads");
                }}
              />
            </div>
            <div className="flex justify-end">
              <button
                onClick={() =>
                  saveSocialScope("threads", {
                    ...(threadsAccessToken
                      ? { accessToken: threadsAccessToken }
                      : {}),
                    threadsUserId: threadsUserId || null,
                    enabled: threadsEnabled,
                  })
                }
                disabled={!!saving.social_threads || !dirty.social_threads}
                className="btn-primary flex items-center gap-2 disabled:opacity-50"
              >
                {saving.social_threads ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Save size={14} />
                )}
                Simpan Threads
              </button>
            </div>
          </div>

          {/* Test publish */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
            <div className="text-xs">
              {testResults.meta?.loading && (
                <span className="flex items-center gap-1.5 text-txt-secondary">
                  <Loader2 size={12} className="animate-spin" /> Menguji…
                </span>
              )}
              {testResults.meta &&
                !testResults.meta.loading &&
                testResults.meta.success === true && (
                  <span className="flex items-center gap-1.5 text-green-600">
                    <CheckCircle2 size={12} /> {testResults.meta.message}
                  </span>
                )}
              {testResults.meta &&
                !testResults.meta.loading &&
                testResults.meta.success === false && (
                  <span className="flex items-center gap-1.5 text-red-600">
                    <XCircle size={12} /> {testResults.meta.message}
                  </span>
                )}
            </div>
            <button
              type="button"
              onClick={handleTestMeta}
              disabled={testResults.meta?.loading}
              className="btn-secondary flex items-center gap-2"
            >
              <PlugZap size={14} />
              Test Publish
            </button>
          </div>
          <p className="text-[11px] text-txt-muted flex items-center gap-1">
            <AlertTriangle size={11} className="text-yellow-600" />
            Test publish memakai artikel PUBLISHED terbaru. Hasil masuk DRAFT
            kalau Mode Draft aktif.
          </p>
        </Section>

        {/* ============== 5. Twitter ============== */}
        <Section
          icon={<Twitter size={18} />}
          title="5. Twitter / X"
          description="5 keys untuk Twitter API v2"
          active={activeSub === "twitter"}
        >
          <Field label="Bearer Token">
            <SecretInput
              value={twBearer}
              onChange={(v) => {
                setTwBearer(v);
                markDirty("twitter");
              }}
              placeholder="AAAAA..."
            />
          </Field>
          <Field label="Access Token">
            <SecretInput
              value={twAccessToken}
              onChange={(v) => {
                setTwAccessToken(v);
                markDirty("twitter");
              }}
            />
          </Field>
          <Field label="Access Token Secret">
            <SecretInput
              value={twAccessSecret}
              onChange={(v) => {
                setTwAccessSecret(v);
                markDirty("twitter");
              }}
            />
          </Field>
          <Field label="Consumer Key (API Key)">
            <SecretInput
              value={twConsumerKey}
              onChange={(v) => {
                setTwConsumerKey(v);
                markDirty("twitter");
              }}
            />
          </Field>
          <Field label="Consumer Secret (API Secret)">
            <SecretInput
              value={twConsumerSecret}
              onChange={(v) => {
                setTwConsumerSecret(v);
                markDirty("twitter");
              }}
            />
          </Field>
          <SaveBar
            onSave={() =>
              saveSection("twitter", [
                ["twitter_bearer_token", twBearer],
                ["twitter_access_token", twAccessToken],
                ["twitter_access_secret", twAccessSecret],
                ["twitter_consumer_key", twConsumerKey],
                ["twitter_consumer_secret", twConsumerSecret],
              ])
            }
            saving={!!saving.twitter}
            dirty={!!dirty.twitter}
            testButton={
              <button
                type="button"
                disabled
                className="btn-secondary opacity-50 flex items-center gap-2"
                title="Test Twitter belum tersedia"
              >
                <PlugZap size={14} /> Test (segera)
              </button>
            }
          />
          <p className="text-[11px] text-txt-muted flex items-center gap-1">
            <AlertTriangle size={11} className="text-yellow-600" />
            Test endpoint Twitter belum tersedia. Validasi dengan men-tweet
            manual via Phase 4 publisher saat sudah live.
          </p>
        </Section>

        {/* ============== 6. Cloudflare ============== */}
        <Section
          icon={<Cloud size={18} />}
          title="6. Cloudflare"
          description="API token + Zone ID untuk cache purge"
          active={activeSub === "cloudflare"}
        >
          <Field
            label="API Token"
            hint="Buat token di Cloudflare → My Profile → API Tokens dengan permission Zone.Cache Purge."
          >
            <SecretInput
              value={cfApiToken}
              onChange={(v) => {
                setCfApiToken(v);
                markDirty("cloudflare");
              }}
              placeholder="cf_token_..."
            />
          </Field>
          <Field
            label="Zone ID"
            hint="Lihat di Cloudflare dashboard → Domain → Overview → API → Zone ID."
          >
            <input
              type="text"
              value={cfZoneId}
              onChange={(e) => {
                setCfZoneId(e.target.value.trim());
                markDirty("cloudflare");
              }}
              className="input font-mono text-sm"
              placeholder="abc123..."
            />
          </Field>
          <SaveBar
            onSave={() =>
              saveSection("cloudflare", [
                ["cloudflare_api_token", cfApiToken],
                ["cloudflare_zone_id", cfZoneId],
              ])
            }
            saving={!!saving.cloudflare}
            dirty={!!dirty.cloudflare}
            testResult={testResults.cloudflare}
            testButton={
              <button
                type="button"
                onClick={handleTestCloudflare}
                disabled={testResults.cloudflare?.loading}
                className="btn-secondary flex items-center gap-2"
              >
                <PlugZap size={14} />
                Test Purge
              </button>
            }
          />
        </Section>

        {/* ============== 7. Resend ============== */}
        <Section
          icon={<Mail size={18} />}
          title="7. Resend (Email)"
          description="API key + alamat pengirim untuk notifikasi email"
          active={activeSub === "email"}
        >
          <Field
            label="Resend API Key"
            hint={
              <>
                Dapatkan di{" "}
                <a
                  href="https://resend.com/api-keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  resend.com/api-keys
                </a>
              </>
            }
          >
            <SecretInput
              value={resendKey}
              onChange={(v) => {
                setResendKey(v);
                markDirty("email");
              }}
              placeholder="re_..."
            />
          </Field>
          <Field
            label="Email Pengirim (From)"
            hint="Format: 'Nama <email@domain>'. Domain harus sudah verified di Resend."
            error={emailFromErr}
          >
            <input
              type="text"
              value={emailFrom}
              onChange={(e) => {
                setEmailFrom(e.target.value);
                markDirty("email");
              }}
              className="input"
              placeholder="Kartawarta <noreply@kartawarta.com>"
            />
          </Field>
          <SaveBar
            onSave={() =>
              saveSection("email", [
                ["resend_api_key", resendKey],
                ["notification_email_from", emailFrom],
              ])
            }
            saving={!!saving.email}
            dirty={!!dirty.email && !emailFromErr}
            testResult={testResults.email}
            testButton={
              <button
                type="button"
                onClick={handleTestEmail}
                disabled={testResults.email?.loading}
                className="btn-secondary flex items-center gap-2"
              >
                <PlugZap size={14} />
                Kirim Email Tes
              </button>
            }
          />
        </Section>

        {/* ============== Kartu Anggota (KTA) ============== */}
        <Section
          icon={<CreditCard size={18} />}
          title="Kartu Anggota (KTA) & Lanyard Pers"
          description="Pejabat, tanda tangan, logo & No. Dewan Pers yang tercetak di KTA dan lanyard semua user"
          active={activeSub === "kta"}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Nama Direktur Kartawarta" hint="Tercetak di kartu sebagai penanda tangan.">
              <input
                type="text"
                value={ktaDirectorName}
                onChange={(e) => { setKtaDirectorName(e.target.value); markDirty("kta"); }}
                className="input"
                placeholder="Nama lengkap direktur"
              />
            </Field>
            <Field label="Nama Ketua Umum PWI Pusat">
              <input
                type="text"
                value={ktaPwiName}
                onChange={(e) => { setKtaPwiName(e.target.value); markDirty("kta"); }}
                className="input"
                placeholder="Nama ketua umum PWI Pusat"
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="No. Verifikasi Dewan Pers" hint="Tercetak di kartu & lanyard. Kosong = pakai default.">
              <input
                type="text"
                value={ktaDewanPersNumber}
                onChange={(e) => { setKtaDewanPersNumber(e.target.value); markDirty("kta"); }}
                className="input"
                placeholder="608/DP-Verifikasi/K/XI/2020"
              />
            </Field>
            <Field label="Tempat Terbit" hint='Tercetak "Diterbitkan di …". Default: Bandung.'>
              <input
                type="text"
                value={ktaIssuePlace}
                onChange={(e) => { setKtaIssuePlace(e.target.value); markDirty("kta"); }}
                className="input"
                placeholder="Bandung"
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <KtaImageField label="TTD Direktur (PNG transparan)" url={ktaDirectorSig} uploading={ktaUploading === "dir"}
              onPick={(f) => uploadKtaImage("dir", f, setKtaDirectorSig)} onClear={() => { setKtaDirectorSig(""); markDirty("kta"); }} />
            <KtaImageField label="TTD Ketua PWI (PNG transparan)" url={ktaPwiSig} uploading={ktaUploading === "pwi"}
              onPick={(f) => uploadKtaImage("pwi", f, setKtaPwiSig)} onClear={() => { setKtaPwiSig(""); markDirty("kta"); }} />
            <KtaImageField label="Logo kartu (opsional)" url={ktaCardLogo} uploading={ktaUploading === "logo"}
              onPick={(f) => uploadKtaImage("logo", f, setKtaCardLogo)} onClear={() => { setKtaCardLogo(""); markDirty("kta"); }} />
            <KtaImageField label="Logo Dewan Pers (PNG, opsional)" url={ktaDewanPersLogo} uploading={ktaUploading === "dp"}
              onPick={(f) => uploadKtaImage("dp", f, setKtaDewanPersLogo)} onClear={() => { setKtaDewanPersLogo(""); markDirty("kta"); }} />
          </div>

          <SaveBar
            onSave={() =>
              saveSection("kta", [
                ["kta_director_name", ktaDirectorName],
                ["kta_director_signature", ktaDirectorSig],
                ["kta_pwi_chairman_name", ktaPwiName],
                ["kta_pwi_chairman_signature", ktaPwiSig],
                ["kta_card_logo", ktaCardLogo],
                ["kta_dewan_pers_logo", ktaDewanPersLogo],
                ["kta_dewan_pers_number", ktaDewanPersNumber],
                ["kta_issue_place", ktaIssuePlace],
              ])
            }
            saving={!!saving.kta}
            dirty={!!dirty.kta}
          />
        </Section>

        {/* ============== 9. Toggle Global ============== */}
        <Section
          icon={<ToggleRight size={18} />}
          title="9. Toggle Global"
          description="Switch komentar publik & mode maintenance"
          active={activeSub === "global"}
        >
          <div className="flex items-center justify-between rounded-lg border border-border bg-surface-secondary px-4 py-3">
            <div>
              <p className="text-sm font-medium text-txt-primary">
                Aktifkan Komentar
              </p>
              <p className="text-xs text-txt-muted">
                Pembaca dapat meninggalkan komentar di artikel.
              </p>
            </div>
            <ToggleSwitch
              checked={enableComments}
              onChange={(v) => {
                setEnableComments(v);
                markDirty("global");
              }}
            />
          </div>
          <div className="flex items-center justify-between rounded-lg border border-yellow-200 bg-yellow-50 px-4 py-3">
            <div>
              <p className="text-sm font-medium text-yellow-900">
                Mode Maintenance
              </p>
              <p className="text-xs text-yellow-800">
                Tampilkan halaman maintenance ke pengunjung publik (panel
                tetap dapat diakses).
              </p>
            </div>
            <ToggleSwitch
              checked={maintenanceMode}
              onChange={(v) => {
                setMaintenanceMode(v);
                markDirty("global");
              }}
            />
          </div>
          <SaveBar
            onSave={() =>
              saveSection("global", [
                ["enable_comments", enableComments ? "true" : "false"],
                ["maintenance_mode", maintenanceMode ? "true" : "false"],
              ])
            }
            saving={!!saving.global}
            dirty={!!dirty.global}
          />
        </Section>
      </div>
    </div>
  );
}
