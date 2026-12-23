import React, { useState, useEffect, useMemo } from "react";
import {
  Database,
  Lock,
  Plus,
  Trash2,
  RefreshCw,
  Search,
  PackageCheck,
  CheckCircle2,
  Globe,
  Scale,
  Clock,
  X,
  ArrowRight,
  LogOut,
} from "lucide-react";
import { HERBAL_PRODUCTS, GLOBAL_PORTS } from "../data/products";

export interface InquiryRecord {
  id: string;
  buyerName: string;
  companyName: string;
  email: string;
  phone: string;
  whatsapp: string;
  country: string;
  destinationPort: string;
  shippingTerms: string;
  currencyCode: string;
  notes: string;
  products: { productId: number; productName: string; quantityKg: number; unitFobUsd?: number }[];
  totalWeight: number;
  estTotalPriceUsd?: number;
  createdAt: string;
  status: string;
}

export interface SoldInventoryRecord {
  id: string;
  soldDate: string;
  buyerName: string;
  companyName: string;
  country: string;
  destinationPort: string;
  shippingTerms: "FOB" | "CIF" | "CFR" | "EXW" | "DDP";
  productId?: number;
  productName: string;
  quantityKg: number;
  batchNumber?: string;
  invoiceRef?: string;
  inquiryId?: string;
  notes?: string;
  createdAt: string;
}

const INQUIRY_STATUSES = ["Pending Review", "Quoted", "Converted to Sale", "Closed"] as const;
const INCOTERMS = ["FOB", "CIF", "CFR", "EXW", "DDP"] as const;

const STATUS_BADGE_CLASSES: Record<string, string> = {
  "Pending Review": "bg-amber-50 text-amber-800 border-amber-200",
  Quoted: "bg-sky-50 text-sky-800 border-sky-200",
  "Converted to Sale": "bg-emerald-50 text-emerald-800 border-emerald-200",
  Closed: "bg-slate-100 text-slate-600 border-slate-200",
};

function formatWeight(kg: number): string {
  const num = Number(kg) || 0;
  if (num >= 1000) {
    return `${num.toLocaleString()} kg (${(num / 1000).toFixed(2)} MT)`;
  }
  return `${num.toLocaleString()} kg`;
}

export function AdminPortal() {
  // Authentication state (token kept in React memory only)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [passcode, setPasscode] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState("");

  // Navigation inside admin portal
  const [section, setSection] = useState<"inquiries" | "sold">("sold");

  // Data state
  const [inquiries, setInquiries] = useState<InquiryRecord[]>([]);
  const [selectedInquiryId, setSelectedInquiryId] = useState<string | null>(null);
  const [soldRecords, setSoldRecords] = useState<SoldInventoryRecord[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [fetchError, setFetchError] = useState("");
  const [storageConfigured, setStorageConfigured] = useState(true);
  const [actionMessage, setActionMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Sold inventory UI state
  const [soldSearch, setSoldSearch] = useState("");
  const [showLogForm, setShowLogForm] = useState(false);
  const [isSavingSale, setIsSavingSale] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [convertingId, setConvertingId] = useState<string | null>(null);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);

  const todayStr = new Date().toISOString().slice(0, 10);
  const [saleForm, setSaleForm] = useState({
    productId: String(HERBAL_PRODUCTS[0].id),
    quantityKg: "",
    soldDate: todayStr,
    buyerName: "",
    companyName: "",
    country: "",
    destinationPort: GLOBAL_PORTS[0].portName,
    shippingTerms: "FOB" as (typeof INCOTERMS)[number],
    batchNumber: "",
    invoiceRef: "",
    notes: "",
  });

  const selectedInquiry = useMemo(
    () => inquiries.find((i) => i.id === selectedInquiryId) || inquiries[0] || null,
    [inquiries, selectedInquiryId]
  );

  const handleSessionExpired = () => {
    setAdminToken(null);
    setInquiries([]);
    setSoldRecords([]);
    setSelectedInquiryId(null);
    setLoginError("Your session expired. Please sign in again.");
  };

  const loadAdminData = async (token: string) => {
    setIsLoading(true);
    setFetchError("");
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const [inqRes, soldRes] = await Promise.all([
        fetch("/api/inquiries", { headers }),
        fetch("/api/sold-inventory", { headers }),
      ]);

      if (inqRes.status === 401 || soldRes.status === 401) {
        handleSessionExpired();
        return;
      }

      if (!inqRes.ok || !soldRes.ok) {
        throw new Error("Unable to load admin records from the server.");
      }

      const inqData = await inqRes.json();
      const soldData = await soldRes.json();

      const inqList: InquiryRecord[] = Array.isArray(inqData?.inquiries) ? inqData.inquiries : [];
      const soldList: SoldInventoryRecord[] = Array.isArray(soldData?.records) ? soldData.records : [];
      const isKvReady = inqData?.storageConfigured !== false && soldData?.storageConfigured !== false;

      setStorageConfigured(isKvReady);
      setInquiries(inqList);
      setSoldRecords(soldList);
      setSelectedInquiryId((prev) => (prev && inqList.some((i) => i.id === prev) ? prev : inqList[0]?.id || null));
    } catch (err: any) {
      setFetchError(err?.message || "Failed to load admin data.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (adminToken) {
      loadAdminData(adminToken);
    }
  }, [adminToken]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = passcode.trim();
    if (!trimmed) {
      setLoginError("Please enter the admin password.");
      return;
    }

    setIsLoggingIn(true);
    setLoginError("");
    setActionMessage(null);

    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode: trimmed }),
      });
      const data = await res.json();
      if (!res.ok || !data?.token) {
        setLoginError(data?.error || "Invalid admin passcode.");
        return;
      }
      setPasscode("");
      setAdminToken(data.token);
    } catch {
      setLoginError("Unable to reach the server. Please try again.");
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    const token = adminToken;
    setAdminToken(null);
    setPasscode("");
    setLoginError("");
    setFetchError("");
    setActionMessage(null);
    setInquiries([]);
    setSoldRecords([]);
    setSelectedInquiryId(null);
    setShowLogForm(false);
    setConfirmDeleteId(null);

    if (token) {
      try {
        await fetch("/api/admin/logout", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // Ignore network error on logout
      }
    }
  };

  const handleAddSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;

    const selectedProd = HERBAL_PRODUCTS.find((p) => String(p.id) === saleForm.productId);
    const qty = Number(saleForm.quantityKg);
    if (!selectedProd) {
      setActionMessage({ type: "error", text: "Please select a product." });
      return;
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      setActionMessage({ type: "error", text: "Please enter a valid sold quantity in kg." });
      return;
    }

    setIsSavingSale(true);
    setActionMessage(null);

    try {
      const res = await fetch("/api/sold-inventory", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          productId: selectedProd.id,
          productName: selectedProd.name,
          quantityKg: qty,
          soldDate: saleForm.soldDate,
          buyerName: saleForm.buyerName,
          companyName: saleForm.companyName,
          country: saleForm.country,
          destinationPort: saleForm.destinationPort,
          shippingTerms: saleForm.shippingTerms,
          batchNumber: saleForm.batchNumber,
          invoiceRef: saleForm.invoiceRef,
          notes: saleForm.notes,
        }),
      });

      if (res.status === 401) {
        handleSessionExpired();
        return;
      }

      const data = await res.json();
      if (!res.ok || !data?.record) {
        setActionMessage({ type: "error", text: data?.error || "Failed to save sold shipment." });
        return;
      }

      setSoldRecords((prev) => [data.record, ...prev]);
      setSaleForm({
        productId: String(HERBAL_PRODUCTS[0].id),
        quantityKg: "",
        soldDate: todayStr,
        buyerName: "",
        companyName: "",
        country: "",
        destinationPort: GLOBAL_PORTS[0].portName,
        shippingTerms: "FOB",
        batchNumber: "",
        invoiceRef: "",
        notes: "",
      });
      setShowLogForm(false);
      setActionMessage({ type: "success", text: `Logged ${qty.toLocaleString()} kg of ${selectedProd.name} (${data.record.id}).` });
    } catch {
      setActionMessage({ type: "error", text: "Network error while saving sold shipment." });
    } finally {
      setIsSavingSale(false);
    }
  };

  const handleDeleteSale = async (id: string) => {
    if (!adminToken) return;
    setActionMessage(null);
    try {
      const res = await fetch(`/api/sold-inventory/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminToken}` },
      });

      if (res.status === 401) {
        handleSessionExpired();
        return;
      }

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setActionMessage({ type: "error", text: data?.error || "Failed to remove record." });
        return;
      }

      setSoldRecords((prev) => prev.filter((r) => r.id !== id));
      setConfirmDeleteId(null);
      setActionMessage({ type: "success", text: `Removed sold record ${id}.` });
    } catch {
      setActionMessage({ type: "error", text: "Network error while deleting record." });
    }
  };

  const handleUpdateInquiryStatus = async (id: string, status: string) => {
    if (!adminToken) return;
    setUpdatingStatusId(id);
    setActionMessage(null);
    try {
      const res = await fetch(`/api/inquiries/${encodeURIComponent(id)}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ status }),
      });

      if (res.status === 401) {
        handleSessionExpired();
        return;
      }

      const data = await res.json();
      if (!res.ok || !data?.inquiry) {
        setActionMessage({ type: "error", text: data?.error || "Failed to update status." });
        return;
      }

      setInquiries((prev) => prev.map((inq) => (inq.id === id ? data.inquiry : inq)));
      setActionMessage({ type: "success", text: `Updated ${id} status to "${status}".` });
    } catch {
      setActionMessage({ type: "error", text: "Network error updating inquiry status." });
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const handleConvertInquiryToSale = async (id: string) => {
    if (!adminToken) return;
    setConvertingId(id);
    setActionMessage(null);
    try {
      const res = await fetch(`/api/inquiries/${encodeURIComponent(id)}/convert`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      });

      if (res.status === 401) {
        handleSessionExpired();
        return;
      }

      const data = await res.json();
      if (!res.ok || !Array.isArray(data?.records)) {
        setActionMessage({ type: "error", text: data?.error || "Could not convert inquiry to sale." });
        return;
      }

      setSoldRecords((prev) => [...data.records, ...prev]);
      if (data.inquiry) {
        setInquiries((prev) => prev.map((inq) => (inq.id === id ? data.inquiry : inq)));
      }
      setActionMessage({
        type: "success",
        text: `Converted ${id} into ${data.records.length} sold inventory ${data.records.length === 1 ? "entry" : "entries"}.`,
      });
    } catch {
      setActionMessage({ type: "error", text: "Network error converting inquiry." });
    } finally {
      setConvertingId(null);
    }
  };

  // Aggregated metrics
  const totalSoldKg = useMemo(
    () => soldRecords.reduce((sum, rec) => sum + (Number(rec.quantityKg) || 0), 0),
    [soldRecords]
  );
  const pendingRfqCount = useMemo(
    () => inquiries.filter((i) => i.status === "Pending Review" || i.status === "Quoted").length,
    [inquiries]
  );
  const uniqueCountries = useMemo(() => {
    const set = new Set<string>();
    soldRecords.forEach((r) => {
      if (r.country && r.country !== "Not Specified") set.add(r.country.trim().toLowerCase());
    });
    return set.size;
  }, [soldRecords]);

  const productTotals = useMemo(() => {
    const map = new Map<string, number>();
    soldRecords.forEach((r) => {
      map.set(r.productName, (map.get(r.productName) || 0) + (Number(r.quantityKg) || 0));
    });
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [soldRecords]);

  const filteredSoldRecords = useMemo(() => {
    const q = soldSearch.trim().toLowerCase();
    if (!q) return soldRecords;
    return soldRecords.filter(
      (r) =>
        r.productName.toLowerCase().includes(q) ||
        r.buyerName.toLowerCase().includes(q) ||
        r.companyName.toLowerCase().includes(q) ||
        r.country.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        (r.batchNumber || "").toLowerCase().includes(q) ||
        (r.invoiceRef || "").toLowerCase().includes(q) ||
        (r.inquiryId || "").toLowerCase().includes(q)
    );
  }, [soldRecords, soldSearch]);

  // Unauthenticated login screen
  if (!adminToken) {
    return (
      <div className="max-w-md mx-auto py-8 animate-fade-in">
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center shadow-xs space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6 text-amber-600" />
          </div>
          <div className="space-y-1">
            <h3 className="font-serif text-2xl font-bold text-slate-900">Exporter Portal Access</h3>
            <p className="text-xs text-slate-500">Enter your admin password to manage RFQs and sold inventory.</p>
          </div>
          <form onSubmit={handleLogin} className="space-y-3">
            <input
              type="password"
              placeholder="Enter Password..."
              autoComplete="current-password"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-center text-sm focus:outline-none focus:border-slate-900"
            />
            {loginError && <p className="text-rose-600 text-[11px] font-bold">{loginError}</p>}
            <button
              type="submit"
              disabled={isLoggingIn}
              className="w-full bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white font-bold py-2.5 rounded-xl text-xs uppercase tracking-wider transition"
            >
              {isLoggingIn ? "Verifying..." : "Login"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in max-w-6xl mx-auto">
      {/* Header */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs flex flex-col sm:flex-row justify-between sm:items-center gap-4">
        <div>
          <h2 className="font-serif text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Database className="w-6 h-6 text-amber-500" /> Exporter Admin Portal
          </h2>
          <p className="text-slate-500 text-xs mt-0.5">Manage sold inventory shipments and incoming buyer RFQs</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => loadAdminData(adminToken)}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-50 border border-slate-200 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-100 disabled:opacity-60 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} /> Refresh
          </button>
          <button
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 text-white text-xs font-bold rounded-xl hover:bg-slate-800 transition"
          >
            <LogOut className="w-3.5 h-3.5" /> Logout
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold mb-1">
            <span>Total Volume Sold</span>
            <Scale className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="font-mono text-xl font-bold text-slate-900">
            {totalSoldKg >= 1000 ? `${(totalSoldKg / 1000).toFixed(2)} MT` : `${totalSoldKg.toLocaleString()} kg`}
          </div>
          <div className="text-[11px] text-slate-400 font-mono mt-0.5">{totalSoldKg.toLocaleString()} kg shipped</div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold mb-1">
            <span>Sold Shipments</span>
            <PackageCheck className="w-4 h-4 text-amber-600" />
          </div>
          <div className="font-mono text-xl font-bold text-slate-900">{soldRecords.length}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Logged export dispatches</div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold mb-1">
            <span>Active RFQs</span>
            <Clock className="w-4 h-4 text-sky-600" />
          </div>
          <div className="font-mono text-xl font-bold text-slate-900">{pendingRfqCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">{inquiries.length} total inquiries</div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold mb-1">
            <span>Markets Shipped</span>
            <Globe className="w-4 h-4 text-slate-700" />
          </div>
          <div className="font-mono text-xl font-bold text-slate-900">{uniqueCountries}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Destination countries</div>
        </div>
      </div>

      {/* Storage Binding Notice (only shown on Cloudflare before DATA_KV is bound) */}
      {!storageConfigured && (
        <div className="px-4 py-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs leading-relaxed">
          <strong>Connect Storage:</strong> To save RFQs and sold inventory permanently on Cloudflare, create a KV namespace and bind it as{" "}
          <span className="font-mono font-bold">DATA_KV</span> under{" "}
          <span className="font-semibold">Workers &amp; Pages → herbal-products → Settings → Bindings</span>.
        </div>
      )}

      {/* Feedback Banner */}
      {actionMessage && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs font-semibold ${
            actionMessage.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-700"
          }`}
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {actionMessage.text}
          </span>
          <button onClick={() => setActionMessage(null)} className="opacity-70 hover:opacity-100">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Section Switcher */}
      <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
        <button
          onClick={() => setSection("sold")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition ${
            section === "sold"
              ? "bg-slate-900 text-white"
              : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
          }`}
        >
          <PackageCheck className="w-4 h-4" /> Sold Inventory ({soldRecords.length})
        </button>
        <button
          onClick={() => setSection("inquiries")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition ${
            section === "inquiries"
              ? "bg-slate-900 text-white"
              : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
          }`}
        >
          <Database className="w-4 h-4" /> CRM Inquiries ({inquiries.length})
        </button>
      </div>

      {/* Loading / Error states */}
      {isLoading && inquiries.length === 0 && soldRecords.length === 0 ? (
        <div className="text-center py-16 bg-white rounded-2xl border border-slate-200 p-8">
          <p className="text-slate-500 text-xs">Loading admin records...</p>
        </div>
      ) : fetchError ? (
        <div className="text-center py-16 bg-white rounded-2xl border border-rose-200 p-8 space-y-3">
          <p className="text-rose-600 text-xs font-bold">{fetchError}</p>
          <button
            onClick={() => loadAdminData(adminToken)}
            className="px-4 py-1.5 bg-slate-900 text-white text-xs font-bold rounded-xl hover:bg-slate-800 transition"
          >
            Retry
          </button>
        </div>
      ) : section === "sold" ? (
        /* ======================= SOLD INVENTORY SECTION ======================= */
        <div className="space-y-6">
          {/* Toolbar */}
          <div className="flex flex-col sm:flex-row justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search product, buyer, country, batch or invoice..."
                value={soldSearch}
                onChange={(e) => setSoldSearch(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-200 rounded-xl text-xs focus:outline-none focus:border-slate-800"
              />
            </div>
            <button
              onClick={() => setShowLogForm((prev) => !prev)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs rounded-xl transition"
            >
              {showLogForm ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              {showLogForm ? "Close Form" : "Log Sold Shipment"}
            </button>
          </div>

          {/* Add Sale Form */}
          {showLogForm && (
            <form
              onSubmit={handleAddSale}
              className="bg-white rounded-2xl border border-amber-200 p-6 shadow-xs space-y-4"
            >
              <h3 className="font-serif text-lg font-bold text-slate-900">Record Sold Inventory Shipment</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Product *</label>
                  <select
                    value={saleForm.productId}
                    onChange={(e) => setSaleForm({ ...saleForm, productId: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-slate-800"
                  >
                    {HERBAL_PRODUCTS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Quantity Sold (kg) *</label>
                  <input
                    type="number"
                    min="0.1"
                    step="any"
                    required
                    placeholder="e.g. 1000"
                    value={saleForm.quantityKg}
                    onChange={(e) => setSaleForm({ ...saleForm, quantityKg: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono focus:outline-none focus:border-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Dispatch / Sale Date *</label>
                  <input
                    type="date"
                    required
                    value={saleForm.soldDate}
                    onChange={(e) => setSaleForm({ ...saleForm, soldDate: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono focus:outline-none focus:border-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Buyer Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Elena Rostova"
                    value={saleForm.buyerName}
                    onChange={(e) => setSaleForm({ ...saleForm, buyerName: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Company</label>
                  <input
                    type="text"
                    placeholder="e.g. Nordic Botanicals GmbH"
                    value={saleForm.companyName}
                    onChange={(e) => setSaleForm({ ...saleForm, companyName: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Destination Country *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Germany"
                    value={saleForm.country}
                    onChange={(e) => setSaleForm({ ...saleForm, country: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Destination Port</label>
                  <input
                    type="text"
                    placeholder="e.g. Port of Hamburg"
                    value={saleForm.destinationPort}
                    onChange={(e) => setSaleForm({ ...saleForm, destinationPort: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Incoterms</label>
                  <select
                    value={saleForm.shippingTerms}
                    onChange={(e) => setSaleForm({ ...saleForm, shippingTerms: e.target.value as (typeof INCOTERMS)[number] })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-slate-800"
                  >
                    {INCOTERMS.map((term) => (
                      <option key={term} value={term}>
                        {term}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Batch Number</label>
                  <input
                    type="text"
                    placeholder="e.g. PE-MOR-2026-12"
                    value={saleForm.batchNumber}
                    onChange={(e) => setSaleForm({ ...saleForm, batchNumber: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono focus:outline-none focus:border-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Invoice / B/L Ref</label>
                  <input
                    type="text"
                    placeholder="e.g. INV-2026-084"
                    value={saleForm.invoiceRef}
                    onChange={(e) => setSaleForm({ ...saleForm, invoiceRef: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono focus:outline-none focus:border-slate-800"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Notes</label>
                  <input
                    type="text"
                    placeholder="Packaging details, CoA sent, container reference..."
                    value={saleForm.notes}
                    onChange={(e) => setSaleForm({ ...saleForm, notes: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-slate-800"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowLogForm(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingSale}
                  className="px-5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-bold rounded-xl transition"
                >
                  {isSavingSale ? "Saving..." : "Save Sold Shipment"}
                </button>
              </div>
            </form>
          )}

          {/* Product Breakdown */}
          {productTotals.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
              <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider">Volume Sold by Product</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {productTotals.map(([name, qty]) => {
                  const pct = totalSoldKg > 0 ? Math.round((qty / totalSoldKg) * 100) : 0;
                  return (
                    <div key={name} className="bg-slate-50 rounded-xl p-3 border border-slate-100 space-y-1.5">
                      <div className="flex justify-between items-baseline gap-2 text-xs">
                        <span className="font-bold text-slate-800 truncate">{name}</span>
                        <span className="font-mono font-bold text-slate-900 shrink-0">{qty.toLocaleString()} kg</span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                        <div className="h-full bg-amber-500 rounded-full" style={{ width: `${Math.max(4, pct)}%` }} />
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono">{pct}% of sold volume</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Sold Inventory Table */}
          {filteredSoldRecords.length === 0 ? (
            <div className="text-center py-16 bg-white rounded-2xl border border-slate-200 p-8 space-y-2">
              <PackageCheck className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-slate-600 text-sm font-bold">
                {soldRecords.length === 0 ? "No sold inventory logged yet." : "No records match your search."}
              </p>
              <p className="text-slate-400 text-xs">
                {soldRecords.length === 0
                  ? 'Click "Log Sold Shipment" above or convert an RFQ from the CRM Inquiries tab.'
                  : "Try clearing your search term."}
              </p>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="py-3 px-4">Date & Ref</th>
                      <th className="py-3 px-4">Product</th>
                      <th className="py-3 px-4">Buyer & Market</th>
                      <th className="py-3 px-4">Terms / Port</th>
                      <th className="py-3 px-4 text-right">Quantity</th>
                      <th className="py-3 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {filteredSoldRecords.map((rec) => (
                      <tr key={rec.id} className="hover:bg-slate-50/60 transition">
                        <td className="py-3.5 px-4 align-top whitespace-nowrap">
                          <div className="font-mono font-bold text-amber-700">{rec.id}</div>
                          <div className="text-[11px] font-mono text-slate-500">{rec.soldDate}</div>
                          {rec.invoiceRef && <div className="text-[10px] text-slate-400 font-mono">Inv: {rec.invoiceRef}</div>}
                          {rec.inquiryId && <div className="text-[10px] text-emerald-700 font-mono">From {rec.inquiryId}</div>}
                        </td>
                        <td className="py-3.5 px-4 align-top">
                          <div className="font-bold text-slate-900">{rec.productName}</div>
                          {rec.batchNumber && <div className="text-[10px] font-mono text-slate-500">Batch: {rec.batchNumber}</div>}
                          {rec.notes && <div className="text-[11px] text-slate-500 mt-0.5 max-w-[240px]">{rec.notes}</div>}
                        </td>
                        <td className="py-3.5 px-4 align-top">
                          <div className="font-bold text-slate-800">{rec.buyerName}</div>
                          <div className="text-[11px] text-slate-500">{rec.companyName}</div>
                          <div className="text-[11px] font-semibold text-slate-600">{rec.country}</div>
                        </td>
                        <td className="py-3.5 px-4 align-top">
                          <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono font-bold text-[10px]">
                            {rec.shippingTerms}
                          </span>
                          <div className="text-[11px] text-slate-500 mt-1">{rec.destinationPort || "Not Specified"}</div>
                        </td>
                        <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                          <div className="font-mono font-bold text-slate-900">{formatWeight(rec.quantityKg)}</div>
                        </td>
                        <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                          {confirmDeleteId === rec.id ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                onClick={() => handleDeleteSale(rec.id)}
                                className="px-2 py-1 bg-rose-600 text-white rounded-lg text-[10px] font-bold hover:bg-rose-700"
                              >
                                Delete
                              </button>
                              <button
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 bg-slate-100 text-slate-600 rounded-lg text-[10px] font-bold hover:bg-slate-200"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={() => setConfirmDeleteId(rec.id)}
                              title="Remove sold record"
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* ======================= CRM INQUIRIES SECTION ======================= */
        <>
          {inquiries.length === 0 ? (
            <div className="text-center py-16 bg-white rounded-2xl border border-slate-200 p-8">
              <p className="text-slate-400 text-xs">No export RFQs submitted yet.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="md:col-span-1 space-y-3 max-h-[560px] overflow-y-auto pr-1">
                {inquiries.map((inq) => (
                  <div
                    key={inq.id}
                    onClick={() => setSelectedInquiryId(inq.id)}
                    className={`p-4 rounded-xl border transition cursor-pointer text-left ${
                      selectedInquiry?.id === inq.id ? "bg-slate-100 border-slate-900" : "bg-white border-slate-200 hover:border-slate-300"
                    }`}
                  >
                    <div className="flex justify-between items-center text-[10px] text-slate-400 font-bold mb-1">
                      <span className="font-mono text-amber-600">{inq.id}</span>
                      <span>{new Date(inq.createdAt).toLocaleDateString()}</span>
                    </div>
                    <h4 className="font-bold text-xs text-slate-900">{inq.buyerName}</h4>
                    <p className="text-[10px] text-slate-500">
                      {inq.companyName} ({inq.country})
                    </p>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                          STATUS_BADGE_CLASSES[inq.status] || "bg-slate-100 text-slate-600 border-slate-200"
                        }`}
                      >
                        {inq.status || "Pending Review"}
                      </span>
                      <span className="font-mono text-xs font-bold text-slate-800">{inq.totalWeight} kg</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="md:col-span-2 bg-white rounded-2xl border border-slate-200 p-6 space-y-5">
                {selectedInquiry ? (
                  <>
                    <div className="border-b border-slate-100 pb-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div>
                        <div className="text-[10px] font-mono text-slate-400">TICKET: {selectedInquiry.id}</div>
                        <h3 className="font-serif text-2xl font-bold text-slate-900">{selectedInquiry.buyerName}</h3>
                        <p className="text-xs text-slate-500">
                          {selectedInquiry.companyName} • {selectedInquiry.country}
                        </p>
                      </div>
                      <div className="flex flex-col sm:items-end gap-2">
                        <select
                          value={selectedInquiry.status || "Pending Review"}
                          disabled={updatingStatusId === selectedInquiry.id}
                          onChange={(e) => handleUpdateInquiryStatus(selectedInquiry.id, e.target.value)}
                          className={`text-xs font-bold px-3 py-1.5 rounded-lg border focus:outline-none ${
                            STATUS_BADGE_CLASSES[selectedInquiry.status] || "bg-slate-50 text-slate-700 border-slate-200"
                          }`}
                        >
                          {INQUIRY_STATUSES.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                        {selectedInquiry.status !== "Converted to Sale" ? (
                          <button
                            onClick={() => handleConvertInquiryToSale(selectedInquiry.id)}
                            disabled={convertingId === selectedInquiry.id}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-[11px] font-bold rounded-lg transition"
                          >
                            {convertingId === selectedInquiry.id ? "Converting..." : "Mark as Sold"}
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <button
                            onClick={() => setSection("sold")}
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:underline"
                          >
                            View in Sold Inventory <ArrowRight className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="text-xs space-y-1.5 bg-slate-50 p-4 rounded-xl">
                      <div>
                        <strong>Email:</strong> {selectedInquiry.email}
                      </div>
                      <div>
                        <strong>WhatsApp:</strong> {selectedInquiry.whatsapp || "N/A"}
                      </div>
                      <div>
                        <strong>Terms:</strong> {selectedInquiry.shippingTerms || "TBD"} to{" "}
                        {selectedInquiry.destinationPort || "Not Specified"}
                      </div>
                      <div>
                        <strong>Total Weight:</strong> {formatWeight(selectedInquiry.totalWeight)}
                      </div>
                      {selectedInquiry.notes && (
                        <div>
                          <strong>Notes:</strong> {selectedInquiry.notes}
                        </div>
                      )}
                    </div>

                    <div>
                      <h4 className="text-xs font-bold text-slate-400 uppercase mb-2">Requested Inventory</h4>
                      <div className="bg-slate-50 rounded-xl p-4 text-xs space-y-1.5 font-mono">
                        {(Array.isArray(selectedInquiry.products) ? selectedInquiry.products : []).map((p) => (
                          <div key={`${p.productId}-${p.productName}`} className="flex justify-between">
                            <span>{p.productName}</span>
                            <strong>{Number(p.quantityKg).toLocaleString()} kg</strong>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="text-slate-400 text-xs">Select an inquiry to view details</p>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
