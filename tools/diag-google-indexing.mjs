#!/usr/bin/env node
/**
 * Diagnose Google Indexing API: read service account from SystemSetting,
 * authorize, and submit one test URL. Prints whatever Google returns so we
 * know whether credentials, scope, ownership, or quota is the problem.
 */
import crypto from "node:crypto";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { google } from "googleapis";

try {
  process.loadEnvFile?.(path.join(process.cwd(), ".env"));
} catch {
  /* rely on exported env */
}

function decryptSecret(stored) {
  if (!stored || !stored.startsWith("v1:")) return stored;
  const rawKey = process.env.SETTINGS_ENCRYPTION_KEY;
  if (!rawKey) {
    throw new Error("Encrypted secret encountered (v1:) but SETTINGS_ENCRYPTION_KEY is not set");
  }
  const key = Buffer.from(rawKey, "base64");
  if (key.length !== 32) {
    throw new Error(`SETTINGS_ENCRYPTION_KEY must decode to 32 bytes (got ${key.length})`);
  }
  const parts = stored.split(":");
  if (parts.length !== 4) throw new Error("Malformed encrypted secret");
  const [, ivB64, ctB64, tagB64] = parts;
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"), {
    authTagLength: 16,
  });
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ctB64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

const prisma = new PrismaClient();
const cred = await prisma.systemSetting.findUnique({ where: { key: "google_credentials_json" } });
if (!cred?.value) {
  console.log("NO_CREDENTIALS in SystemSetting");
  process.exit(1);
}
const parsed = JSON.parse(decryptSecret(cred.value));
console.log("client_email :", parsed.client_email);
console.log("project_id   :", parsed.project_id);

try {
  const auth = new google.auth.JWT({
    email: parsed.client_email,
    key: parsed.private_key,
    scopes: ["https://www.googleapis.com/auth/indexing"],
  });
  const token = await auth.authorize();
  console.log("AUTH_OK token len:", token.access_token?.length);

  const indexing = google.indexing({ version: "v3", auth });
  const url = process.argv[2] || "https://kartawarta.com/";
  const resp = await indexing.urlNotifications.publish({
    requestBody: { url, type: "URL_UPDATED" },
  });
  console.log("SUBMIT_OK", resp.status, "for", url);
  console.log(JSON.stringify(resp.data, null, 2).slice(0, 600));
} catch (e) {
  console.log("ERROR:", e.message);
  if (e.response?.data) {
    console.log("DETAIL:", JSON.stringify(e.response.data, null, 2).slice(0, 800));
  }
}
await prisma.$disconnect();
