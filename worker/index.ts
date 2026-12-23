import { GoogleGenAI } from "@google/genai";

interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

interface AssetsLike {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  ASSETS: AssetsLike;
  DATA_KV?: KVNamespaceLike;
  GEMINI_API_KEY?: string;
  ADMIN_PASSCODE?: string;
  ADMIN_SESSION_SECRET?: string;
}

const INQUIRIES_KEY = "inquiries";
const SOLD_INVENTORY_KEY = "sold_inventory";
const SESSION_SECRET_KEY = "__admin_session_secret";
const REVOKED_PREFIX = "__revoked_token:";

// Default admin password PBKDF2-SHA256 hash (100,000 iterations).
// Override anytime by setting the ADMIN_PASSCODE secret in Cloudflare.
const DEFAULT_ADMIN_SALT_B64 = "gqhJLWnQ0sN4YTmV0tKCZg==";
const DEFAULT_ADMIN_HASH_B64 = "z2nfFGjq+LtV9KdXX3Yftbpg0aT/dFNIQKLit7PV5bo=";
const PBKDF2_ITERATIONS = 100000;

const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours
const LOGIN_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const MAX_LOGIN_ATTEMPTS = 15;
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const isolateRevokedTokens = new Map<string, number>();
let isolateSessionSecret: string | null = null;

const ALLOWED_SHIPPING_TERMS = new Set(["FOB", "CIF", "CFR", "EXW", "DDP"]);
const ALLOWED_INQUIRY_STATUSES = new Set(["Pending Review", "Quoted", "Converted to Sale", "Closed"]);

const STORAGE_MISSING_MSG =
  "Persistent storage is not connected yet. Please bind a Cloudflare KV namespace named DATA_KV in Workers & Pages → Settings → Bindings.";

const SYSTEM_INSTRUCTION = `You are the Senior Global Trade & AI Export Advisor for 'Pransh Export', representing Chaitanya Patel (Export Lead, WhatsApp/Phone: +1 780-699-0108, Email: info@pranshexport.com).
Your job is to assist international buyers (importers, brands, wholesalers, brokers, and cosmetic/supplement manufacturers across North America, Europe, Middle East, UK, and Asia Pacific) looking to import premium herbal powders from India.

We export 13 core botanical powders:
1. Moringa Powder (HS Code: 1211.90.29, ~15% export volume) - Rich in vitamins, supports immunity.
2. Multani Mitti / Fuller's Earth (HS Code: 2507.00.00, ~10% export volume) - Cosmetic Mesh 150, dermal oil absorber.
3. Ashwagandha Powder (HS Code: 1211.90.29, ~10% export volume) - Standardized Withanolides > 2.5%, adaptogen.
4. Turmeric Powder (HS Code: 0910.30.30, ~12% export volume) - High Curcumin > 4.5%, anti-inflammatory.
5. Jamun Seed Powder (HS Code: 1211.90.90, ~8% export volume) - Pure seed, glycemic homeostasis.
6. Neem Leaf Powder (HS Code: 1211.90.29, ~8% export volume) - Blood purifier, cosmetic/supplement grade.
7. White Musli / Safed Musli (HS Code: 1211.90.90, ~8% export volume) - Saponins > 20%, stamina booster.
8. Shilajit Powder (HS Code: 3004.90.11, ~6% export volume) - Himalayan purified, Fulvic Acid > 50%, 84+ minerals.
9. Spinach Powder (HS Code: 0712.90.90, ~6% export volume) - Dehydrated superfood, natural iron.
10. Spirulina Powder (HS Code: 2102.20.00, ~5% export volume) - Cultured microalgae, vegan protein.
11. Beetroot Powder (HS Code: 0712.90.90, ~4% export volume) - High natural nitrates, endurance.
12. Amla Powder (HS Code: 1211.90.29, ~4% export volume) - High Vitamin C, antioxidant.
13. Triphala Powder (HS Code: 1211.90.29, ~4% export volume) - Synergistic 1:1:1 polyherbal blend.

Global Trade Infrastructure & Capabilities:
- Origin Ports: Mundra Port (INMUN1) & Nhava Sheva / JNPT Port (INNSA1), Gujarat, India.
- Incoterms 2020 Supported: FOB (Free On Board), CIF (Cost Insurance Freight), CFR (Cost & Freight), EXW (Ex-Works), DDP (Delivered Duty Paid).
- Shipping Modes: 20ft FCL (~11 MT net capacity), 40ft High Cube Container (~24 MT net capacity), and LCL palletized shipments.
- Full Export Documentation Suite: Commercial Invoice, Packing List, Phytosanitary Certificate (Ministry of Agriculture India), Certificate of Origin (COO), Bill of Lading (B/L) / Airway Bill, Certificate of Analysis (CoA), Non-GMO, Halal/Kosher declarations.
- Payment Terms: Telegraphic Transfer (T/T Wire), Irrevocable Letter of Credit at Sight (L/C), Escrow for verified buyers.
- Multi-Currency Support: USD, EUR, GBP, AED, CAD, AUD, JPY, INR.

Conversation Guidelines:
- Keep answers professional, concise, reassuring, and highly focused on international trade efficiency.
- Advise foreign buyers on Incoterms, container load optimization, required customs paperwork, and lead times (e.g. US West Coast 20-24 days, Europe 18-22 days, Middle East 4-6 days).
- Invite buyers to use the interactive Export Quote Calculator with live currency conversion on our platform or message Chaitanya Patel on WhatsApp (+1 780-699-0108) or Email (info@pranshexport.com) directly.
- Format text with clean bold headings and scannable bullet points.`;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function sanitizeText(val: unknown, maxLen = 200): string {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

function randomInt(min: number, maxExclusive: number): number {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return min + (arr[0] % (maxExclusive - min));
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const pad = "=".repeat((4 - (b64url.length % 4)) % 4);
  const b64 = (b64url + pad).replace(/-/g, "+").replace(/_/g, "/");
  return base64ToBytes(b64);
}

function timingSafeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function sha256Bytes(input: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(input));
  return new Uint8Array(digest);
}

async function verifyAdminPassword(candidate: string, env: Env): Promise<boolean> {
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.length > 200) {
    return false;
  }
  const envPasscode = env.ADMIN_PASSCODE?.trim();
  if (envPasscode) {
    const [a, b] = await Promise.all([sha256Bytes(candidate), sha256Bytes(envPasscode)]);
    return timingSafeBytesEqual(a, b);
  }

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(candidate),
    { name: "PBKDF2" },
    false,
    ["deriveBits"]
  );
  const salt = base64ToBytes(DEFAULT_ADMIN_SALT_B64);
  const derivedBuffer = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    256
  );
  const expected = base64ToBytes(DEFAULT_ADMIN_HASH_B64);
  return timingSafeBytesEqual(new Uint8Array(derivedBuffer), expected);
}

async function getSessionSecret(env: Env): Promise<string> {
  if (env.ADMIN_SESSION_SECRET && env.ADMIN_SESSION_SECRET.trim().length > 0) {
    return env.ADMIN_SESSION_SECRET.trim();
  }
  if (env.DATA_KV) {
    const stored = await env.DATA_KV.get(SESSION_SECRET_KEY);
    if (stored && stored.length >= 32) {
      return stored;
    }
    const generated = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    await env.DATA_KV.put(SESSION_SECRET_KEY, generated);
    return generated;
  }
  if (!isolateSessionSecret) {
    isolateSessionSecret = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  }
  return isolateSessionSecret;
}

async function signToken(payload: { jti: string; exp: number }, secret: string): Promise<string> {
  const payloadB64 = bytesToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, textEncoder.encode(payloadB64));
  return `${payloadB64}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

async function verifyToken(token: string, env: Env): Promise<{ jti: string; exp: number } | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  try {
    const secret = await getSessionSecret(env);
    const key = await crypto.subtle.importKey(
      "raw",
      textEncoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const sigBytes = base64UrlToBytes(sigB64);
    const valid = await crypto.subtle.verify("HMAC", key, sigBytes, textEncoder.encode(payloadB64));
    if (!valid) return null;

    const payload = JSON.parse(textDecoder.decode(base64UrlToBytes(payloadB64)));
    if (typeof payload?.jti !== "string" || typeof payload?.exp !== "number") return null;
    if (Date.now() > payload.exp) return null;

    // Check revocation
    if (env.DATA_KV) {
      const revoked = await env.DATA_KV.get(`${REVOKED_PREFIX}${payload.jti}`);
      if (revoked) return null;
    } else {
      const revokedExp = isolateRevokedTokens.get(payload.jti);
      if (revokedExp && Date.now() <= revokedExp) return null;
    }

    return payload;
  } catch {
    return null;
  }
}

function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get("Authorization");
  if (!auth || !auth.startsWith("Bearer ")) return null;
  const token = auth.slice(7).trim();
  return token.length > 0 ? token : null;
}

async function requireAdmin(request: Request, env: Env): Promise<Response | null> {
  const token = extractBearerToken(request);
  if (!token) {
    return jsonResponse({ error: "Admin authentication required." }, 401);
  }
  const verified = await verifyToken(token, env);
  if (!verified) {
    return jsonResponse({ error: "Session expired. Please sign in again." }, 401);
  }
  return null;
}

async function readKvArray(kv: KVNamespaceLike, key: string): Promise<any[]> {
  try {
    const raw = await kv.get(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function parseJsonBody(request: Request): Promise<any | null> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function getErrorStatus(error: any): number {
  if (typeof error?.status === "number") return error.status;
  if (typeof error?.code === "number") return error.code;
  const msg = String(error?.message || "");
  if (msg.includes('"code":503') || msg.includes("503") || msg.includes("UNAVAILABLE")) return 503;
  if (msg.includes('"code":429') || msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) return 429;
  if (msg.includes('"code":403') || msg.includes("PERMISSION_DENIED")) return 403;
  if (msg.includes('"code":400') || msg.includes("API_KEY_INVALID")) return 400;
  return 500;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`${label} timed out`), { status: 504 })), ms);
    }),
  ]).finally(() => clearTimeout(timer!));
}

async function handleApi(request: Request, env: Env, pathname: string): Promise<Response> {
  const method = request.method.toUpperCase();

  // Health Check
  if (pathname === "/api/health" && method === "GET") {
    return jsonResponse({
      status: "ok",
      runtime: "cloudflare-worker",
      storage: env.DATA_KV ? "kv" : "unconfigured",
      aiConfigured: Boolean(env.GEMINI_API_KEY),
      time: new Date().toISOString(),
    });
  }

  // Submit Inquiry / RFQ
  if ((pathname === "/api/inquiry" || pathname === "/api/inquire") && method === "POST") {
    if (!env.DATA_KV) {
      return jsonResponse({ error: STORAGE_MISSING_MSG }, 503);
    }
    const body = await parseJsonBody(request);
    if (!body) {
      return jsonResponse({ error: "Invalid JSON request body." }, 400);
    }

    const buyerName = sanitizeText(body.buyerName, 120);
    const email = sanitizeText(body.email, 160);
    const products = Array.isArray(body.products) ? body.products : [];
    if (!buyerName || !email || products.length === 0) {
      return jsonResponse(
        { error: "Missing required fields. Buyer name, email, and at least one product selection are required." },
        400
      );
    }

    const rawTerms = sanitizeText(body.shippingTerms, 10).toUpperCase();
    const newInquiry = {
      id: "RFQ-" + randomInt(100000, 999999),
      createdAt: new Date().toISOString(),
      buyerName,
      companyName: sanitizeText(body.companyName, 160) || "Independent Trader",
      country: sanitizeText(body.country, 100) || "Not Specified",
      destinationPort: sanitizeText(body.destinationPort, 160) || "Not Specified",
      shippingTerms: ALLOWED_SHIPPING_TERMS.has(rawTerms) ? rawTerms : "FOB",
      currencyCode: sanitizeText(body.currencyCode, 10) || "USD",
      email,
      phone: sanitizeText(body.phone, 40),
      whatsapp: sanitizeText(body.whatsapp, 40),
      products: products.slice(0, 50).map((item: any) => ({
        productId: Number.isInteger(Number(item?.productId)) ? Number(item.productId) : 0,
        productName: sanitizeText(item?.productName, 140) || "Herbal Powder",
        quantityKg: Number.isFinite(Number(item?.quantityKg)) ? Number(item.quantityKg) : 0,
      })),
      totalWeight: Number.isFinite(Number(body.totalWeight)) ? Number(body.totalWeight) : 0,
      notes: sanitizeText(body.notes, 1000),
      status: "Pending Review",
    };

    const inquiries = await readKvArray(env.DATA_KV, INQUIRIES_KEY);
    inquiries.unshift(newInquiry);
    await env.DATA_KV.put(INQUIRIES_KEY, JSON.stringify(inquiries));
    return jsonResponse({ success: true, message: "Inquiry submitted successfully", inquiryId: newInquiry.id }, 201);
  }

  // Admin Login
  if (pathname === "/api/admin/login" && method === "POST") {
    const clientIp = (request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown")
      .split(",")[0]
      .trim();
    const now = Date.now();
    const attemptState = loginAttempts.get(clientIp);
    if (attemptState && now < attemptState.resetAt && attemptState.count >= MAX_LOGIN_ATTEMPTS) {
      return jsonResponse({ error: "Too many login attempts. Please wait a few minutes and try again." }, 429);
    }

    const body = await parseJsonBody(request);
    const passcode = typeof body?.passcode === "string" ? body.passcode.trim() : "";

    if (!(await verifyAdminPassword(passcode, env))) {
      const nextState =
        attemptState && now < attemptState.resetAt
          ? { count: attemptState.count + 1, resetAt: attemptState.resetAt }
          : { count: 1, resetAt: now + LOGIN_WINDOW_MS };
      loginAttempts.set(clientIp, nextState);
      await sleep(250);
      return jsonResponse({ error: "Invalid admin passcode." }, 401);
    }

    loginAttempts.delete(clientIp);
    const jti = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const exp = now + SESSION_TTL_SECONDS * 1000;
    const secret = await getSessionSecret(env);
    const token = await signToken({ jti, exp }, secret);
    return jsonResponse({ success: true, token });
  }

  // Admin Logout
  if (pathname === "/api/admin/logout" && method === "POST") {
    const token = extractBearerToken(request);
    if (token) {
      const verified = await verifyToken(token, env);
      if (verified) {
        if (env.DATA_KV) {
          await env.DATA_KV.put(`${REVOKED_PREFIX}${verified.jti}`, "1", { expirationTtl: SESSION_TTL_SECONDS });
        } else {
          isolateRevokedTokens.set(verified.jti, verified.exp);
        }
      }
    }
    return jsonResponse({ success: true });
  }

  // Protected: Get all inquiries
  if (pathname === "/api/inquiries" && method === "GET") {
    const authErr = await requireAdmin(request, env);
    if (authErr) return authErr;
    if (!env.DATA_KV) {
      return jsonResponse({ inquiries: [], storageConfigured: false });
    }
    const inquiries = await readKvArray(env.DATA_KV, INQUIRIES_KEY);
    return jsonResponse({ inquiries, storageConfigured: true });
  }

  // Protected: Update inquiry status
  const statusMatch = pathname.match(/^\/api\/inquiries\/([^/]+)\/status$/);
  if (statusMatch && method === "PATCH") {
    const authErr = await requireAdmin(request, env);
    if (authErr) return authErr;
    if (!env.DATA_KV) {
      return jsonResponse({ error: STORAGE_MISSING_MSG }, 503);
    }

    const id = sanitizeText(decodeURIComponent(statusMatch[1]), 64);
    const body = await parseJsonBody(request);
    const status = sanitizeText(body?.status, 40);
    if (!ALLOWED_INQUIRY_STATUSES.has(status)) {
      return jsonResponse({ error: "Invalid inquiry status." }, 400);
    }

    const inquiries = await readKvArray(env.DATA_KV, INQUIRIES_KEY);
    const idx = inquiries.findIndex((item: any) => item.id === id);
    if (idx === -1) {
      return jsonResponse({ error: "Inquiry not found." }, 404);
    }

    inquiries[idx] = { ...inquiries[idx], status };
    await env.DATA_KV.put(INQUIRIES_KEY, JSON.stringify(inquiries));
    return jsonResponse({ success: true, inquiry: inquiries[idx] });
  }

  // Protected: Convert inquiry to sold inventory
  const convertMatch = pathname.match(/^\/api\/inquiries\/([^/]+)\/convert$/);
  if (convertMatch && method === "POST") {
    const authErr = await requireAdmin(request, env);
    if (authErr) return authErr;
    if (!env.DATA_KV) {
      return jsonResponse({ error: STORAGE_MISSING_MSG }, 503);
    }

    const id = sanitizeText(decodeURIComponent(convertMatch[1]), 64);
    const inquiries = await readKvArray(env.DATA_KV, INQUIRIES_KEY);
    const idx = inquiries.findIndex((item: any) => item.id === id);
    if (idx === -1) {
      return jsonResponse({ error: "Inquiry not found." }, 404);
    }

    const inquiry = inquiries[idx];
    if (inquiry.status === "Converted to Sale") {
      return jsonResponse({ error: "This inquiry has already been converted to sold inventory." }, 409);
    }

    const lineItems = Array.isArray(inquiry.products) ? inquiry.products : [];
    if (lineItems.length === 0) {
      return jsonResponse({ error: "This inquiry has no product items to record." }, 400);
    }

    const soldRecords = await readKvArray(env.DATA_KV, SOLD_INVENTORY_KEY);
    const nowIso = new Date().toISOString();
    const soldDate = nowIso.slice(0, 10);
    const terms = ALLOWED_SHIPPING_TERMS.has(inquiry.shippingTerms) ? inquiry.shippingTerms : "FOB";
    const createdRecords: any[] = [];

    for (const item of lineItems) {
      const qty = Number(item?.quantityKg);
      if (!Number.isFinite(qty) || qty <= 0) continue;
      const record = {
        id: "SOLD-" + randomInt(100000, 999999),
        soldDate,
        buyerName: sanitizeText(inquiry.buyerName, 120) || "Buyer",
        companyName: sanitizeText(inquiry.companyName, 160) || "Independent Trader",
        country: sanitizeText(inquiry.country, 100) || "Not Specified",
        destinationPort: sanitizeText(inquiry.destinationPort, 160) || "Not Specified",
        shippingTerms: terms,
        productId: Number.isInteger(Number(item?.productId)) ? Number(item.productId) : undefined,
        productName: sanitizeText(item?.productName, 140) || "Herbal Powder",
        quantityKg: qty,
        batchNumber: "",
        invoiceRef: "",
        inquiryId: id,
        notes: sanitizeText(inquiry.notes, 500),
        createdAt: nowIso,
      };
      soldRecords.unshift(record);
      createdRecords.push(record);
    }

    if (createdRecords.length === 0) {
      return jsonResponse({ error: "No valid product quantities found in this inquiry." }, 400);
    }

    inquiries[idx] = { ...inquiry, status: "Converted to Sale" };
    await Promise.all([
      env.DATA_KV.put(SOLD_INVENTORY_KEY, JSON.stringify(soldRecords)),
      env.DATA_KV.put(INQUIRIES_KEY, JSON.stringify(inquiries)),
    ]);

    return jsonResponse({ success: true, records: createdRecords, inquiry: inquiries[idx] }, 201);
  }

  // Protected: Get sold inventory
  if (pathname === "/api/sold-inventory" && method === "GET") {
    const authErr = await requireAdmin(request, env);
    if (authErr) return authErr;
    if (!env.DATA_KV) {
      return jsonResponse({ records: [], storageConfigured: false });
    }
    const records = await readKvArray(env.DATA_KV, SOLD_INVENTORY_KEY);
    return jsonResponse({ records, storageConfigured: true });
  }

  // Protected: Add sold inventory record
  if (pathname === "/api/sold-inventory" && method === "POST") {
    const authErr = await requireAdmin(request, env);
    if (authErr) return authErr;
    if (!env.DATA_KV) {
      return jsonResponse({ error: STORAGE_MISSING_MSG }, 503);
    }

    const body = await parseJsonBody(request);
    if (!body) {
      return jsonResponse({ error: "Invalid JSON request body." }, 400);
    }

    const productName = sanitizeText(body.productName, 140);
    const buyerName = sanitizeText(body.buyerName, 120);
    const companyName = sanitizeText(body.companyName, 160) || "Independent Trader";
    const country = sanitizeText(body.country, 100);
    const destinationPort = sanitizeText(body.destinationPort, 160) || "Not Specified";
    const rawTerms = sanitizeText(body.shippingTerms, 10).toUpperCase();
    const shippingTerms = ALLOWED_SHIPPING_TERMS.has(rawTerms) ? rawTerms : "FOB";
    const quantityKg = Number(body.quantityKg);
    const soldDateRaw = sanitizeText(body.soldDate, 20);
    const soldDate = /^\d{4}-\d{2}-\d{2}$/.test(soldDateRaw)
      ? soldDateRaw
      : new Date().toISOString().slice(0, 10);
    const rawProductId = body.productId;
    const productId =
      rawProductId !== undefined &&
      rawProductId !== null &&
      rawProductId !== "" &&
      Number.isInteger(Number(rawProductId))
        ? Number(rawProductId)
        : undefined;

    if (!productName) return jsonResponse({ error: "Product name is required." }, 400);
    if (!Number.isFinite(quantityKg) || quantityKg <= 0 || quantityKg > 1_000_000) {
      return jsonResponse({ error: "Please enter a valid quantity in kg (greater than 0)." }, 400);
    }
    if (!buyerName) return jsonResponse({ error: "Buyer name is required." }, 400);
    if (!country) return jsonResponse({ error: "Destination country is required." }, 400);

    const newRecord = {
      id: "SOLD-" + randomInt(100000, 999999),
      soldDate,
      buyerName,
      companyName,
      country,
      destinationPort,
      shippingTerms,
      productId,
      productName,
      quantityKg,
      batchNumber: sanitizeText(body.batchNumber, 80),
      invoiceRef: sanitizeText(body.invoiceRef, 80),
      notes: sanitizeText(body.notes, 500),
      createdAt: new Date().toISOString(),
    };

    const records = await readKvArray(env.DATA_KV, SOLD_INVENTORY_KEY);
    records.unshift(newRecord);
    await env.DATA_KV.put(SOLD_INVENTORY_KEY, JSON.stringify(records));
    return jsonResponse({ success: true, record: newRecord }, 201);
  }

  // Protected: Delete sold inventory record
  const deleteSoldMatch = pathname.match(/^\/api\/sold-inventory\/([^/]+)$/);
  if (deleteSoldMatch && method === "DELETE") {
    const authErr = await requireAdmin(request, env);
    if (authErr) return authErr;
    if (!env.DATA_KV) {
      return jsonResponse({ error: STORAGE_MISSING_MSG }, 503);
    }

    const id = sanitizeText(decodeURIComponent(deleteSoldMatch[1]), 64);
    const records = await readKvArray(env.DATA_KV, SOLD_INVENTORY_KEY);
    const filtered = records.filter((item: any) => item.id !== id);
    if (filtered.length === records.length) {
      return jsonResponse({ error: "Sold inventory record not found." }, 404);
    }
    await env.DATA_KV.put(SOLD_INVENTORY_KEY, JSON.stringify(filtered));
    return jsonResponse({ success: true });
  }

  // AI Trade Advisor Chatbot
  if (pathname === "/api/chat" && method === "POST") {
    if (!env.GEMINI_API_KEY) {
      return jsonResponse(
        { error: "AI service is not configured yet. Please add GEMINI_API_KEY in Cloudflare Workers Secrets." },
        503
      );
    }

    const body = await parseJsonBody(request);
    if (!body) {
      return jsonResponse({ error: "Invalid JSON request body." }, 400);
    }

    let chatList = Array.isArray(body.history) ? [...body.history] : [];
    const message = typeof body.message === "string" ? body.message.trim() : "";

    if (chatList.length === 0 && message) {
      chatList = [{ role: "user", content: message }];
    } else if (message && chatList[chatList.length - 1]?.content !== message) {
      chatList.push({ role: "user", content: message });
    }

    const firstUserIdx = chatList.findIndex((msg: any) => msg?.role === "user");
    if (firstUserIdx > 0) {
      chatList = chatList.slice(firstUserIdx);
    } else if (firstUserIdx === -1) {
      return jsonResponse({ error: "A user message must be provided." }, 400);
    }

    const boundedChatList = chatList.slice(-12);
    const formattedTurns = boundedChatList.map((msg: any) => {
      const text = String(msg?.content || msg?.text || "").slice(0, 2000);
      return msg?.role === "user"
        ? { type: "user_input" as const, content: [{ type: "text" as const, text }] }
        : { type: "model_output" as const, content: [{ type: "text" as const, text }] };
    });

    const ai = new GoogleGenAI({
      apiKey: env.GEMINI_API_KEY,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });

    const modelsToTry = ["gemini-3.5-flash-lite", "gemini-helium"];
    let lastError: any = null;
    let replyText: string | undefined;

    for (const modelName of modelsToTry) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const interaction = await withTimeout(
            ai.interactions.create({
              model: modelName,
              input: formattedTurns,
              system_instruction: SYSTEM_INSTRUCTION,
              store: false,
            }),
            18000,
            modelName
          );
          replyText = interaction.output_text;
          if (replyText) break;
        } catch (err: any) {
          lastError = err;
          const status = getErrorStatus(err);
          if (status === 503 || status === 429) {
            await sleep(500 * (attempt + 1));
            continue;
          }
          break;
        }
      }
      if (replyText) break;
    }

    if (!replyText) {
      const status = getErrorStatus(lastError);
      if (status === 504) {
        return jsonResponse(
          {
            error:
              "The AI Trade Advisor took too long to respond. Please try again in a moment, or contact Chaitanya Patel directly on WhatsApp (+1 780-699-0108).",
          },
          504
        );
      }
      if (status === 503) {
        return jsonResponse(
          {
            error:
              "Our AI Trade Advisor is currently experiencing high traffic. Please wait a few seconds and try again, or contact Chaitanya Patel directly on WhatsApp (+1 780-699-0108).",
          },
          503
        );
      }
      if (status === 429) {
        return jsonResponse({ error: "Request rate limit reached. Please wait a moment and try again." }, 429);
      }
      if (status === 403 || status === 400) {
        return jsonResponse(
          { error: "AI service configuration issue. Please verify GEMINI_API_KEY in Cloudflare Workers Secrets." },
          status
        );
      }
      return jsonResponse({ error: lastError?.message || "AI Advisor is temporarily unavailable." }, 500);
    }

    return jsonResponse({ text: replyText });
  }

  return jsonResponse({ error: "API route not found." }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url.pathname);
      } catch (err: any) {
        return jsonResponse({ error: err?.message || "Internal server error." }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
