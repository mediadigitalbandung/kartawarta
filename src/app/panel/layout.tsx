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
  ChevronLeft,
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
} from "lucide-react";
import { cn } from "@/lib/utils";
import { roleLabelsMap, EDITOR_ROLES } from "@/lib/roles";

interface MenuItem {
  name: string;
  href: string;
  icon: React.ElementType;
  adminOnly?: boolean; // SUPER_ADMIN only
  managementOnly?: boolean; // SUPER_ADMIN | CHIEF_EDITOR
  editorOnly?: boolean; // SUPER_ADMIN | CHIEF_EDITOR | EDITOR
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
      { name: "Analytics", href: "/panel/analytics", icon: BarChart3, managementOnly: true },
      { name: "Statistik", href: "/panel/statistik", icon: TrendingUp },
      { name: "SEO", href: "/panel/seo", icon: Search, managementOnly: true },
      { name: "Laporan", href: "/panel/laporan", icon: Flag, editorOnly: true },
      { name: "Aktivitas", href: "/panel/aktivitas", icon: History, adminOnly: true },
    ],
  },
  {
    label: "Sistem & Akun",
    items: [
      { name: "Redaksi", href: "/panel/redaksi", icon: Users, managementOnly: true },
      { name: "Pengguna", href: "/panel/pengguna", icon: Users, adminOnly: true },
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
  default: { icon: Bell, bg: "bg-surface-container", color: "text-txt-muted" },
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
  const CurrentIcon = currentNav?.icon ?? LayoutDashboard;
  const currentTitle = currentNav?.name ?? "Panel Redaksi";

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
      // Silently fail — notifications are non-critical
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
      <div className="flex min-h-[60vh] items-center justify-center bg-surface">
        <div className="h-7 w-7 animate-spin rounded-none border-2 border-primary border-t-transparent" />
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
      {/* Brand header */}
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-white/10 px-4">
        <Link href="/panel/dashboard" className="min-w-0 leading-none">
          <span className="block font-serif text-lg font-bold tracking-tight text-white">
            Kartawarta
          </span>
          <span className="mt-0.5 block text-[9px] font-bold uppercase tracking-[0.18em] text-white/45">
            Newsroom CMS
          </span>
        </Link>
        <button
          onClick={() => setSidebarOpen(false)}
          className="rounded-none border border-white/15 p-1.5 text-white/60 hover:text-white lg:hidden"
          aria-label="Tutup sidebar"
        >
          <X size={16} />
        </button>
      </div>

      {/* Quick menu search */}
      <div className="shrink-0 border-b border-white/10 px-3 py-2.5">
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-white/40" aria-hidden />
          <input
            type="text"
            value={menuQuery}
            onChange={(e) => setMenuQuery(e.target.value)}
            placeholder="Cari menu..."
            aria-label="Cari menu CMS"
            className="w-full rounded-none border border-white/15 bg-white/5 py-1.5 pl-8 pr-7 text-[12px] text-white placeholder:text-white/35 focus:border-secondary focus:bg-white/10 focus:outline-none"
          />
          {menuQuery && (
            <button
              type="button"
              onClick={() => setMenuQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-white/45 hover:text-white"
              aria-label="Hapus pencarian menu"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Grouped navigation */}
      <nav className="flex-1 overflow-y-auto overscroll-contain px-2.5 py-3 space-y-4">
        {filteredGroups.length === 0 ? (
          <p className="px-3 py-4 text-center text-[11px] text-white/40">
            Menu tidak ditemukan
          </p>
        ) : (
          filteredGroups.map((group) => (
            <div key={group.label}>
              <p className="px-2.5 pb-1.5 text-[9px] font-bold uppercase tracking-[0.16em] text-white/40">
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
                        "flex items-center gap-2.5 rounded-none px-2.5 py-2 text-[13px] font-medium transition-colors border-l-2",
                        isActive
                          ? "border-l-secondary bg-white/10 text-white font-semibold"
                          : "border-l-transparent text-white/60 hover:bg-white/5 hover:text-white/95"
                      )}
                    >
                      <Icon size={15} className={isActive ? "text-secondary" : "text-white/45"} />
                      <span className="truncate">{item.name}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
          ))
        )}

        <div className="border-t border-white/10 pt-3">
          <a
            href="/"
            className="flex items-center gap-2 rounded-none px-2.5 py-2 text-[12px] font-medium text-white/50 hover:bg-white/5 hover:text-white transition-colors"
          >
            <ChevronLeft size={14} />
            Kembali ke Situs
          </a>
        </div>
      </nav>

      {/* User footer */}
      <div className="shrink-0 border-t border-white/10 bg-black/20 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        <Link
          href="/panel/profil"
          onClick={() => setSidebarOpen(false)}
          className="group flex items-center gap-2.5 rounded-none px-1.5 py-1.5 transition-colors hover:bg-white/5"
          aria-label="Buka profil saya"
        >
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-none bg-secondary font-serif text-sm font-bold text-white">
            {session.user.name?.charAt(0)?.toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12px] font-semibold text-white/90">
              {session.user.name}
            </p>
            <p className="truncate text-[10px] uppercase tracking-[0.06em] text-white/45">
              {roleLabelsMap[session.user.role] || session.user.role.replace(/_/g, " ")}
            </p>
          </div>
          <ChevronRight size={14} className="text-white/30 group-hover:text-white/75" />
        </Link>
        <button
          onClick={async () => {
            try {
              await fetch("/api/auth/logout", { method: "POST" });
            } catch {
              /* ignore logout endpoint failure */
            } finally {
              await signOut({ callbackUrl: "/login" });
            }
          }}
          className="mt-1.5 flex w-full items-center gap-2 rounded-none px-1.5 py-1.5 text-[12px] text-white/50 transition-colors hover:bg-white/5 hover:text-red-300"
          aria-label="Keluar"
        >
          <LogOut size={14} />
          Keluar
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-surface">
      <div className="flex">
        {/* Mobile sidebar overlay */}
        {sidebarOpen && (
          <div
            className="fixed inset-0 z-40 bg-black/60 lg:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-label="Tutup menu"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setSidebarOpen(false); }}
          />
        )}

        {/* Sidebar */}
        <aside
          id="panel-sidebar"
          role="navigation"
          aria-label="Navigasi panel"
          className={cn(
            "fixed left-0 top-0 z-50 h-[100dvh] w-60 bg-primary text-white transition-transform duration-200 overflow-hidden border-r border-primary-dark",
            "lg:translate-x-0 lg:z-40",
            sidebarOpen ? "translate-x-0" : "-translate-x-full"
          )}
        >
          {sidebarContent}
        </aside>

        {/* Main content */}
        <main className="flex-1 lg:ml-60 min-w-0">
          {/* Top bar — crisp editorial paper header */}
          <div className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-border-strong bg-surface-container-lowest px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <button
                onClick={() => setSidebarOpen(true)}
                className="rounded-none border border-border p-2 text-on-surface hover:bg-surface-container-low lg:hidden"
                aria-label="Buka menu navigasi panel"
                aria-expanded={sidebarOpen}
                aria-controls="panel-sidebar"
              >
                <Menu size={20} />
              </button>
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-none bg-primary text-white">
                <CurrentIcon size={16} />
              </div>
              <div className="min-w-0 leading-tight">
                <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-secondary">
                  {currentGroup?.label || "Panel Redaksi"}
                </div>
                <div className="truncate font-serif text-base font-bold text-on-surface">
                  {currentTitle}
                </div>
              </div>
            </div>

            {/* Right side */}
            <div className="flex items-center gap-1.5 sm:gap-2">
              <a
                href="/"
                target="_blank"
                rel="noopener noreferrer"
                className="hidden items-center gap-1.5 rounded-none border border-border px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.06em] text-on-surface transition-colors hover:border-primary hover:text-primary sm:inline-flex"
                title="Lihat situs publik"
              >
                <Globe size={13} />
                Lihat Situs
              </a>

              {/* Notification bell */}
              <div className="relative" ref={notifRef}>
                <button
                  onClick={() => setNotifOpen(!notifOpen)}
                  className="relative rounded-none border border-transparent p-2 text-txt-secondary hover:border-border hover:bg-surface-container-low hover:text-on-surface transition-colors"
                  aria-label="Notifikasi"
                >
                  <Bell size={18} />
                  {unreadCount > 0 && (
                    <span className="absolute right-0.5 top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-none bg-secondary px-1 text-[9px] font-bold text-white">
                      {unreadCount > 99 ? "99+" : unreadCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute right-0 top-full mt-1.5 w-80 overflow-hidden rounded-none border border-border-strong bg-white shadow-card-hover">
                    <div className="border-b border-border px-4 py-3 flex items-center justify-between">
                      <h3 className="text-xs font-bold uppercase tracking-[0.1em] text-on-surface">Notifikasi</h3>
                      {unreadCount > 0 && (
                        <button
                          onClick={markAllRead}
                          className="text-[11px] font-semibold text-primary hover:text-secondary transition-colors"
                        >
                          Tandai dibaca
                        </button>
                      )}
                    </div>

                    {notifications.length === 0 ? (
                      <div className="px-4 py-8 text-center">
                        <Bell size={28} className="mx-auto text-border-strong mb-2" />
                        <p className="text-xs text-txt-muted">Tidak ada notifikasi baru</p>
                      </div>
                    ) : (
                      <div className="max-h-80 overflow-y-auto divide-y divide-border">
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
                                "flex items-start gap-3 px-4 py-3 hover:bg-surface-container-low transition-colors",
                                !notif.isRead && "bg-primary-light/30"
                              )}
                            >
                              <div className={cn("flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-none", config.bg)}>
                                <Icon size={15} className={config.color} />
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2">
                                  <p className="text-xs font-semibold text-on-surface truncate">{notif.title}</p>
                                  {!notif.isRead && (
                                    <span className="h-1.5 w-1.5 bg-secondary flex-shrink-0" />
                                  )}
                                </div>
                                <p className="text-xs text-txt-secondary mt-0.5 line-clamp-2">{notif.message}</p>
                                <div className="flex items-center gap-1 mt-1">
                                  <Clock size={10} className="text-txt-muted" />
                                  <span className="text-[10px] text-txt-muted">{timeAgo(notif.createdAt)}</span>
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

              {/* User chip */}
              <Link
                href="/panel/profil"
                className="flex items-center gap-2 rounded-none border border-transparent p-1 transition-colors hover:border-border hover:bg-surface-container-low sm:pr-2.5"
                title="Profil saya"
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-none bg-secondary font-serif text-xs font-bold text-white">
                  {(session.user.name || "?").charAt(0).toUpperCase()}
                </span>
                <span className="hidden max-w-[140px] text-left leading-tight sm:block">
                  <span className="block truncate text-xs font-semibold text-on-surface">
                    {session.user.name}
                  </span>
                  <span className="block truncate text-[10px] uppercase tracking-[0.06em] text-txt-muted">
                    {roleLabelsMap[session.user.role] || session.user.role.replace(/_/g, " ")}
                  </span>
                </span>
              </Link>
            </div>
          </div>

          {!!((session as unknown as Record<string, boolean>)?.loginAttempt) && (
            <div className="mx-4 mt-4 sm:mx-6 rounded-none border-l-4 border-amber-500 border-y border-r border-amber-200 bg-amber-50 px-4 py-3 flex items-start gap-3">
              <AlertCircle size={18} className="text-amber-700 mt-0.5 flex-shrink-0" />
              <div>
                <p className="text-sm font-semibold text-amber-900">Percobaan login dari perangkat lain</p>
                <p className="text-xs text-amber-800 mt-0.5">Seseorang mencoba masuk ke akun Anda dari perangkat lain. Jika bukan Anda, segera ubah password.</p>
              </div>
            </div>
          )}

          <div className="p-4 sm:p-6">{children}</div>
        </main>
      </div>
    </div>
  );
}
