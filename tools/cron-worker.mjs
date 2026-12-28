/**
 * Kartawarta — Internal Cron Worker (PM2 process: kartawarta-cron-worker)
 * Automatically triggers internal cron endpoints (auto-article, sorotan, etc.)
 * every 60 seconds so the site generates auto-articles without requiring Linux crontab setup.
 */

import path from "node:path";

try {
  process.loadEnvFile(path.join(process.cwd(), ".env"));
} catch {
  /* rely on exported env */
}

const APP_URL = (process.env.APP_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const CRON_SECRET = process.env.CRON_SECRET || "";
const POLL_INTERVAL_MS = 60_000; // Ping every 1 minute (route handles its own interval throttling)

console.log(`[cron-worker] Starting Kartawarta Cron Worker for ${APP_URL}`);
if (!CRON_SECRET) {
  console.warn("[cron-worker] WARNING: CRON_SECRET is empty — cron endpoints will reject requests with 401.");
}

let isTickRunning = false;
let lastSeoSubmitAt = 0;
const SEO_SUBMIT_INTERVAL_MS = 12 * 60 * 60 * 1000; // Every 12 hours

async function pingCron(endpoint, timeoutMs = 55_000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${APP_URL}${endpoint}`;
    const headers = { "Content-Type": "application/json" };
    if (CRON_SECRET) {
      headers["Authorization"] = `Bearer ${CRON_SECRET}`;
    }
    const res = await fetch(url, {
      method: "POST",
      headers,
      signal: controller.signal,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error(`[cron-worker] ${endpoint} failed: HTTP ${res.status}`, json?.error || "");
      return;
    }
    if (json.created > 0 || json.published > 0 || json.articles?.processed > 0) {
      console.log(`[cron-worker] ${endpoint} processed:`, json.articles || json);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[cron-worker] ${endpoint} request error: ${msg}`);
  } finally {
    clearTimeout(timeout);
  }
}

async function tick() {
  if (isTickRunning) {
    console.warn("[cron-worker] Previous tick still running — skipping overlapping run.");
    return;
  }
  isTickRunning = true;
  try {
    await pingCron("/api/cron/publish");
    await pingCron("/api/cron/auto-article");
    await pingCron("/api/cron/sorotan");
    if (Date.now() - lastSeoSubmitAt >= SEO_SUBMIT_INTERVAL_MS) {
      lastSeoSubmitAt = Date.now();
      await pingCron("/api/cron/seo-submit", 120_000);
    }
  } finally {
    isTickRunning = false;
  }
}

// Run initial tick after 10s warmup, then every 60s
setTimeout(() => {
  tick();
  setInterval(tick, POLL_INTERVAL_MS);
}, 10_000);
