/**
 * POST /api/cron/retention-purge
 *
 * Data minimization / retention enforcement cron.
 * Should be invoked weekly (every Sunday at 03:00) via:
 *   0 3 * * 0 curl -sS https://kartawarta.com/api/cron/retention-purge \
 *     -H "Authorization: Bearer ${CRON_SECRET}" >> /var/log/kartawarta-cron.log 2>&1
 *
 * Actions:
 *   1. AuditLog older than 12 months → delete
 *   2. PollVote IPs on inactive polls older than 30 days → anonymize (ip="", fingerprint=null)
 *   3. ContactMessage (read + older than 180 days) → delete
 *   4. Report (RESOLVED/DISMISSED + older than 90 days) → delete
 *
 * Auth: CRON_SECRET bearer token (verifyCronSecret).
 * Returns: { auditLogPurged, pollVoteAnonymized, contactPurged, reportPurged }
 */

import { NextRequest } from "next/server";
import { readdir, stat, unlink } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/prisma";
import { verifyCronSecret, successResponse, errorResponse, logAudit } from "@/lib/api-utils";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function subMonths(date: Date, months: number): Date {
  const d = new Date(date);
  d.setMonth(d.getMonth() - months);
  return d;
}

function subDays(date: Date, days: number): Date {
  return new Date(date.getTime() - days * 24 * 60 * 60 * 1000);
}

export async function POST(req: NextRequest) {
  try {
    verifyCronSecret(req);

    const now = new Date();

    // 1. Purge AuditLog rows older than 12 months
    const auditLogResult = await prisma.auditLog.deleteMany({
      where: { createdAt: { lt: subMonths(now, 12) } },
    });
    const auditLogPurged = auditLogResult.count;

    // 2. Anonymize PollVote IPs for closed polls older than 30 days
    // Find all option IDs belonging to inactive polls where votes are old enough.
    const inactiveOldOptions = await prisma.pollOption.findMany({
      where: {
        poll: { isActive: false },
      },
      select: { id: true },
    });
    const optionIds = inactiveOldOptions.map((o) => o.id);
    let pollVoteAnonymized = 0;
    if (optionIds.length > 0) {
      const pvResult = await prisma.pollVote.updateMany({
        where: {
          optionId: { in: optionIds },
          createdAt: { lt: subDays(now, 30) },
          ip: { not: "" },
        },
        data: { ip: "", fingerprint: null },
      });
      pollVoteAnonymized = pvResult.count;
    }

    // 3. Delete ContactMessage (read + older than 180 days)
    const contactResult = await prisma.contactMessage.deleteMany({
      where: {
        isRead: true,
        createdAt: { lt: subDays(now, 180) },
      },
    });
    const contactPurged = contactResult.count;

    // 4. Delete resolved/dismissed Reports older than 90 days
    const reportResult = await prisma.report.deleteMany({
      where: {
        status: { in: ["RESOLVED", "DISMISSED"] },
        createdAt: { lt: subDays(now, 90) },
      },
    });
    const reportPurged = reportResult.count;

    // 5. Anonymize NewsletterSubscriber.signupIp after 90 days for confirmed
    //    subscribers. IP is only needed for spam/fraud audit during sign-up;
    //    once confirmed, it no longer serves a retention purpose.
    const subscriberIpResult = await prisma.newsletterSubscriber.updateMany({
      where: {
        confirmedAt: { not: null },
        signupIp: { not: null },
        createdAt: { lt: subDays(now, 90) },
      },
      data: { signupIp: null },
    });
    const subscriberIpAnonymized = subscriberIpResult.count;

    // 6. YouTube clip jobs: purge finished rows older than 30 days.
    const clipJobResult = await prisma.youtubeClipJob.deleteMany({
      where: { status: { in: ["SUCCEEDED", "FAILED"] }, finishedAt: { lt: subDays(now, 30) } },
    });
    const clipJobsPurged = clipJobResult.count;

    // 7. Delete orphaned/abandoned TikTok source media files in tiktok-media
    //    older than 2 days (completed jobs already auto-delete immediately in
    //    youtube-clip-worker.mjs). Protects anything referenced by a slot or
    //    still attached to a QUEUED/RUNNING clip job.
    let orphanMediaDeleted = 0;
    try {
      const dir = path.join(process.cwd(), "public", "uploads", "tiktok-media");
      const files = await readdir(dir).catch(() => [] as string[]);
      if (files.length) {
        const [slots, activeJobs] = await Promise.all([
          prisma.tiktokMediaSlot.findMany({ select: { url: true } }),
          prisma.youtubeClipJob.findMany({
            where: { status: { in: ["QUEUED", "RUNNING"] } },
            select: { id: true, sourceUrl: true },
          }),
        ]);
        const referenced = new Set(slots.map((s) => s.url));
        for (const aj of activeJobs) {
          if (aj.sourceUrl) referenced.add(aj.sourceUrl);
        }
        if (activeJobs.length > 0) {
          const optRows = await prisma.systemSetting.findMany({
            where: { key: { in: activeJobs.map((aj) => `yt_clip_opts_${aj.id}`) } },
            select: { value: true },
          });
          for (const row of optRows) {
            try {
              const parsed =
                typeof row.value === "string"
                  ? JSON.parse(row.value)
                  : (row.value as Record<string, unknown>);
              if (typeof parsed?.localFilePath === "string") referenced.add(parsed.localFilePath);
              if (Array.isArray(parsed?.multiItems)) {
                for (const it of parsed.multiItems) {
                  if (it && typeof it.url === "string") referenced.add(it.url);
                }
              }
            } catch {
              // ignore malformed opt row
            }
          }
        }
        const cutoff = subDays(now, 2).getTime();
        for (const f of files) {
          if (referenced.has(`/uploads/tiktok-media/${f}`)) continue;
          const full = path.join(dir, f);
          const st = await stat(full).catch(() => null);
          if (st && st.isFile() && st.mtimeMs < cutoff) {
            await unlink(full).catch(() => {});
            orphanMediaDeleted++;
          }
        }
      }
    } catch {
      // best-effort — never fail the cron on filesystem cleanup
    }

    // 8. Delete Instagram Reel files (mp4 + cover) in
    //    public/uploads/social-reels that are either unreferenced (>7d old) or
    //    only attached to finished/rejected/deleted SocialPosts older than 30d.
    //    Always keeps files referenced by DRAFT/PENDING/recent posts.
    let reelFilesDeleted = 0;
    try {
      const dir = path.join(process.cwd(), "public", "uploads", "social-reels");
      const files = await readdir(dir).catch(() => [] as string[]);
      if (files.length) {
        const cutoff30 = subDays(now, 30);
        const rows = await prisma.socialPost.findMany({
          where: { OR: [{ videoUrl: { not: null } }, { thumbnailUrl: { not: null } }] },
          select: { videoUrl: true, thumbnailUrl: true, status: true, updatedAt: true },
        });
        const keepFiles = new Set<string>();
        const referencedAny = new Set<string>();
        for (const r of rows) {
          const isOldDone =
            (r.status === "PUBLISHED" || r.status === "REJECTED" || r.status === "DELETED") &&
            r.updatedAt < cutoff30;
          for (const u of [r.videoUrl, r.thumbnailUrl]) {
            if (!u) continue;
            const name = u.split("/").pop() as string;
            referencedAny.add(name);
            if (!isOldDone) keepFiles.add(name);
          }
        }
        const orphanCutoff = subDays(now, 7).getTime();
        const doneCutoff = cutoff30.getTime();
        for (const f of files) {
          if (keepFiles.has(f)) continue;
          const full = path.join(dir, f);
          const st = await stat(full).catch(() => null);
          if (!st || !st.isFile()) continue;
          const threshold = referencedAny.has(f) ? doneCutoff : orphanCutoff;
          if (st.mtimeMs < threshold) {
            await unlink(full).catch(() => {});
            reelFilesDeleted++;
          }
        }
      }
    } catch {
      // best-effort — never fail the cron on filesystem cleanup
    }

    // 9. Delete orphaned Perplexity-downloaded images (public/uploads/perplexity)
    //    older than 7 days that no article references in content/featuredImage.
    //    Short window: these are downloaded at research time but only "kept" once
    //    the draft (which embeds them) is saved — unsaved research leaks files.
    let perplexityImagesDeleted = 0;
    try {
      const dir = path.join(process.cwd(), "public", "uploads", "perplexity");
      const files = await readdir(dir).catch(() => [] as string[]);
      if (files.length) {
        const cutoff = subDays(now, 7).getTime();
        const aged: string[] = [];
        for (const f of files) {
          const st = await stat(path.join(dir, f)).catch(() => null);
          if (st && st.isFile() && st.mtimeMs < cutoff) aged.push(f);
        }
        if (aged.length) {
          // A file is "referenced" if its /uploads/perplexity/<name> path appears
          // in any article's content or featuredImage.
          const arts = await prisma.article.findMany({
            where: { content: { contains: "/uploads/perplexity/" } },
            select: { content: true },
          });
          const featured = await prisma.article.findMany({
            where: { featuredImage: { contains: "/uploads/perplexity/" } },
            select: { featuredImage: true },
          });
          const haystack = arts.map((a) => a.content).join("\n") + "\n" + featured.map((a) => a.featuredImage).join("\n");
          for (const f of aged) {
            if (haystack.includes(`/uploads/perplexity/${f}`)) continue;
            await unlink(path.join(dir, f)).catch(() => {});
            perplexityImagesDeleted++;
          }
        }
      }
    } catch {
      // best-effort — never fail the cron on filesystem cleanup
    }

    // 10. Delete orphaned rendered TikTok videos (public/uploads/tiktok-videos)
    //     older than 30 days no longer referenced by any TiktokContent row.
    let tiktokVideosDeleted = 0;
    try {
      const dir = path.join(process.cwd(), "public", "uploads", "tiktok-videos");
      const files = await readdir(dir).catch(() => [] as string[]);
      if (files.length) {
        const rows = await prisma.tiktokContent.findMany({
          where: { OR: [{ outputUrl: { not: null } }, { thumbnailUrl: { not: null } }] },
          select: { outputUrl: true, thumbnailUrl: true },
        });
        const referenced = new Set<string>();
        for (const r of rows) {
          for (const u of [r.outputUrl, r.thumbnailUrl]) {
            if (u) referenced.add(u.split("/").pop() as string);
          }
        }
        const cutoff = subDays(now, 30).getTime();
        for (const f of files) {
          if (referenced.has(f)) continue;
          const full = path.join(dir, f);
          const st = await stat(full).catch(() => null);
          if (st && st.isFile() && st.mtimeMs < cutoff) {
            await unlink(full).catch(() => {});
            tiktokVideosDeleted++;
          }
        }
      }
    } catch {
      // best-effort — never fail the cron on filesystem cleanup
    }

    // 11. Delete orphaned framed product hero images (public/uploads/product-heroes)
    //     older than 30 days no longer referenced by any Article.featuredImage.
    let productHeroesDeleted = 0;
    try {
      const dir = path.join(process.cwd(), "public", "uploads", "product-heroes");
      const files = await readdir(dir).catch(() => [] as string[]);
      if (files.length) {
        const rows = await prisma.article.findMany({
          where: { featuredImage: { contains: "/uploads/product-heroes/" } },
          select: { featuredImage: true },
        });
        const referenced = new Set(
          rows
            .map((r) => r.featuredImage?.split("/").pop())
            .filter((v): v is string => Boolean(v)),
        );
        const cutoff = subDays(now, 30).getTime();
        for (const f of files) {
          if (referenced.has(f)) continue;
          const full = path.join(dir, f);
          const st = await stat(full).catch(() => null);
          if (st && st.isFile() && st.mtimeMs < cutoff) {
            await unlink(full).catch(() => {});
            productHeroesDeleted++;
          }
        }
      }
    } catch {
      // best-effort — never fail the cron on filesystem cleanup
    }

    // 12. Delete aged social card images in public/uploads/social/ that are
    //     either unreferenced (>7d old) or only attached to finished/rejected/
    //     deleted SocialPosts older than 30d (protects DRAFT/PENDING/recent).
    let socialImagesDeleted = 0;
    try {
      const dir = path.join(process.cwd(), "public", "uploads", "social");
      const files = await readdir(dir).catch(() => [] as string[]);
      if (files.length) {
        const cutoff30 = subDays(now, 30);
        const rows = await prisma.socialPost.findMany({
          where: { imageUrl: { not: null } },
          select: { imageUrl: true, status: true, updatedAt: true },
        });
        const keepFiles = new Set<string>();
        const referencedAny = new Set<string>();
        for (const r of rows) {
          if (!r.imageUrl) continue;
          const name = r.imageUrl.split("/").pop() as string;
          referencedAny.add(name);
          const isOldDone =
            (r.status === "PUBLISHED" || r.status === "REJECTED" || r.status === "DELETED") &&
            r.updatedAt < cutoff30;
          if (!isOldDone) keepFiles.add(name);
        }
        const orphanCutoff = subDays(now, 7).getTime();
        const doneCutoff = cutoff30.getTime();
        for (const f of files) {
          if (keepFiles.has(f)) continue;
          const full = path.join(dir, f);
          const st = await stat(full).catch(() => null);
          if (!st || !st.isFile()) continue;
          const threshold = referencedAny.has(f) ? doneCutoff : orphanCutoff;
          if (st.mtimeMs < threshold) {
            await unlink(full).catch(() => {});
            socialImagesDeleted++;
          }
        }
      }
    } catch {
      // best-effort — never fail the cron on filesystem cleanup
    }

    const summary = { auditLogPurged, pollVoteAnonymized, contactPurged, reportPurged, subscriberIpAnonymized, clipJobsPurged, orphanMediaDeleted, reelFilesDeleted, socialImagesDeleted, perplexityImagesDeleted, tiktokVideosDeleted, productHeroesDeleted };

    // Audit the purge itself using a system sentinel. The logAudit helper requires
    // a valid userId FK — find the first SUPER_ADMIN to attach it to. If none
    // exists (impossible in normal ops) we skip the audit log silently.
    try {
      const admin = await prisma.user.findFirst({
        where: { role: "SUPER_ADMIN" },
        select: { id: true },
        orderBy: { createdAt: "asc" },
      });
      if (admin) {
        await logAudit(
          admin.id,
          "RETENTION_PURGE",
          "system",
          "cron",
          JSON.stringify(summary),
        );
      }
    } catch {
      // best-effort — don't fail the cron if audit itself errors
    }

    return successResponse(summary);
  } catch (error) {
    return errorResponse(error);
  }
}
