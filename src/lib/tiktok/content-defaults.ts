import { prisma } from "@/lib/prisma";

export const TIKTOK_CONTENT_DEFAULTS_KEY = "tiktok_content_defaults";

export type TiktokLayoutTheme = "EDITORIAL_NAVY" | "CRIMSON_BREAKING" | "DARK_MINIMAL";
export type TiktokVoVoice = "kore" | "aoede" | "iapetus" | "charon" | "fenrir" | "puck";

export interface TiktokContentDefaults {
  layoutTheme: TiktokLayoutTheme;
  showHeaderBrand: boolean;
  showCategoryBadge: boolean;
  showSourceCredit: boolean;
  brandLabel: string;
  watermarkText: string;
  ctaClosingText: string;
  captionHighlightColor: string;
  captionFontSize: number;
  defaultBgmUrl: string | null;
  defaultBgmVolume: number;
  defaultVoVoice: TiktokVoVoice;
  defaultCategoryLabel: string;
  defaultSourceCredit: string;
  defaultHashtags: string;
  defaultClosingScript: string;
  defaultPhotoDurationSec: number;
  maxTotalDurationSec: number;
}

export const DEFAULT_TIKTOK_CONTENT_DEFAULTS: TiktokContentDefaults = {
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
};

export async function getTiktokContentDefaults(): Promise<TiktokContentDefaults> {
  try {
    const row = await prisma.systemSetting.findUnique({
      where: { key: TIKTOK_CONTENT_DEFAULTS_KEY },
      select: { value: true },
    });
    if (!row?.value) return { ...DEFAULT_TIKTOK_CONTENT_DEFAULTS };
    const parsed = JSON.parse(row.value) as Partial<TiktokContentDefaults>;
    return { ...DEFAULT_TIKTOK_CONTENT_DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULT_TIKTOK_CONTENT_DEFAULTS };
  }
}

export async function saveTiktokContentDefaults(
  patch: Partial<TiktokContentDefaults>,
): Promise<TiktokContentDefaults> {
  const current = await getTiktokContentDefaults();
  const next: TiktokContentDefaults = { ...current, ...patch };
  await prisma.systemSetting.upsert({
    where: { key: TIKTOK_CONTENT_DEFAULTS_KEY },
    update: { value: JSON.stringify(next) },
    create: { key: TIKTOK_CONTENT_DEFAULTS_KEY, value: JSON.stringify(next) },
  });
  return next;
}
