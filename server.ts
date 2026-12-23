import express from "express";
import path from "path";
import fs from "fs/promises";
import crypto from "crypto";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";
import { createServer as createViteServer } from "vite";

// Load environment variables
dotenv.config();

const app = express();
const PORT = 3000;

app.use(express.json());

// Data file paths
const INQUIRIES_FILE = path.join(process.cwd(), "src", "data", "inquiries.json");
const SOLD_INVENTORY_FILE = path.join(process.cwd(), "src", "data", "sold_inventory.json");

// Ensure JSON storage files exist
async function initDataFile(filePath: string) {
  try {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    try {
      await fs.access(filePath);
    } catch {
      await fs.writeFile(filePath, JSON.stringify([], null, 2));
    }
  } catch (error) {
    console.error(`Failed to initialize storage (${path.basename(filePath)}):`, error);
  }
}
initDataFile(INQUIRIES_FILE);
initDataFile(SOLD_INVENTORY_FILE);

async function readJsonArray(filePath: string): Promise<any[]> {
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Admin authentication (server-side only; process.env.ADMIN_PASSCODE overrides default salted hash)
const DEFAULT_ADMIN_SALT = "52e227629a38bb46d18fec09b9bd2d80";
const DEFAULT_ADMIN_HASH =
  "33e829ed0089163af5e4f82530a3288c623b68396c68fc33c28836541dc569b031c08b5de0a2b6eb6d71fab67a94c3d29982caf1664105f413f37e908383435c";

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const adminSessions = new Map<string, number>(); // token -> expiresAt

const LOGIN_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const MAX_LOGIN_ATTEMPTS = 15;
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function safeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function verifyAdminPassword(candidate: string): boolean {
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.length > 200) {
    return false;
  }
  const envPasscode = process.env.ADMIN_PASSCODE;
  if (envPasscode && envPasscode.trim().length > 0) {
    return safeStringEqual(candidate, envPasscode.trim());
  }
  const derived = crypto.scryptSync(candidate, DEFAULT_ADMIN_SALT, 64);
  const expected = Buffer.from(DEFAULT_ADMIN_HASH, "hex");
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

function extractBearerToken(req: express.Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) return null;
  const token = auth.slice(7).trim();
  return token.length > 0 ? token : null;
}

function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: "Admin authentication required." });
  }
  const expiresAt = adminSessions.get(token);
  if (!expiresAt || Date.now() > expiresAt) {
    if (expiresAt) adminSessions.delete(token);
    return res.status(401).json({ error: "Session expired. Please sign in again." });
  }
  // Refresh sliding expiration
  adminSessions.set(token, Date.now() + SESSION_TTL_MS);
  next();
}

const ALLOWED_SHIPPING_TERMS = new Set(["FOB", "CIF", "CFR", "EXW", "DDP"]);
const ALLOWED_INQUIRY_STATUSES = new Set(["Pending Review", "Quoted", "Converted to Sale", "Closed"]);

function sanitizeText(val: unknown, maxLen = 200): string {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

// Lazy initialize Gemini client to avoid crashes if API key is missing on startup
let aiClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY environment variable is not configured. Please add it in the Secrets panel.");
    }
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return aiClient;
}

// API: Health Check
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", time: new Date().toISOString() });
});

// API: Submit export inquiry / quote request
const handleInquirySubmit = async (req: express.Request, res: express.Response) => {
  try {
    const {
      buyerName,
      companyName,
      country,
      destinationPort,
      shippingTerms,
      currencyCode,
      email,
      phone,
      whatsapp,
      products,
      notes,
      totalWeight,
    } = req.body;

    if (!buyerName || !email || !products || !Array.isArray(products) || products.length === 0) {
      return res.status(400).json({ error: "Missing required fields. Buyer name, email, and at least one product selection are required." });
    }

    const newInquiry = {
      id: "RFQ-" + Math.floor(100000 + Math.random() * 900000),
      createdAt: new Date().toISOString(),
      buyerName,
      companyName: companyName || "Independent Trader",
      country: country || "Not Specified",
      destinationPort: destinationPort || "Not Specified",
      shippingTerms: shippingTerms || "FOB",
      currencyCode: currencyCode || "USD",
      email,
      phone: phone || "",
      whatsapp: whatsapp || "",
      products, // Array of { productId: number, productName: string, quantityKg: number }
      totalWeight: totalWeight || 0,
      notes: notes || "",
      status: "Pending Review",
    };

    let inquiries = [];
    try {
      const data = await fs.readFile(INQUIRIES_FILE, "utf-8");
      inquiries = JSON.parse(data);
    } catch {
      inquiries = [];
    }

    inquiries.unshift(newInquiry);
    await fs.writeFile(INQUIRIES_FILE, JSON.stringify(inquiries, null, 2));

    res.status(201).json({ success: true, message: "Inquiry submitted successfully", inquiryId: newInquiry.id });
  } catch (error: any) {
    console.error("Error submitting inquiry:", error);
    res.status(500).json({ error: error.message || "Failed to submit inquiry" });
  }
};

app.post("/api/inquiry", handleInquirySubmit);
app.post("/api/inquire", handleInquirySubmit);

// API: Admin Login
app.post("/api/admin/login", async (req, res) => {
  const clientIp = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown")
    .split(",")[0]
    .trim();
  const now = Date.now();
  const attemptState = loginAttempts.get(clientIp);

  if (attemptState && now < attemptState.resetAt && attemptState.count >= MAX_LOGIN_ATTEMPTS) {
    return res.status(429).json({ error: "Too many login attempts. Please wait a few minutes and try again." });
  }

  const passcode = typeof req.body?.passcode === "string" ? req.body.passcode.trim() : "";

  if (!verifyAdminPassword(passcode)) {
    const nextState =
      attemptState && now < attemptState.resetAt
        ? { count: attemptState.count + 1, resetAt: attemptState.resetAt }
        : { count: 1, resetAt: now + LOGIN_WINDOW_MS };
    loginAttempts.set(clientIp, nextState);
    await new Promise((resolve) => setTimeout(resolve, 250));
    return res.status(401).json({ error: "Invalid admin passcode." });
  }

  loginAttempts.delete(clientIp);
  const token = crypto.randomBytes(32).toString("hex");
  adminSessions.set(token, now + SESSION_TTL_MS);

  // Clean up any expired sessions opportunistically
  for (const [k, exp] of adminSessions.entries()) {
    if (now > exp) adminSessions.delete(k);
  }

  res.json({ success: true, token });
});

// API: Admin Logout
app.post("/api/admin/logout", (req, res) => {
  const token = extractBearerToken(req);
  if (token) {
    adminSessions.delete(token);
  }
  res.json({ success: true });
});

// API: Get all inquiries (protected for exporter admin dashboard)
app.get("/api/inquiries", requireAdmin, async (req, res) => {
  try {
    const inquiries = await readJsonArray(INQUIRIES_FILE);
    res.json({ inquiries });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to read inquiries" });
  }
});

// API: Update inquiry status
app.patch("/api/inquiries/:id/status", requireAdmin, async (req, res) => {
  try {
    const id = sanitizeText(req.params.id, 64);
    const status = sanitizeText(req.body?.status, 40);
    if (!ALLOWED_INQUIRY_STATUSES.has(status)) {
      return res.status(400).json({ error: "Invalid inquiry status." });
    }
    const inquiries = await readJsonArray(INQUIRIES_FILE);
    const idx = inquiries.findIndex((item: any) => item.id === id);
    if (idx === -1) {
      return res.status(404).json({ error: "Inquiry not found." });
    }
    inquiries[idx] = { ...inquiries[idx], status };
    await fs.writeFile(INQUIRIES_FILE, JSON.stringify(inquiries, null, 2));
    res.json({ success: true, inquiry: inquiries[idx] });
  } catch {
    res.status(500).json({ error: "Failed to update inquiry status." });
  }
});

// API: Convert an RFQ inquiry into Sold Inventory records
app.post("/api/inquiries/:id/convert", requireAdmin, async (req, res) => {
  try {
    const id = sanitizeText(req.params.id, 64);
    const inquiries = await readJsonArray(INQUIRIES_FILE);
    const idx = inquiries.findIndex((item: any) => item.id === id);
    if (idx === -1) {
      return res.status(404).json({ error: "Inquiry not found." });
    }

    const inquiry = inquiries[idx];
    if (inquiry.status === "Converted to Sale") {
      return res.status(409).json({ error: "This inquiry has already been converted to sold inventory." });
    }

    const lineItems = Array.isArray(inquiry.products) ? inquiry.products : [];
    if (lineItems.length === 0) {
      return res.status(400).json({ error: "This inquiry has no product items to record." });
    }

    const soldRecords = await readJsonArray(SOLD_INVENTORY_FILE);
    const nowIso = new Date().toISOString();
    const soldDate = nowIso.slice(0, 10);
    const terms = ALLOWED_SHIPPING_TERMS.has(inquiry.shippingTerms) ? inquiry.shippingTerms : "FOB";
    const createdRecords: any[] = [];

    for (const item of lineItems) {
      const qty = Number(item?.quantityKg);
      if (!Number.isFinite(qty) || qty <= 0) continue;
      const record = {
        id: "SOLD-" + crypto.randomInt(100000, 999999),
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
      return res.status(400).json({ error: "No valid product quantities found in this inquiry." });
    }

    inquiries[idx] = { ...inquiry, status: "Converted to Sale" };

    await fs.writeFile(SOLD_INVENTORY_FILE, JSON.stringify(soldRecords, null, 2));
    await fs.writeFile(INQUIRIES_FILE, JSON.stringify(inquiries, null, 2));

    res.status(201).json({ success: true, records: createdRecords, inquiry: inquiries[idx] });
  } catch {
    res.status(500).json({ error: "Failed to convert inquiry to sold inventory." });
  }
});

// API: Get all sold inventory records (protected)
app.get("/api/sold-inventory", requireAdmin, async (req, res) => {
  try {
    const records = await readJsonArray(SOLD_INVENTORY_FILE);
    res.json({ records });
  } catch {
    res.status(500).json({ error: "Failed to read sold inventory." });
  }
});

// API: Add a sold inventory record (protected)
app.post("/api/sold-inventory", requireAdmin, async (req, res) => {
  try {
    const productName = sanitizeText(req.body?.productName, 140);
    const buyerName = sanitizeText(req.body?.buyerName, 120);
    const companyName = sanitizeText(req.body?.companyName, 160) || "Independent Trader";
    const country = sanitizeText(req.body?.country, 100);
    const destinationPort = sanitizeText(req.body?.destinationPort, 160) || "Not Specified";
    const rawTerms = sanitizeText(req.body?.shippingTerms, 10).toUpperCase();
    const shippingTerms = ALLOWED_SHIPPING_TERMS.has(rawTerms) ? rawTerms : "FOB";
    const quantityKg = Number(req.body?.quantityKg);
    const soldDateRaw = sanitizeText(req.body?.soldDate, 20);
    const soldDate = /^\d{4}-\d{2}-\d{2}$/.test(soldDateRaw)
      ? soldDateRaw
      : new Date().toISOString().slice(0, 10);
    const rawProductId = req.body?.productId;
    const productId =
      rawProductId !== undefined && rawProductId !== null && rawProductId !== "" && Number.isInteger(Number(rawProductId))
        ? Number(rawProductId)
        : undefined;
    const batchNumber = sanitizeText(req.body?.batchNumber, 80);
    const invoiceRef = sanitizeText(req.body?.invoiceRef, 80);
    const notes = sanitizeText(req.body?.notes, 500);

    if (!productName) {
      return res.status(400).json({ error: "Product name is required." });
    }
    if (!Number.isFinite(quantityKg) || quantityKg <= 0 || quantityKg > 1_000_000) {
      return res.status(400).json({ error: "Please enter a valid quantity in kg (greater than 0)." });
    }
    if (!buyerName) {
      return res.status(400).json({ error: "Buyer name is required." });
    }
    if (!country) {
      return res.status(400).json({ error: "Destination country is required." });
    }

    const newRecord = {
      id: "SOLD-" + crypto.randomInt(100000, 999999),
      soldDate,
      buyerName,
      companyName,
      country,
      destinationPort,
      shippingTerms,
      productId,
      productName,
      quantityKg,
      batchNumber,
      invoiceRef,
      notes,
      createdAt: new Date().toISOString(),
    };

    const records = await readJsonArray(SOLD_INVENTORY_FILE);
    records.unshift(newRecord);
    await fs.writeFile(SOLD_INVENTORY_FILE, JSON.stringify(records, null, 2));

    res.status(201).json({ success: true, record: newRecord });
  } catch {
    res.status(500).json({ error: "Failed to save sold inventory record." });
  }
});

// API: Delete a sold inventory record (protected)
app.delete("/api/sold-inventory/:id", requireAdmin, async (req, res) => {
  try {
    const id = sanitizeText(req.params.id, 64);
    const records = await readJsonArray(SOLD_INVENTORY_FILE);
    const filtered = records.filter((item: any) => item.id !== id);
    if (filtered.length === records.length) {
      return res.status(404).json({ error: "Sold inventory record not found." });
    }
    await fs.writeFile(SOLD_INVENTORY_FILE, JSON.stringify(filtered, null, 2));
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: "Failed to delete sold inventory record." });
  }
});

// Helper: sleep for retry backoff
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Helper: extract HTTP status from SDK error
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

// API: AI Product and Export Advisor Chatbot
app.post("/api/chat", async (req, res) => {
  try {
    const { history, message } = req.body;

    let chatList = Array.isArray(history) ? [...history] : [];
    if (chatList.length === 0 && message) {
      chatList = [{ role: "user", content: message }];
    } else if (message && chatList[chatList.length - 1]?.content !== message) {
      chatList.push({ role: "user", content: message });
    }

    // Ensure conversation begins with a user turn (drop initial client welcome greeting if present)
    const firstUserIdx = chatList.findIndex((msg: any) => msg.role === "user");
    if (firstUserIdx > 0) {
      chatList = chatList.slice(firstUserIdx);
    } else if (firstUserIdx === -1) {
      return res.status(400).json({ error: "A user message must be provided." });
    }

    const ai = getGeminiClient();

    // Sourced compact product data to keep prompt size optimized
    const systemInstruction = `You are the Senior Global Trade & AI Export Advisor for 'Pransh Export', representing Chaitanya Patel (Export Lead, WhatsApp/Phone: +1 780-699-0108, Email: info@pranshexport.com).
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

    // Keep conversation compact (most recent 12 turns, bounded length)
    const boundedChatList = chatList.slice(-12);

    const formattedTurns = boundedChatList.map((msg: any) => {
      const text = String(msg.content || msg.text || "").slice(0, 2000);
      return msg.role === "user"
        ? {
            type: "user_input" as const,
            content: [{ type: "text" as const, text }],
          }
        : {
            type: "model_output" as const,
            content: [{ type: "text" as const, text }],
          };
    });

    const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> => {
      let timer: NodeJS.Timeout;
      return Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error(`${label} timed out`), { status: 504 })), ms);
        }),
      ]).finally(() => clearTimeout(timer!));
    };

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
              system_instruction: systemInstruction,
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
          console.warn(
            `[Pransh Export] AI attempt ${attempt + 1} failed on ${modelName} (status ${status}):`,
            err?.message || err
          );
          if (status === 503 || status === 429) {
            await sleep(500 * (attempt + 1));
            continue;
          }
          // For timeouts or non-transient errors (400/403), move straight to the next model
          break;
        }
      }
      if (replyText) break;
    }

    if (!replyText) {
      throw lastError || new Error("AI Advisor failed to generate a response.");
    }

    res.json({ text: replyText });
  } catch (error: any) {
    const status = getErrorStatus(error);
    console.error("Error in AI Chat advisor:", error);

    if (status === 504) {
      return res.status(504).json({
        error: "The AI Trade Advisor took too long to respond. Please try again in a moment, or contact Chaitanya Patel directly on WhatsApp (+1 780-699-0108).",
      });
    }
    if (status === 503) {
      return res.status(503).json({
        error: "Our AI Trade Advisor is currently experiencing high traffic. Please wait a few seconds and try again, or contact Chaitanya Patel directly on WhatsApp (+1 780-699-0108).",
      });
    }
    if (status === 429) {
      return res.status(429).json({
        error: "Request rate limit reached. Please wait a moment and try again.",
      });
    }
    if (status === 403 || status === 400) {
      return res.status(status).json({
        error: "AI service configuration issue. Please verify the API key in Settings > Secrets.",
      });
    }

    res.status(500).json({ error: error?.message || "AI Advisor is temporarily unavailable." });
  }
});

// Start server and handle Vite / Production routing
async function start() {
  if (process.env.NODE_ENV !== "production") {
    let viteMiddleware: express.RequestHandler | null = null;
    const vitePromise = createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    })
      .then((vite) => {
        viteMiddleware = vite.middlewares;
        console.log("[Pransh Export] Vite development middleware ready");
      })
      .catch((err) => {
        console.error("[Pransh Export] Error initializing Vite server:", err);
      });

    app.use(async (req, res, next) => {
      if (viteMiddleware) {
        return viteMiddleware(req, res, next);
      }
      try {
        await vitePromise;
        if (viteMiddleware) {
          return viteMiddleware(req, res, next);
        }
      } catch (err) {
        return next(err);
      }
      next();
    });
  } else {
    // Serve static files in production
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[Pransh Export] Full-stack server running on http://localhost:${PORT}`);
  });
}

start();
