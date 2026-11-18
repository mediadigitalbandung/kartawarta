import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { z } from "zod";
import {
  successResponse,
  errorResponse,
  requireRole,
  logAudit,
  ApiError,
  safeImageUrlSchema,
} from "@/lib/api-utils";
import { listEmailRules, deleteEmailRule } from "@/lib/cloudflare-email";

const updateUserSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  email: z.string().email().transform((v) => v.toLowerCase().trim()).optional(),
  password: z.string().min(8).optional(),
  role: z.enum(["SUPER_ADMIN", "CHIEF_EDITOR", "EDITOR", "SENIOR_JOURNALIST", "JOURNALIST", "CONTRIBUTOR"]).optional(),
  specialization: z.string().max(100).optional(),
  avatar: safeImageUrlSchema.nullable().optional(),
  isActive: z.boolean().optional(),
});

// PUT /api/users/:id
export async function PUT(
  request: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> }
) {
  const params = await paramsPromise;
  try {
    // User management (esp. role/password/isActive) is SUPER_ADMIN-only —
    // matches canManageUsers, the POST creator, and the DELETE handler.
    // Previously CHIEF_EDITOR could PUT here and set role=SUPER_ADMIN or reset
    // an admin's password (+ null activeSessionId) → privilege escalation.
    const session = await requireRole(["SUPER_ADMIN"]);

    const user = await prisma.user.findUnique({
      where: { id: params.id },
    });

    if (!user) {
      throw new ApiError("Pengguna tidak ditemukan", 404);
    }

    const body = await request.json();
    const data = updateUserSchema.parse(body);

    const updateData: Record<string, unknown> = { ...data };

    // If email is being changed, normalize and check for duplicates, and reset verification.
    if (data.email) {
      const normalizedEmail = data.email.toLowerCase().trim();
      updateData.email = normalizedEmail;
      if (normalizedEmail !== user.email.toLowerCase()) {
        const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
        if (existing) {
          throw new ApiError("Email sudah digunakan oleh pengguna lain", 400);
        }
        updateData.emailVerified = null;
        updateData.emailVerifyToken = null;
        updateData.emailVerifyExpires = null;
      }
    }

    // Hash password if provided; also invalidate active sessions so the
    // target user is forced to re-authenticate with the new password.
    if (data.password) {
      updateData.password = await bcrypt.hash(data.password, 12);
      updateData.activeSessionId = null;
    }
    if (data.isActive === false) {
      updateData.activeSessionId = null;
    }

    const updated = await prisma.user.update({
      where: { id: params.id },
      data: updateData,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        specialization: true,
        isActive: true,
      },
    });

    await logAudit(
      session.user.id,
      "UPDATE",
      "user",
      params.id,
      `Mengupdate pengguna: ${user.name} (${user.email})`
    );

    return successResponse(updated);
  } catch (error) {
    return errorResponse(error);
  }
}

// DELETE /api/users/:id
export async function DELETE(
  request: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> }
) {
  const params = await paramsPromise;
  try {
    const session = await requireRole(["SUPER_ADMIN"]);

    const user = await prisma.user.findUnique({
      where: { id: params.id },
    });

    if (!user) {
      throw new ApiError("Pengguna tidak ditemukan", 404);
    }

    if (user.id === session.user.id) {
      throw new ApiError("Tidak dapat menghapus akun sendiri", 400);
    }

    await prisma.user.delete({ where: { id: params.id } });

    // Auto-delete associated email routing rules
    try {
      const rules = await listEmailRules();
      const userRules = rules.filter((r) => {
        const forwardTo = r.actions.find((a) => a.type === "forward")?.value?.[0];
        return forwardTo === user.email;
      });
      for (const rule of userRules) {
        await deleteEmailRule(rule.id);
      }
    } catch {
      // Non-critical
    }

    await logAudit(
      session.user.id,
      "DELETE",
      "user",
      params.id,
      `Menghapus pengguna: ${user.name} (${user.email})`
    );

    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
