"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { Share2, Activity, Video } from "lucide-react";

const NAV_ITEMS = [
  {
    href: "/panel/social",
    label: "Sosial Media",
    icon: Share2,
    roles: ["SUPER_ADMIN"],
    match: (p: string) => p === "/panel/social",
  },
  {
    href: "/panel/sosial-status",
    label: "Status Sosmed",
    icon: Activity,
    roles: ["SUPER_ADMIN", "EDITOR", "JOURNALIST", "CONTRIBUTOR"],
    match: (p: string) => p.startsWith("/panel/sosial-status"),
  },
  {
    href: "/panel/tiktok",
    label: "Video TikTok & Reels",
    icon: Video,
    roles: ["SUPER_ADMIN", "EDITOR"],
    match: (p: string) => p.startsWith("/panel/tiktok"),
  },
];

export function SocialSubNav() {
  const pathname = usePathname() || "";
  const { data: session } = useSession();
  const role = session?.user?.role || "";

  const visible = NAV_ITEMS.filter((item) => !role || item.roles.includes(role));
  if (visible.length <= 1) return null;

  return (
    <div className="mb-5 inline-flex flex-wrap items-center gap-1 rounded-xl border border-stone-200/80 bg-[#f7f6f2] p-1">
      {visible.map((item) => {
        const Icon = item.icon;
        const active = item.match(pathname);
        return (
          <Link
            key={item.href}
            href={item.href}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              active
                ? "bg-white text-txt-primary shadow-sm ring-1 ring-stone-200/80"
                : "text-txt-secondary hover:text-txt-primary"
            }`}
          >
            <Icon size={13} className={active ? "text-primary" : "text-txt-muted"} />
            {item.label}
          </Link>
        );
      })}
    </div>
  );
}
