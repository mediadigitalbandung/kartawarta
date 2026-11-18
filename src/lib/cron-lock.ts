/**
 * Postgres advisory locks for cron idempotency.
 *
 * Uses a pinned Prisma interactive transaction (`pg_try_advisory_xact_lock`)
 * held open until `releaseAdvisoryLock()` is called (or via `withAdvisoryLock`).
 * Why transaction-scoped over a pinned connection: calling session-level
 * `pg_try_advisory_lock` and `pg_advisory_unlock` via separate `prisma.$queryRaw`
 * calls can hit DIFFERENT pooled connections, leaking locks or allowing re-entry.
 * With `prisma.$transaction` + `pg_try_advisory_xact_lock`, the lock is bound
 * to a single Postgres connection and automatically released on COMMIT/ROLLBACK
 * even if the process crashes.
 */

import { prisma } from "@/lib/prisma";

interface HeldLock {
  release: () => void;
  done: Promise<void>;
}

const heldLocks = new Map<string, HeldLock>();

/**
 * Hash a string key to a signed 63-bit integer suitable for
 * pg_try_advisory_xact_lock. Uses a simple polynomial rolling hash.
 * The sign bit is always 0 to stay safely in Postgres bigint range.
 */
function keyToInt(key: string): bigint {
  let hash = BigInt(0);
  const MOD = (BigInt(1) << BigInt(63)) - BigInt(1); // 2^63 - 1
  for (let i = 0; i < key.length; i++) {
    hash = (hash * BigInt(31) + BigInt(key.charCodeAt(i))) & MOD;
  }
  return hash;
}

/**
 * Attempt to acquire a Postgres advisory lock on a dedicated pinned transaction.
 *
 * @param key  Stable string identifier, e.g. "cron:auto-article".
 * @returns    true if lock was acquired; false if already held by another
 *             invocation (caller should return a 200 SKIP response).
 */
export async function tryAdvisoryLock(key: string): Promise<boolean> {
  if (heldLocks.has(key)) return false;

  const id = keyToInt(key);
  let settled = false;
  let resolveAcquired!: (ok: boolean) => void;
  let rejectAcquired!: (err: unknown) => void;
  const acquiredPromise = new Promise<boolean>((res, rej) => {
    resolveAcquired = (ok) => {
      if (!settled) {
        settled = true;
        res(ok);
      }
    };
    rejectAcquired = (err) => {
      if (!settled) {
        settled = true;
        rej(err);
      }
    };
  });

  let releaseFn!: () => void;
  const releasePromise = new Promise<void>((res) => {
    releaseFn = res;
  });

  const txDone = prisma
    .$transaction(
      async (tx) => {
        const result = await tx.$queryRaw<{ ok: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(${id}::bigint) AS ok
        `;
        const ok = result[0]?.ok === true;
        resolveAcquired(ok);
        if (!ok) return;
        await releasePromise;
      },
      { maxWait: 5_000, timeout: 600_000 },
    )
    .catch((err) => {
      if (!settled) {
        rejectAcquired(err);
      } else {
        console.warn(`[cron-lock] advisory lock tx ended with error for ${key}:`, err);
      }
    })
    .finally(() => {
      if (heldLocks.get(key)?.release === releaseFn) {
        heldLocks.delete(key);
      }
    });

  const acquired = await acquiredPromise;
  if (!acquired) {
    releaseFn();
    await txDone;
    return false;
  }

  heldLocks.set(key, { release: releaseFn, done: txDone });
  return true;
}

/**
 * Release a previously acquired advisory lock by completing its pinned transaction.
 */
export async function releaseAdvisoryLock(key: string): Promise<void> {
  const entry = heldLocks.get(key);
  if (!entry) return;
  heldLocks.delete(key);
  entry.release();
  await entry.done;
}

/**
 * Convenience helper that acquires the advisory lock, runs `fn`, and guarantees
 * release in `finally`.
 */
export async function withAdvisoryLock<T>(
  key: string,
  fn: () => Promise<T>,
): Promise<{ acquired: true; result: T } | { acquired: false }> {
  const ok = await tryAdvisoryLock(key);
  if (!ok) return { acquired: false };
  try {
    const result = await fn();
    return { acquired: true, result };
  } finally {
    await releaseAdvisoryLock(key);
  }
}
