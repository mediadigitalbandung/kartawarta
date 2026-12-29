"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
import {
  LayoutDashboard,
  FileText,
  Users,
  Megaphone,
  Flag,
  FolderOpen,
  History,
  Menu,
  X,
  ClipboardCheck,
  ChevronRight,
  Bell,
  Settings,
  BarChart3,
  Vote,
  Sparkles,
  LogOut,
  MessageCircle,
  ImageIcon,
  Mail,
  Search,
  XCircle,
  CheckCircle,
  AlertCircle,
  Clock,
  Bot,
  Globe,
  Share2,
  Lightbulb,
  Hash,
  TrendingUp,
  BookOpen,
  Video,
  RadioTower,
  Layers,
  ExternalLink,
  Store,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { roleLabelsMap, EDITOR_ROLES } from "@/lib/roles";

interface MenuItem {
  name: string;
  href: string;
  icon: React.ElementType;
  adminOnly?: boolean;
  managementOnly?: boolean;
  editorOnly?: boolean;
}

interface MenuGroup {
  label: string;
  items: MenuItem[];
}

const menuGroups: MenuGroup[] = [
  {
    label: "Redaksi",
    items: [
      { name: "Dashboard", href: "/panel/dashboard", icon: LayoutDashboard },
      { name: "Artikel", href: "/panel/artikel", icon: FileText },
      { name: "Auto Artikel", href: "/panel/auto-artikel", icon: Bot, adminOnly: true },
      { name: "Material Artikel", href: "/panel/material-artikel", icon: Sparkles, editorOnly: true },
      { name: "Sumber Berita", href: "/panel/sumber-berita", icon: Globe },
      { name: "Riwayat Review", href: "/panel/riwayat-review", icon: ClipboardCheck, editorOnly: true },
    ],
  },
  {
    label: "Konten & Topik",
    items: [
      { name: "Kategori", href: "/panel/kategori", icon: FolderOpen, editorOnly: true },
      { name: "Topik", href: "/panel/topik", icon: Layers, managementOnly: true },
      { name: "Tags", href: "/panel/tags", icon: Hash, editorOnly: true },
      { name: "Sorotan", href: "/panel/sorotan", icon: Lightbulb, editorOnly: true },
      { name: "Live Blog", href: "/panel/live-blogs", icon: RadioTower, editorOnly: true },
      { name: "Media", href: "/panel/media", icon: ImageIcon, editorOnly: true },
      { name: "Polling", href: "/panel/polling", icon: Vote, managementOnly: true },
    ],
  },
  {
    label: "Distribusi & Sosmed",
    items: [
      { name: "Sosial Media", href: "/panel/social", icon: Share2, adminOnly: true },
      { name: "Status Sosmed", href: "/panel/sosial-status", icon: Share2 },
      { name: "TikTok", href: "/panel/tiktok", icon: Video, editorOnly: true },
      { name: "Komentar", href: "/panel/komentar", icon: MessageCircle, editorOnly: true },
      { name: "Newsletter", href: "/panel/newsletter-subscribers", icon: Mail, managementOnly: true },
      { name: "Email", href: "/panel/email", icon: Mail, adminOnly: true },
    ],
  },
  {
    label: "Analitik & Audit",
    items: [
      { name: "Analytics", href: "/panel/analytics", icon: BarChart3, adminOnly: true },
      { name: "Statistik", href: "/panel/statistik", icon: TrendingUp },
      { name: "SEO", href: "/panel/seo", icon: Search, adminOnly: true },
      { name: "Laporan", href: "/panel/laporan", icon: Flag, editorOnly: true },
      { name: "Aktivitas", href: "/panel/aktivitas", icon: History, adminOnly: true },
    ],
  },
  {
    label: "Sistem & Akun",
    items: [
      { name: "Redaksi", href: "/panel/redaksi", icon: Users, managementOnly: true },
      { name: "Pengguna", href: "/panel/pengguna", icon: Users, adminOnly: true },
      { name: "Produk & UMKM", href: "/panel/produk", icon: Store, adminOnly: true },
      { name: "Iklan", href: "/panel/iklan", icon: Megaphone, managementOnly: true },
      { name: "Pengaturan", href: "/panel/pengaturan", icon: Settings, adminOnly: true },
      { name: "Dokumentasi", href: "/panel/dokumentasi", icon: BookOpen, adminOnly: true },
    ],
  },
];

const allMenuItems: MenuItem[] = menuGroups.flatMap((g) => g.items);

interface NotificationItem {
  id: string;
  userId: string;
  type: string;
  title: string;
  message: string;
  link: string | null;
  isRead: boolean;
  createdAt: string;
}

type NotifIconType = "article_rejected" | "article_in_review" | "article_approved" | "article_published" | "default";

const NOTIF_ICON_MAP: Record<NotifIconType, { icon: React.ElementType; bg: string; color: string }> = {
  article_rejected: { icon: XCircle, bg: "bg-red-50", color: "text-secondary" },
  article_in_review: { icon: ClipboardCheck, bg: "bg-amber-50", color: "text-amber-700" },
  article_approved: { icon: CheckCircle, bg: "bg-emerald-50", color: "text-emerald-700" },
  article_published: { icon: CheckCircle, bg: "bg-primary-light", color: "text-primary" },
  default: { icon: Bell, bg: "bg-stone-100", color: "text-stone-500" },
};

function getNotifIcon(type: string) {
  return NOTIF_ICON_MAP[type as NotifIconType] || NOTIF_ICON_MAP.default;
}

function timeAgo(dateStr: string): string {
  const now = new Date();
  const date = new Date(dateStr);
  const diffMin = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60000));
  if (diffMin < 1) return "Baru saja";
  if (diffMin < 60) return `${diffMin} menit lalu`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} jam lalu`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay} hari lalu`;
  return date.toLocaleDateString("id-ID", { day: "numeric", month: "short" });
}

export default function PanelLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { data: session, status } = useSession();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [menuQuery, setMenuQuery] = useState("");
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);

  const userRole = session?.user?.role || "";
  const isAdmin = userRole === "SUPER_ADMIN";
  const isMgmt = userRole === "SUPER_ADMIN" || userRole === "CHIEF_EDITOR";
  const isEditor = EDITOR_ROLES.includes(userRole);

  const currentNav = pathname
    ? allMenuItems.find(
        (i) => pathname === i.href || pathname.startsWith(i.href + "/")
      )
    : undefined;
  const currentGroup = pathname
    ? menuGroups.find((g) =>
        g.items.some((i) => pathname === i.href || pathname.startsWith(i.href + "/"))
      )
    : undefined;
  const currentTitle = currentNav?.name ?? "Dashboard";

  const fetchNotifications = useCallback(async () => {
    if (!session?.user) return;
    try {
      const res = await fetch("/api/notifications?limit=20");
      if (res.ok) {
        const json = await res.json();
        setNotifications(json.data?.notifications || []);
        setUnreadCount(json.data?.unreadCount || 0);
      }
    } catch {
      // non-critical
    }
  }, [session?.user]);

  useEffect(() => {
    fetchNotifications();
    const interval = setInterval(fetchNotifications, 30000);
    return () => clearInterval(interval);
  }, [fetchNotifications]);

  useEffect(() => {
    if (sidebarOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => { document.body.style.overflow = ""; };
  }, [sidebarOpen]);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  const isSessionInvalid =
    status !== "loading" &&
    (!session || Boolean((session.user as Record<string, unknown>)?.invalid));

  useEffect(() => {
    if (isSessionInvalid) {
      signOut({ callbackUrl: "/login?reason=session_expired" });
    }
  }, [isSessionInvalid]);

  const filteredGroups = useMemo(() => {
    const q = menuQuery.trim().toLowerCase();
    return menuGroups
      .map((group) => ({
        label: group.label,
        items: group.items.filter((item) => {
          if (item.adminOnly && !isAdmin) return false;
          if (item.managementOnly && !isMgmt) return false;
          if (item.editorOnly && !isEditor) return false;
          if (q && !item.name.toLowerCase().includes(q) && !group.label.toLowerCase().includes(q)) {
            return false;
          }
          return true;
        }),
      }))
      .filter((g) => g.items.length > 0);
  }, [isAdmin, isMgmt, isEditor, menuQuery]);

  if (status === "loading" || !session || isSessionInvalid) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center bg-[#faf9f6]">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary/25 border-t-primary" />
      </div>
    );
  }

  const markAllRead = async () => {
    try {
      await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ all: true }),
      });
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch { /* non-critical */ }
  };

  const markOneRead = async (id: string) => {
    try {
      await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [id] }),
      });
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, isRead: true } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
    } catch { /* non-critical */ }
  };

  const sidebarContent = (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Calm brand header */}
      <div className="flex h-15 shrink-0 items-center justify-between px-4 pt-4 pb-3">
        <Link href="/panel/dashboard" className="min-w-0 leading-none group">
          <span className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 rounded-full bg-secondary" aria-hidden />
            <span className="font-serif text-[19px] font-bold tracking-tight text-primary">
              Kartawarta
            </span>
          </span>
          <span className="mt-1 block pl-4 text-[11px] font-medium text-stone-500">
            Meja Redaksi
          </span>
        </Link>
        <button
          onClick={() => setSidebarOpen(false)}
          className="rounded-md p-1.5 text-stone-500 hover:bg-black/5 hover:text-stone-900 lg:hidden"
          aria-label="Tutup sidebar"
        >
          <X size={18} />
        </button>
      </div>

      {/* Quick menu search */}
      <div className="shrink-0 px-3 pb-3">
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-400" aria-hidden />
          <input
            type="text"
            value={menuQuery}
            onChange={(e) => setMenuQuery(e.target.value)}
            placeholder="Cari menu..."
            aria-label="Cari menu CMS"
            className="w-full rounded-md border border-stone-200/90 bg-white/80 py-1.5 pl-8 pr-7 text-[12.5px] text-stone-800 placeholder:text-stone-400 transition-colors focus:border-primary/40 focus:bg-white focus:outline-none"
          />
          {menuQuery && (
            <button
              type="button"
              onClick={() => setMenuQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700"
              aria-label="Hapus pencarian menu"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Grouped navigation */}
      <nav className="flex-1 overflow-y-auto overscroll-contain px-2.5 pb-4 space-y-5">
        {filteredGroups.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-stone-400">
            Menu tidak ditemukan
          </p>
        ) : (
          filteredGroups.map((group) => (
            <div key={group.label}>
              <p className="px-2.5 pb-1.5 text-[11px] font-medium text-stone-400">
                {group.label}
              </p>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive =
                    pathname === item.href || pathname.startsWith(item.href + "/");
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setSidebarOpen(false)}
                      className={cn(
                        "group flex items-center gap-2.5 rounded-md px-2.5 py-[7px] text-[13px] transition-all duration-150",
                        isActive
                          ? "bg-white font-semibold text-primary shadow-[0_1px_2px_rgba(20,22,24,0.06)] ring-1 ring-stone-200/80"
                          : "font-medium text-stone-600 hover:bg-black/[0.04] hover:text-stone-900"
                      )}
                    >
                      <Icon
                        size={15}
                        strokeWidth={isActive ? 2.1 : 1.75}
                        className={cn(
                          "shrink-0 transition-colors",
                          isActive ? "text-secondary" : "text-stone-400 group-hover:text-stone-600"
                        )}
                      />
                      <span className="truncate">{item.name}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </nav>

      {/* Calm user footer */}
      <div className="shrink-0 border-t border-stone-200/80 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        <Link
          href="/panel/profil"
          onClick={() => setSidebarOpen(false)}
          className="group flex items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:bg-black/[0.04]"
          aria-label="Buka profil saya"
        >
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-semibold text-white">
            {session.user.name?.charAt(0)?.toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold text-stone-800">
              {session.user.name}
            </p>
            <p className="truncate text-[11px] text-stone-500">
              {roleLabelsMap[session.user.role] || session.user.role.replace(/_/g, " ")}
            </p>
          </div>
          <ChevronRight size={14} className="text-stone-400 group-hover:text-stone-700" />
        </Link>
        <div className="mt-1 flex items-center gap-1 px-1">
          <a
            href="/"
            target="_blank"
            rel="noopener noreferrer"
            className="flex flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-[12px] font-medium text-stone-500 transition-colors hover:bg-black/[0.04] hover:text-primary"
          >
            <ExternalLink size={13} />
            Lihat situs
          </a>
          <button
            onClick={async () => {
              try {
                await fetch("/api/auth/logout", { method: "POST" });
              } catch {
                /* ignore */
              } finally {
                await signOut({ callbackUrl: "/login" });
              }
            }}
            className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[12px] font-medium text-stone-500 transition-colors hover:bg-red-50 hover:text-secondary"
            aria-label="Keluar"
          >
            <LogOut size={13} />
            Keluar
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#faf9f6]">
      <div className="flex">
        {/* Mobile sidebar overlay */}
        {sidebarOpen && (
          <div
            className="fixed inset-0 z-40 bg-stone-900/40 backdrop-blur-[1px] lg:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-label="Tutup menu"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setSidebarOpen(false); }}
          />
        )}

        {/* Warm light editorial sidebar */}
        <aside
          id="panel-sidebar"
          role="navigation"
          aria-label="Navigasi panel"
          className={cn(
            "fixed left-0 top-0 z-50 h-[100dvh] w-60 border-r border-stone-200/80 bg-[#f4f2ec] transition-transform duration-200 overflow-hidden",
            "lg:translate-x-0 lg:z-40",
            sidebarOpen ? "translate-x-0" : "-translate-x-full"
          )}
        >
          {sidebarContent}
        </aside>

        {/* Main workspace */}
        <main className="flex-1 lg:ml-60 min-w-0">
          {/* Calm sticky top bar */}
          <div className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-stone-200/80 bg-[#faf9f6]/95 px-4 sm:px-6 backdrop-blur-sm">
            <div className="flex min-w-0 items-center gap-2.5 text-sm">
              <button
                onClick={() => setSidebarOpen(true)}
                className="rounded-md p-1.5 text-stone-600 hover:bg-black/5 lg:hidden"
                aria-label="Buka menu navigasi panel"
                aria-expanded={sidebarOpen}
                aria-controls="panel-sidebar"
              >
                <Menu size={20} />
              </button>
              <span className="hidden text-stone-400 sm:inline">
                {currentGroup?.label || "Redaksi"}
              </span>
              <span className="hidden text-stone-300 sm:inline" aria-hidden>/</span>
              <span className="truncate font-semibold text-stone-900">
                {currentTitle}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <Link
                href="/panel/artikel/baru"
                className="hidden sm:inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-primary-dark"
              >
                <FileText size={13} />
                Tulis artikel
              </Link>

              {/* Notification bell */}
              <div className="relative" ref={notifRef}>
                <button
                  onClick={() => setNotifOpen(!notifOpen)}
                  className="relative rounded-md p-2 text-stone-500 transition-colors hover:bg-black/[0.04] hover:text-stone-900"
                  aria-label="Notifikasi"
                >
                  <Bell size={18} />
                  {unreadCount > 0 && (
                    <span className="absolute right-0.5 top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-secondary px-1 text-[9px] font-bold text-white">
                      {unreadCount > 99 ? "99+" : unreadCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute right-0 top-full mt-1.5 w-80 overflow-hidden rounded-lg border border-stone-200 bg-white shadow-[0_8px_24px_-6px_rgba(20,22,24,0.12)]">
                    <div className="flex items-center justify-between border-b border-stone-100 px-4 py-3">
                      <h3 className="text-sm font-semibold text-stone-900">Notifikasi</h3>
                      {unreadCount > 0 && (
                        <button
                          onClick={markAllRead}
                          className="text-xs font-medium text-primary hover:underline"
                        >
                          Tandai dibaca
                        </button>
                      )}
                    </div>

                    {notifications.length === 0 ? (
                      <div className="px-4 py-8 text-center">
                        <Bell size={24} className="mx-auto mb-2 text-stone-300" />
                        <p className="text-xs text-stone-500">Belum ada notifikasi baru</p>
                      </div>
                    ) : (
                      <div className="max-h-80 overflow-y-auto divide-y divide-stone-100">
                        {notifications.map((notif) => {
                          const config = getNotifIcon(notif.type);
                          const Icon = config.icon;
                          return (
                            <Link
                              key={notif.id}
                              href={notif.link || "/panel/dashboard"}
                              onClick={() => {
                                markOneRead(notif.id);
                                setNotifOpen(false);
                              }}
                              className={cn(
                                "flex items-start gap-3 px-4 py-3 transition-colors hover:bg-stone-50",
                                !notif.isRead && "bg-primary-light/25"
                              )}
                            >
                              <div className={cn("flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md", config.bg)}>
                                <Icon size={15} className={config.color} />
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2">
                                  <p className="truncate text-xs font-semibold text-stone-900">{notif.title}</p>
                                  {!notif.isRead && (
                                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-secondary" />
                                  )}
                                </div>
                                <p className="mt-0.5 line-clamp-2 text-xs text-stone-500">{notif.message}</p>
                                <div className="mt-1 flex items-center gap-1">
                                  <Clock size={10} className="text-stone-400" />
                                  <span className="text-[10px] text-stone-400">{timeAgo(notif.createdAt)}</span>
                                </div>
                              </div>
                            </Link>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {!!((session as unknown as Record<string, boolean>)?.loginAttempt) && (
            <div className="mx-4 mt-4 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50/80 px-4 py-3 sm:mx-6">
              <AlertCircle size={18} className="mt-0.5 flex-shrink-0 text-amber-700" />
              <div>
                <p className="text-sm font-semibold text-amber-900">Percobaan login dari perangkat lain</p>
                <p className="mt-0.5 text-xs text-amber-800">Seseorang mencoba masuk ke akun Anda dari perangkat lain. Jika bukan Anda, segera ubah password.</p>
              </div>
            </div>
          )}

          <div className="p-4 sm:p-6 lg:p-8">{children}</div>
        </main>
      </div>
    </div>
  );
}
