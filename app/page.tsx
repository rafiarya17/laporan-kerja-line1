"use client";
/* eslint-disable react-hooks/set-state-in-effect -- Restore the durable browser outbox after hydration and report storage failures. */

import { useState, useMemo, useEffect, useRef } from "react";
import { OperatorAccess } from "./OperatorAccess";
import {washingInternId, leaderInputAccountId, includeReporter, type OperatorActor} from "@/lib/operator-directory";
import Image from "next/image";
import MAPPING_FORM from "../constants/formMapping.json";

import { EARLY_PRODUCTION_MINUTES, initialForm, productionTimeError, resetForContext, submissionDateForConfirmation, validateSubmission } from "@/lib/lkh";
import type { Master, Submission, Receipt } from "@/lib/lkh";

const SNAPSHOT = MAPPING_FORM as Master;
const LEGACY_DRAFT = "berlindo-lkh-draft-v2";
const LEGACY_PENDING = "berlindo-lkh-pending-v2";
const LEGACY_RECEIPT = "berlindo-lkh-receipt-v2";

// HELPERS
// ============================================================
const toMinutes = (t: string): number | null => {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
};

const formatDuration = (start: string, end: string): string | null => {
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (s === null || e === null) return null;
  let diff = e - s;
  if (diff < 0) diff += 1440; // lewat tengah malam
  const hh = Math.floor(diff / 60);
  const mm = diff % 60;
  return `${hh}j ${mm}m`;
};

export default function LaporanKerjaForm() {
  return <OperatorAccess>{(actor,actions)=><ReportForm key={actor?.id||"legacy"} actor={actor} {...actions}/>}</OperatorAccess>;
}
function ReportForm({actor,finish,switchUser,refresh}:{actor:OperatorActor|null;finish:(message:string)=>void;switchUser:()=>Promise<void>;refresh:()=>Promise<void>}) {
  const isLeader = actor?.id === leaderInputAccountId;
  const isIntern = actor?.id === washingInternId;
  const reporter = isLeader || isIntern ? null : actor;
  const suffix=actor ? ":"+actor.id : "";
  const DRAFT_KEY=LEGACY_DRAFT+suffix, PENDING_KEY=LEGACY_PENDING+suffix, RECEIPT_KEY=LEGACY_RECEIPT+suffix;
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submissionSlow, setSubmissionSlow] = useState(false);
  const [lineSelected, setLineSelected] = useState<string>(actor?.lines[0]||"LINE_1");
  const [showHelpers, setShowHelpers] = useState(false);
  const [formData, setFormData] = useState(initialForm);
  const [toast, setToast] = useState<{ type: "success" | "error"; msg: string } | null>(null);

  const [mapping, setMapping] = useState<Master>(SNAPSHOT);
  const [connection, setConnection] = useState<{ready: boolean; mode: string; source: string}>({ready: false, mode: "unknown", source: "loading"});
  const [pending, setPending] = useState<Submission | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [draftAvailable, setDraftAvailable] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const inFlight = useRef(false);

  useEffect(()=>{
    if(!actor || isLeader || isSubmitting)return;
    let timer:number;
    const reset=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>{void switchUser();},5*60000);};
    const events=["pointerdown","keydown","input","scroll"];
    events.forEach(event=>window.addEventListener(event,reset,{passive:true}));
    reset();
    return ()=>{window.clearTimeout(timer);events.forEach(event=>window.removeEventListener(event,reset));};
  },[actor,isLeader,isSubmitting,switchUser]);

  const [masterAttempt, setMasterAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timer = window.setTimeout(() => controller.abort(), 25000);
    setConnection(previous => ({...previous, ready: false, source: "loading"}));
    fetch("/api/master", {cache: "no-store", signal: controller.signal}).then(r => r.json()).then(result => {
      if (!active) return;
      if (!result.mapping || !Object.keys(result.mapping).length) throw Error();
      setMapping(result.mapping);
      if (result.source === "sql-preview") setLineSelected(current => Object.hasOwn(result.mapping, current) ? current : "LINE_99");
      setConnection({ready: result.ready === true, mode: result.mode, source: result.source});
    }).catch(() => {
      if (active) setConnection(previous => ({...previous, ready: false, source: "offline"}));
    }).finally(() => window.clearTimeout(timer));
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, [masterAttempt]);

  useEffect(() => {
    try {
      // Keep the original report ID across rollout and rollback on this device.
      const handoff=sessionStorage.getItem("lkh-pending-owner");
      const alternate=actor ? LEGACY_PENDING : handoff ? LEGACY_PENDING+":"+handoff : "";
      if(alternate && !localStorage.getItem(PENDING_KEY)){
        const old=localStorage.getItem(alternate);
        if(old){
          const saved=JSON.parse(old) as Submission;
          if(!actor || saved.form?.operator[0]===actor.name || (saved.form?.operator[0]==="__other_option__" && saved.form.operatorLainnya.split(",")[0].trim()===actor.name)){
            localStorage.setItem(PENDING_KEY,old);localStorage.removeItem(alternate);
          }
        }
      }
      const savedPending = localStorage.getItem(PENDING_KEY);
      if (savedPending) {
        const p = JSON.parse(savedPending) as Submission;
        if (!p.id || !p.form || (!Object.hasOwn(SNAPSHOT, p.line) && !["LINE_99", "LINE_PENCUCIAN"].includes(p.line))) throw Error();
        setPending(p); setLineSelected(p.line); setFormData(p.form);
      }
      setDraftAvailable(Boolean(localStorage.getItem(DRAFT_KEY)));
      const last = localStorage.getItem(RECEIPT_KEY);
      if (last) setReceipt(JSON.parse(last));
    } catch { setStorageAvailable(false); }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated || pending) return;
    try {
      if (formData.tanggal || formData.mesin || formData.operator.length) localStorage.setItem(DRAFT_KEY, JSON.stringify({line: lineSelected, form: formData}));
    } catch { setStorageAvailable(false); }
  }, [formData, lineSelected, hydrated, pending]);

  const restoreDraft = () => {
    try {
      const draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
      if (draft && mapping[draft.line] && draft.form) { setLineSelected(draft.line); setFormData({...initialForm, ...draft.form}); }
      setDraftAvailable(false);
    } catch { setToast({type: "error", msg: "Draft tidak dapat dibuka. Periksa penyimpanan browser."}); }
  };

  // --- Config aktif ---
  const currentConfig = mapping[lineSelected];
  const listMesin = useMemo(
    () => Object.keys(currentConfig?.mesin_part_mapping || {}),
    [currentConfig]
  );
  const listOperator = [...(currentConfig?.operators || [])].sort((a, b) =>
    Number(a === "__other_option__") - Number(b === "__other_option__") || a.localeCompare(b, "id", { sensitivity: "base", numeric: true })
  );
  const actorManual=!!actor && !listOperator.includes(actor.name);
  const selectedMesinData = currentConfig?.mesin_part_mapping?.[formData.mesin];
  const listPart = [...(selectedMesinData?.options || [])].sort((a, b) => a.localeCompare(b, "id", { sensitivity: "base", numeric: true }));

  // --- Flag Line 8 & percabangan aktivitas ---
  const isLine8 = lineSelected === "LINE_8";
  const isPencucian = lineSelected === "LINE_PENCUCIAN";
  const showProduction = !isLine8 || formData.jenisAktivitas === "PRODUKSI";
  const showDandori = isLine8 && formData.jenisAktivitas === "DANDORI";

  // --- Durasi (live) ---
  const processTimeWarning = showProduction && formData.tanggal && formData.shift && formData.jamMulaiProses && formData.jamSelesaiProses
    ? productionTimeError(formData)
    : null;
  const durasiProses = formatDuration(formData.jamMulaiProses, formData.jamSelesaiProses);
  const durasiKendala = formatDuration(formData.jamMulaiKendala, formData.jamSelesaiKendala);

  const kendala4MOptions = isLine8
    ? ["MANUSIA", "MESIN", "MATERIAL", "METODE", "DANDORY"]
    : ["MANUSIA", "MESIN", "MATERIAL", "METODE"];

  // --- Handlers ---
  const handleLineChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setLineSelected(e.target.value);
    setFormData((prev) => resetForContext(prev));
    setDraftAvailable(false);
  };

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>
  ) => {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: value,
      ...(name === "mesin" ? { ...resetForContext(prev), mesin: value, operator: prev.operator, operatorLainnya: prev.operatorLainnya } : {}),
      ...(!isPencucian && ["qtyRepair", "qtyReject"].includes(name) && Number(value) > 0 ? { kendala: "Ada" } : {}),
    }));
  };

  const setField = (name: string, value: string) =>
    setFormData((prev) => ({ ...prev, [name]: value }));

  const handleOperatorToggle = (op: string) => {
    setFormData((prev) => {
      const ops = prev.operator;
      return ops.includes(op)
        ? { ...prev, operator: ops.filter((o) => o !== op) }
        : { ...prev, operator: [...ops, op] };
    });
  };

  // ============================================================
  // SUBMIT
  // ============================================================
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current || (!connection.ready && !pending) || !storageAvailable) return;
    const payload: Submission = pending || {id: (lineSelected === "LINE_99" ? "LKH99-" : "LKH-") + crypto.randomUUID(), line: lineSelected, form: isIntern ? {...formData,operator:["__other_option__"],operatorLainnya:formData.operatorLainnya.trim()} : reporter ? includeReporter(formData,reporter.name,listOperator,lineSelected) : formData};
    const now = Date.now();
    const errors = pending ? [] : validateSubmission(payload, mapping, now, EARLY_PRODUCTION_MINUTES);
    if (errors.length) { setToast({type: "error", msg: errors.join(" ")}); window.scrollTo({top: 0, behavior: "smooth"}); return; }
    if (!pending) {
      const submissionDate = submissionDateForConfirmation(payload.form, now);
      if (submissionDate) {
        const displayDate = (date: string) => date.split("-").reverse().join("/");
        const message = `Tanggal produksi ${displayDate(payload.form.tanggal)} (Shift ${payload.form.shift}), tanggal kirim ${displayDate(submissionDate)} WIB.\n\nLanjut kirim dengan tanggal produksi ini? Pilih Batal untuk memeriksa kembali.`;
        if (!window.confirm(message)) return;
      }
    }
    try { localStorage.setItem(PENDING_KEY, JSON.stringify(payload)); if(actor)sessionStorage.setItem("lkh-pending-owner",actor.id); }
    catch { setStorageAvailable(false); setToast({type: "error", msg: "Aktifkan penyimpanan browser sebelum mengirim agar ID laporan aman saat koneksi terputus."}); return; }
    inFlight.current = true;
    setSubmissionSlow(false);
    setIsSubmitting(true);
    setPending(payload);
    setToast(null);
    const slowTimer = window.setTimeout(() => setSubmissionSlow(true), 10000);
    try {
      const response = await fetch("/api/submissions", { method: "POST", headers: {"Content-Type": "application/json", "X-LKH-Retry": pending ? "1" : "0", ...(actor?{"X-LKH-Actor":actor.id}:{})}, body: JSON.stringify(payload), signal: AbortSignal.timeout(80000) });
      const result = await response.json().catch(() => { throw Error("Balasan penerima belum terbaca. Simpan ID laporan ini dan coba kirim ulang dengan ID yang sama."); });
      if (!response.ok || result.ok !== true || result.receipt?.id !== payload.id) {
        if(response.status===401){await refresh();return;}
        if (result.clearPending === true) { localStorage.removeItem(PENDING_KEY); setPending(null); }
        throw Error(result.error || "Penerimaan belum dapat dikonfirmasi.");
      }
      // Persist the receipt before clearing the pending ID or the input.
      localStorage.setItem(RECEIPT_KEY, JSON.stringify(result.receipt));
      localStorage.removeItem(PENDING_KEY); localStorage.removeItem(DRAFT_KEY);
      sessionStorage.removeItem("lkh-pending-owner");
      if(actor && !isLeader){finish("Laporan "+payload.id+" tersimpan. Sesi "+actor.name+" selesai.");return;}
      setReceipt(result.receipt); setPending(null); setFormData(initialForm); setDraftAvailable(false);
      setToast({type: "success", msg: result.receipt.state === "SQL_SAVED" && result.receipt.mode === "test" ? "Data uji tersimpan di SQL. Uji ini belum meneruskan laporan ke leader atau TF Slip." : payload.line === "LINE_99" && result.receipt.awaitingLeader ? "Laporan uji tersimpan di Web App dan menunggu pemeriksaan leader Line 99." : result.receipt.awaitingLeader ? "Laporan produksi tersimpan dan menunggu persetujuan leader sebelum masuk TF Slip." : result.receipt.state === "SQL_SAVED" && payload.line === "LINE_99" ? "Laporan uji tersimpan dan akan muncul di antrean verifikasi Line 99." : result.receipt.state === "SQL_SAVED" ? "Laporan tersimpan di database SQL. Penerusan ke sistem leader dan TF Slip berjalan otomatis. Tidak perlu kirim ulang." : result.receipt.mode === "test" ? "Data uji tersimpan di tempat pengujian." : payload.line === "LINE_99" ? "Laporan uji tersimpan. Tunggu muncul di dashboard leader, lalu revisi atau setujui sebelum terbit di TF Slip." : "Laporan tersimpan dan masuk antrean. Belum berarti terbit di TF Slip."});
      window.scrollTo({top: 0, behavior: "smooth"});
    } catch (error) {
      const networkError = error instanceof Error && ["TimeoutError", "AbortError", "TypeError"].includes(error.name);
      setToast({type: "error", msg: networkError ? "Koneksi atau waktu tunggu terputus. Laporan mungkin masih diproses. Coba kirim ulang dengan ID yang sama." : error instanceof Error ? error.message : "Belum ada konfirmasi. Coba ulang dengan ID laporan yang sama."});
    } finally {
      window.clearTimeout(slowTimer);
      inFlight.current = false;
      setIsSubmitting(false);
      setSubmissionSlow(false);
    }
  };

  // --- Progress step ---
  const step1Done = !!(formData.tanggal && formData.shift && formData.mesin && (isIntern ? formData.operatorLainnya.trim() : reporter || formData.operator.length));
  const step2Done = isLine8 ? !!(formData.part && formData.jenisAktivitas) : !!formData.part;
  const step3Done = showDandori
    ? !!(formData.tanggalMulaiDandori && formData.jamMulaiDandori && formData.tanggalSelesaiDandori &&
        formData.jamSelesaiDandori && formData.tahapDandori && formData.hasilDandori && formData.catatanDandori)
    : !!(formData.jamMulaiProses && formData.jamSelesaiProses && formData.qtyOk !== "" &&
        formData.lembur && formData.kendala);

  // Label & helper qty menyesuaikan Line 8
  const qtyFields = [
    {
      name: "qtyOk",
      label: isLine8 ? "Qty OK (Batang)" : "Qty OK",
      value: formData.qtyOk,
      color: "green",
      helper: isLine8 ? "Satuan: Batang" : null,
    },
    {
      name: "qtyRepair",
      label: isLine8 ? "Repair (mm)" : "Repair",
      value: formData.qtyRepair,
      color: "orange",
      helper: isLine8 ? "Satuan: mm (ukur dengan meteran)" : null,
    },
    {
      name: "qtyReject",
      label: isLine8 ? "Reject (mm)" : "Reject",
      value: formData.qtyReject,
      color: "red",
      helper: isLine8 ? "Satuan: mm (ukur dengan meteran)" : null,
    },
  ] as const;

  const colorMap: Record<string, string> = {
    green: "text-green-700 focus:ring-green-500 bg-green-50",
    orange: "text-orange-800 focus:ring-orange-500 bg-orange-50",
    red: "text-red-700 focus:ring-red-500 bg-red-50",
  };

  return (
    <div className="lkh-report min-h-screen bg-slate-100 font-sans pb-52 sm:pb-36">
      {actor && <div className="sticky top-0 z-50 border-b border-slate-300 bg-white shadow-sm"><div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-2 text-slate-900"><div><p className="text-sm text-slate-600">{isLeader ? "Penginput aktif" : "Pelapor aktif"} · {lineSelected.replace("_"," ")}</p><strong>{actor.name}</strong></div><button type="button" disabled={isSubmitting} onClick={switchUser} className="min-h-12 rounded-xl border border-slate-400 px-4 font-semibold">Ganti operator</button></div></div>}
      {/* HEADER */}
      <header className="bg-blue-950 text-white">
        <div className="mx-auto max-w-4xl px-4 py-5 sm:py-7">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <div className="shrink-0 rounded-lg bg-white px-3 py-2">
              <Image width={240} height={64} unoptimized src="/logo-berlindo.png"
                alt="Berlindo Mitra Utama" className="h-7 w-auto object-contain sm:h-9"
                onError={(e) => (e.currentTarget.style.display = "none")} />
            </div>
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Laporan Harian Kerja</h1>
          </div>
          <ol aria-label="Progres pengisian" className="mt-5 flex flex-wrap gap-x-5 gap-y-2 border-t border-blue-700 pt-3">
            {[
              { label: "Informasi dasar", done: step1Done },
              { label: "Part", done: step2Done },
              { label: "Hasil", done: step3Done },
            ].map((step, i) => (
              <li key={step.label} className="flex items-center gap-2 text-sm font-semibold">
                <span className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${step.done ? "bg-green-200 text-green-950" : "border border-blue-300 text-white"}`}>
                  {step.done ? "✓" : i + 1}
                </span>
                {step.label}{step.done && <span className="sr-only"> selesai</span>}
              </li>
            ))}
          </ol>
        </div>
      </header>
      <div className="mx-auto max-w-4xl px-4 pt-5">
      {/* TOAST */}
      {toast && (
        <div className="relative z-[60] mx-auto pt-4 w-[92%] max-w-4xl">
          <div role="status" aria-live="polite"
            className={`rounded-xl px-4 py-3 shadow-lg border text-sm font-semibold ${
              toast.type === "success"
                ? "bg-green-600 text-white border-green-700"
                : "bg-red-600 text-white border-red-700"
            }`}
          >
            {toast.msg}
          </div>
        </div>
      )}


        {connection.ready && connection.mode==="production" && ["live","sql-master"].includes(connection.source) && storageAvailable && !pending && !receipt && !draftAvailable
          ? <p role="status" className="mb-3 flex items-center gap-2 text-sm font-semibold text-green-800"><span aria-hidden="true" className="h-2 w-2 rounded-full bg-green-600" />Master terhubung</p>
          : <div className="bg-white border border-blue-200 rounded-2xl p-4 mb-5 text-slate-800 space-y-3" role="status">
          <p className="font-bold">{connection.mode === "test" ? "Versi pengujian • tidak masuk TF Slip produksi" : connection.mode === "production" ? "Laporan operasional" : "Form laporan kerja"}</p>
          <p className="text-sm">{connection.ready ? "Master terhubung. Pengiriman menunggu konfirmasi penyimpanan." : connection.source === "loading" ? "Memeriksa koneksi penerima…" : "Penerima belum siap. Kamu bisa mencoba isian; pengiriman dinonaktifkan."}</p>
          {!["live", "sql-master", "sql-preview"].includes(connection.source) && <p className="text-sm text-amber-800">Dropdown menggunakan salinan master. Sinkronisasi langsung tersedia setelah penerima dihubungkan.</p>}
          {!storageAvailable && <p className="text-sm text-red-700">Penyimpanan browser tidak tersedia. Aktifkan sebelum mengirim laporan.</p>}
          {draftAvailable && !pending && <button type="button" onClick={restoreDraft} className="font-bold text-blue-800 underline">Pulihkan draft sebelumnya</button>}
          {pending && <p className="text-sm text-amber-900 break-all">ID laporan: <strong>{pending.id}</strong>. {isSubmitting ? "Sedang menunggu konfirmasi penyimpanan." : "Gunakan Coba Kirim Ulang untuk melanjutkan dengan ID yang sama."}</p>}
          {receipt && <p className="text-sm break-all">{pending && pending.id !== receipt.id ? "Bukti laporan sebelumnya (bukan laporan yang sedang menunggu): " : "Bukti penerimaan terakhir: "}<strong>{receipt.id}</strong> — {receipt.state === "SQL_SAVED" && receipt.mode === "test" ? "DATA UJI TERSIMPAN DI SQL" : receipt.awaitingLeader ? "TERSIMPAN — MENUNGGU VERIFIKASI LEADER" : receipt.state === "SQL_SAVED" && receipt.id.startsWith("LKH99-") ? "UJI TERSIMPAN — BELUM TERBIT TF SLIP" : receipt.state === "SQL_SAVED" ? "TERSIMPAN DI SQL — PENERUSAN OTOMATIS, BELUM KONFIRMASI TF SLIP" : receipt.state === "TEST_SAVED" ? "DATA UJI TERSIMPAN" : receipt.id.startsWith("LKH99-") ? "UJI TERSIMPAN / ANTREAN VERIFIKASI LEADER, BELUM TERBIT TF SLIP" : "TERSIMPAN / MASUK ANTREAN, BELUM KONFIRMASI TF SLIP"}</p>}
        </div>}
        {lineSelected === "LINE_99" && <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 mb-6 text-amber-950" role="note">
          <p className="font-bold">{connection.source === "sql-preview" ? "Line 99 — Uji penerimaan SQL" : "Line 99 — Pengujian alur lengkap"}</p>
          <p className="text-sm mt-2">{connection.source === "sql-preview" ? "Data uji berhenti di SQL; belum diteruskan ke leader atau TF Slip." : "Gunakan mesin dummy dan part BODY_DUMMY-*. Laporan diteruskan ke dashboard leader untuk diperiksa, direvisi, atau disetujui. Hasil persetujuan tersedia di Pemeriksaan Web dengan penanda Uji, terpisah dari TF Slip produksi."}</p>
          <p className="text-sm mt-2">Satu laporan boleh memilih operator dan helper. Untuk dua laporan terpisah pada part–mesin yang sama, kirim masing-masing sekali.</p>
        </div>}
        <form onSubmit={handleSubmit} className="space-y-6">
          <fieldset disabled={isSubmitting || !!pending} className="space-y-6 disabled:opacity-70">
          {/* SECTION 1 */}
          <div className="bg-white rounded-2xl shadow-md border border-slate-200 p-4 sm:p-6 md:p-8">
            <h2 className="text-lg font-bold text-gray-800 mb-6 flex items-center gap-3 border-b pb-3">
              <span className="bg-blue-100 text-blue-800 w-8 h-8 rounded-full flex items-center justify-center text-sm shadow-sm">1</span>
              Informasi Dasar
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* LINE */}
              <div className="space-y-2 md:col-span-2">
                <label className="text-sm font-semibold text-gray-700">
                  Pilih Line Produksi <span className="text-red-500">*</span>
                </label>
                <select
                  aria-label="Line produksi" value={lineSelected}
                  onChange={handleLineChange}
                  className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-blue-50 text-blue-900 font-bold shadow-sm"
                >
                  {Object.keys(mapping).filter(l=>!isIntern || l==="LINE_PENCUCIAN").map((l) => (
                    <option key={l} value={l}>{l === "LINE_99" ? "LINE 99 — Uji" : l === "LINE_PENCUCIAN" ? "Line Pencucian" : l.replace("_", " ")}</option>
                  ))}
                </select>
              </div>

              {/* TANGGAL */}
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">
                  Tanggal Laporan <span className="text-red-500">*</span>
                </label>
                <input type="date" name="tanggal" required value={formData.tanggal} onChange={handleChange} aria-label="Tanggal laporan"
                  className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-orange-500 focus:border-orange-500 outline-none bg-white text-gray-900 shadow-sm" />
              </div>

              {/* SHIFT */}
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Shift <span className="text-red-500">*</span></label>
                <div className="grid grid-cols-2 gap-3">
                  {["1", "2"].map((s) => (
                    <label key={s} className="relative cursor-pointer">
                      <input type="radio" name="shift" value={s} required onChange={handleChange} checked={formData.shift === s} className="peer sr-only" />
                      <div className="p-3 border border-gray-300 bg-white text-gray-800 rounded-xl text-center peer-checked:bg-orange-500 peer-checked:text-white peer-checked:border-orange-500 hover:border-orange-300 transition-all font-semibold shadow-sm">
                        Shift {s}
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              {/* MESIN */}
              <div className="space-y-2 md:col-span-2 mt-2">
                <label className="text-sm font-semibold text-gray-700">Pilih Mesin <span className="text-red-500">*</span></label>
                {listMesin.length > 0 ? (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {listMesin.map((m) => (
                      <label key={m} className="relative cursor-pointer">
                        <input type="radio" name="mesin" value={m} required onChange={handleChange} checked={formData.mesin === m} className="peer sr-only" />
                        <div className="p-3 border border-gray-300 bg-white text-gray-800 rounded-xl text-center text-xs md:text-sm peer-checked:bg-orange-500 peer-checked:text-white peer-checked:border-orange-500 hover:border-orange-300 transition-all font-semibold flex items-center justify-center h-full shadow-sm min-h-[3rem]">
                          {m}
                        </div>
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-gray-500 italic">Mesin belum tersedia untuk Line ini.</p>
                )}
              </div>

              {/* OPERATOR */}
              {isIntern ? <label className="block md:col-span-2 text-sm font-semibold text-gray-700">Nama petugas PKL *
                <input name="operatorLainnya" type="text" required maxLength={100} value={formData.operatorLainnya} onChange={handleChange} className="mt-2 w-full rounded-xl border border-slate-300 bg-white p-3 text-gray-900" />
              </label> : (
              <div className="space-y-2 md:col-span-2 mt-2">
                {reporter && <label className="flex min-h-12 items-center gap-3 font-semibold text-gray-800">
                  <input type="checkbox" checked={showHelpers || formData.operator.length > 0}
                    onChange={event => {
                      setShowHelpers(event.target.checked);
                      if (!event.target.checked) setFormData(prev => ({...prev, operator: [], operatorLainnya: ""}));
                    }} /> Ada helper
                </label>}
                {(!reporter || showHelpers || formData.operator.length > 0) && <>
                <div className="flex items-center justify-between">
                  <label className="text-sm font-semibold text-gray-700">{reporter ? "Helper / operator tambahan (opsional)" : "Nama Operator *"}</label>
                  {formData.operator.length > 0 && (
                    <span className="text-xs font-semibold text-blue-700 bg-blue-50 px-2.5 py-1 rounded-full">
                      {formData.operator.length} dipilih
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {listOperator.filter(op=>!reporter || (op!==reporter.name && !(actorManual && !isPencucian && op==="__other_option__"))).map((op) => (
                    <label key={op} className="relative cursor-pointer">
                      <input type="checkbox" name="operator" value={op} onChange={() => handleOperatorToggle(op)} checked={formData.operator.includes(op)} className="peer sr-only" />
                      <div className="p-3 border border-gray-300 bg-white text-gray-800 rounded-xl text-center text-sm peer-checked:bg-blue-50 peer-checked:text-blue-800 peer-checked:border-blue-500 hover:border-blue-300 transition-all font-semibold shadow-sm min-h-[3rem] flex items-center justify-center">
                        {op === "__other_option__" ? "Lainnya" : op}
                      </div>
                    </label>
                  ))}
                </div>
                <div className={`grid transition-[grid-template-rows] duration-300 ${formData.operator.includes("__other_option__") ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
                  <div className="overflow-hidden">
                    <input type="text" name="operatorLainnya" placeholder={isPencucian ? "Ketik nama operator, pisahkan dengan koma" : "Ketik nama operator manual..."} maxLength={isPencucian ? 3000 : 100} aria-label="Nama operator lainnya"
                      required={formData.operator.includes("__other_option__")} value={formData.operatorLainnya} onChange={handleChange}
                      className="w-full mt-3 border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-white text-gray-900 shadow-sm" />
                  </div>
                </div>
                </>}
              </div>)}
            </div>
          </div>

          {/* SECTION 2: PART */}
          <div className={`grid transition-[grid-template-rows] duration-500 ease-in-out ${formData.mesin ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
            <div className="overflow-hidden">
              <div className="bg-white rounded-2xl shadow-md border border-slate-200 p-4 sm:p-6 md:p-8 mt-2">
                <h2 className="text-lg font-bold text-gray-800 mb-4 flex items-center gap-3 border-b pb-3">
                  <span className="bg-blue-100 text-blue-800 w-8 h-8 rounded-full flex items-center justify-center text-sm shadow-sm">2</span>
                  Detail Part <span className="text-orange-600 ml-1">({formData.mesin})</span>
                </h2>

                {listPart.length > 0 ? (
                  <div className="flex flex-col gap-3">
                    {listPart.map((partName) => (
                      <label key={partName} className="relative cursor-pointer group">
                        <input type="radio" name="part" value={partName} required onChange={handleChange} checked={formData.part === partName} className="peer sr-only" />
                        <div className="p-4 border-2 border-gray-200 bg-white rounded-xl peer-checked:border-orange-500 peer-checked:bg-orange-50 hover:border-orange-300 transition-all flex items-center justify-between shadow-sm">
                          <span className="font-semibold text-gray-800 peer-checked:text-orange-800">{partName}</span>
                          <div className="w-5 h-5 rounded-full border-2 border-gray-300 peer-checked:border-orange-600 flex items-center justify-center transition-all bg-white shrink-0 ml-3">
                            <div className={`w-2 h-2 rounded-full bg-orange-600 transition-opacity ${formData.part === partName ? "opacity-100" : "opacity-0"}`}></div>
                          </div>
                        </div>
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-gray-500 italic mt-2">Daftar Part belum tersedia untuk mesin ini.</p>
                )}
              </div>
            </div>
          </div>

          {/* SECTION LINE 8: JENIS AKTIVITAS */}
          {isLine8 && (
            <div className={`grid transition-[grid-template-rows] duration-500 ease-in-out ${formData.part ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
              <div className="overflow-hidden">
                <div className="bg-indigo-50 rounded-2xl shadow-md border border-indigo-200 p-6 md:p-8 mt-2">
                  <h2 className="text-lg font-bold text-indigo-900 mb-2 flex items-center gap-3">
                    <span className="bg-indigo-600 text-white w-8 h-8 rounded-full flex items-center justify-center text-sm shadow-sm">★</span>
                    Jenis Aktivitas <span className="text-red-500">*</span>
                  </h2>
                  <p className="text-xs text-indigo-700 mb-4">
                    Pilih satu aktivitas per laporan. Jika dalam satu shift ada dandori & produksi, buat dua laporan dengan waktu tidak tumpang tindih.
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    {["PRODUKSI", "DANDORI"].map((j) => (
                      <label key={j} className="relative cursor-pointer">
                        <input type="radio" name="jenisAktivitas" value={j} required={isLine8} onChange={(e) => setFormData(prev => ({...resetForContext(prev), mesin: prev.mesin, part: prev.part, operator: prev.operator, operatorLainnya: prev.operatorLainnya, jenisAktivitas: e.target.value}))} checked={formData.jenisAktivitas === j} className="peer sr-only" />
                        <div className="p-4 border-2 border-indigo-200 bg-white text-indigo-900 rounded-xl text-center peer-checked:bg-indigo-600 peer-checked:text-white peer-checked:border-indigo-600 hover:border-indigo-400 transition-all font-bold shadow-sm">
                          {j}
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* SECTION 3: HASIL PRODUKSI (Line 1-7 selalu; Line 8 hanya jika PRODUKSI) */}
          {showProduction && (!isLine8 || formData.jenisAktivitas === "PRODUKSI") && (
            <div className="bg-white rounded-2xl shadow-md border border-slate-200 p-4 sm:p-6 md:p-8">
              <h2 className="text-lg font-bold text-gray-800 mb-6 flex items-center gap-3 border-b pb-3">
                <span className="bg-blue-100 text-blue-800 w-8 h-8 rounded-full flex items-center justify-center text-sm shadow-sm">3</span>
                Hasil Produksi
              </h2>
              <p className="text-sm text-slate-600 mb-4">Tanggal laporan mengikuti tanggal mulai shift. Untuk shift 2, jam setelah tengah malam dihitung pada hari berikutnya. Laporan produksi bisa dikirim mulai 15 menit sebelum jam selesai proses. Isi hanya jumlah final. Jika jumlah masih berubah, tunggu sampai pekerjaan selesai.</p>

              <div className="grid grid-cols-2 gap-6 mb-4">
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-gray-700">Jam Mulai <span className="text-red-500">*</span></label>
                  <input type="time" name="jamMulaiProses" aria-label="Jam mulai proses" aria-invalid={!!processTimeWarning} aria-describedby={processTimeWarning ? "process-time-warning" : undefined} required={showProduction} value={formData.jamMulaiProses} onChange={handleChange}
                    className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-white text-gray-900 shadow-sm" />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-gray-700">Jam Selesai <span className="text-red-500">*</span></label>
                  <input type="time" name="jamSelesaiProses" aria-label="Jam selesai proses" aria-invalid={!!processTimeWarning} aria-describedby={processTimeWarning ? "process-time-warning" : undefined} required={showProduction} value={formData.jamSelesaiProses} onChange={handleChange}
                    className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-white text-gray-900 shadow-sm" />
                </div>
              </div>
              {processTimeWarning && (
                <p id="process-time-warning" role="alert" className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-red-800">
                  {processTimeWarning}
                </p>
              )}
              {!processTimeWarning && durasiProses && (
                <p className="text-xs font-semibold text-blue-700 bg-blue-50 inline-block px-3 py-1 rounded-full mb-6">
                  ⏱️ Durasi proses: {durasiProses}
                </p>
              )}

              <div className="grid grid-cols-3 gap-4 mb-2">
                {qtyFields.map((f) => (
                  <div key={f.name} className="space-y-1">
                    <label className="text-sm font-semibold text-gray-700">{f.label} <span className="text-red-500">*</span></label>
                    <input
                      type="number"
                      inputMode={isLine8 ? "decimal" : "numeric"}
                      step={isLine8 ? "any" : undefined}
                      min="0"
                      aria-label={f.label} name={f.name}
                      required={showProduction}
                      value={f.value}
                      onChange={handleChange}
                      className={`w-full border-gray-300 border p-3 rounded-xl text-center text-lg font-bold outline-none focus:ring-2 shadow-sm ${colorMap[f.color]}`}
                    />
                    {f.helper && <p className="text-[10px] text-gray-500 italic text-center leading-tight">{f.helper}</p>}
                    {!isPencucian && (f.name === "qtyRepair" || f.name === "qtyReject") && (
                      <p className="text-[10px] md:text-xs text-red-500 italic text-center leading-tight">
                        *Apabila ada, pilih opsi &quot;Ada Kendala&quot;
                      </p>
                    )}
                  </div>
                ))}
              </div>

              {/* JUMLAH SAMBUNGAN (opsional) */}
              {(isLine8 || isPencucian) && (
                <div className="space-y-2 mt-4 mb-2">
                  <label className="text-sm font-semibold text-gray-700">Jumlah Sambungan</label>
                  <div className="flex flex-wrap gap-2">
                    {["0", "1", "2", "3", "__other_option__"].map((v) => (
                      <button
                        type="button"
                        key={v}
                        onClick={() => setField("jumlahSambungan", formData.jumlahSambungan === v ? "" : v)}
                        className={`px-4 py-2 rounded-xl border text-sm font-semibold transition-all shadow-sm ${
                          formData.jumlahSambungan === v
                            ? "bg-blue-800 text-white border-blue-800"
                            : "bg-white text-gray-800 border-gray-300 hover:border-blue-300"
                        }`}
                      >
                        {v === "__other_option__" ? "Lainnya" : v}
                      </button>
                    ))}
                  </div>
                  {formData.jumlahSambungan === "__other_option__" && (
                    <input type="text" name="jumlahSambunganLainnya" placeholder="Jumlah sambungan..." value={formData.jumlahSambunganLainnya} onChange={handleChange}
                      className="w-full mt-2 border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-white text-gray-900 shadow-sm" />
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 mt-2 border-t border-gray-100">
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-gray-700">Apakah ada lembur? <span className="text-red-500">*</span></label>
                  <div className="flex gap-3">
                    {["Yes", "No"].map((opt) => (
                      <label key={opt} className="relative cursor-pointer flex-1">
                        <input type="radio" name="lembur" value={opt} required={showProduction} onChange={handleChange} checked={formData.lembur === opt} className="peer sr-only" />
                        <div className="p-3 border border-gray-300 bg-white text-gray-800 rounded-xl text-center peer-checked:bg-blue-800 peer-checked:text-white peer-checked:border-blue-800 transition-all font-semibold shadow-sm">
                          {opt}
                        </div>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-semibold text-gray-700">Status Kendala <span className="text-red-500">*</span></label>
                  <div className="flex gap-3">
                    <label className="relative cursor-pointer flex-1">
                      <input type="radio" name="kendala" value="Tidak" required={showProduction} onChange={handleChange} checked={formData.kendala === "Tidak"} className="peer sr-only" />
                      <div className="p-3 border border-gray-300 bg-white text-gray-800 rounded-xl text-center peer-checked:bg-green-600 peer-checked:border-green-600 peer-checked:text-white transition-all font-semibold shadow-sm">
                        Aman
                      </div>
                    </label>
                    <label className="relative cursor-pointer flex-1">
                      <input type="radio" name="kendala" value="Ada" required={showProduction} onChange={handleChange} checked={formData.kendala === "Ada"} className="peer sr-only" />
                      <div className="p-3 border border-gray-300 bg-white text-gray-800 rounded-xl text-center peer-checked:bg-red-600 peer-checked:border-red-600 peer-checked:text-white transition-all font-semibold shadow-sm">
                        Ada Kendala
                      </div>
                    </label>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* SECTION 4: DETAIL KENDALA */}
          {showProduction && (
            <div className={`grid transition-[grid-template-rows] duration-500 ease-in-out ${formData.kendala === "Ada" ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
              <div className="overflow-hidden">
                <div className="bg-red-50 rounded-2xl shadow-md border border-red-200 p-6 md:p-8 mt-2">
                  <h2 className="text-lg font-bold text-red-800 mb-6 flex items-center gap-3 border-b border-red-200 pb-3">
                    <span className="bg-red-600 text-white w-8 h-8 rounded-full flex items-center justify-center text-sm shadow-sm">!</span>
                    Detail Kendala
                  </h2>

                  <div className="space-y-5">
                    <div className="space-y-2">
                      <label className="text-sm font-semibold text-gray-800">Kendala 4M <span className="text-red-500">*</span></label>
                      <select name="kendala4M" required={formData.kendala === "Ada"} value={formData.kendala4M} onChange={handleChange}
                        className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-red-500 outline-none bg-white text-gray-900 shadow-sm">
                        <option value="" disabled>-- Pilih Klasifikasi --</option>
                        {kendala4MOptions.map((opt, i) => (
                          <option key={opt} value={opt}>{i + 1}. {opt}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-semibold text-gray-800">Permasalahan <span className="text-red-500">*</span></label>
                      <textarea name="permasalahan" rows={2} required={formData.kendala === "Ada"} value={formData.permasalahan} onChange={handleChange}
                        placeholder="Deskripsikan masalah yang terjadi..." className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-red-500 outline-none bg-white text-gray-900 placeholder-gray-400 shadow-sm" />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-semibold text-gray-800">Tindakan <span className="text-red-500">*</span></label>
                      <textarea name="tindakan" rows={2} required={formData.kendala === "Ada"} value={formData.tindakan} onChange={handleChange}
                        placeholder="Langkah perbaikan yang dilakukan..." className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-red-500 outline-none bg-white text-gray-900 placeholder-gray-400 shadow-sm" />
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                      <div className="space-y-2">
                        <label className="text-sm font-semibold text-gray-800">PIC <span className="text-red-500">*</span></label>
                        <input type="text" name="pic" required={formData.kendala === "Ada"} value={formData.pic} onChange={handleChange}
                          placeholder="Nama PIC..." className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-red-500 outline-none bg-white text-gray-900 shadow-sm" />
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-semibold text-gray-800">Mulai Kendala <span className="text-red-500">*</span></label>
                        <input type="time" name="jamMulaiKendala" required={formData.kendala === "Ada"} value={formData.jamMulaiKendala} onChange={handleChange}
                          className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-red-500 outline-none bg-white text-gray-900 shadow-sm" />
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-semibold text-gray-800">Selesai Kendala <span className="text-red-500">*</span></label>
                        <input type="time" name="jamSelesaiKendala" required={formData.kendala === "Ada"} value={formData.jamSelesaiKendala} onChange={handleChange}
                          className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-red-500 outline-none bg-white text-gray-900 shadow-sm" />
                      </div>
                    </div>
                    {durasiKendala && (
                      <p className="text-xs font-semibold text-red-700 bg-red-100 inline-block px-3 py-1 rounded-full">
                        ⏱️ Lama downtime: {durasiKendala}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* SECTION DANDORI (khusus Line 8) */}
          {showDandori && (
            <div className="bg-purple-50 rounded-2xl shadow-md border border-purple-200 p-6 md:p-8">
              <h2 className="text-lg font-bold text-purple-900 mb-2 flex items-center gap-3 border-b border-purple-200 pb-3">
                <span className="bg-purple-600 text-white w-8 h-8 rounded-full flex items-center justify-center text-sm shadow-sm">D</span>
                Laporan Dandori
              </h2>
              <p className="text-xs text-purple-700 mb-5">
                Tidak perlu mengisi qty. Catat pekerjaan pada shift ini saja. Jika belum selesai, shift berikutnya membuat laporan lanjutan dengan part tujuan yang sama.
              </p>

              <div className="space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-gray-800">Tanggal Mulai Dandori <span className="text-red-500">*</span></label>
                    <input type="date" name="tanggalMulaiDandori" required={showDandori} value={formData.tanggalMulaiDandori} onChange={handleChange}
                      className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-purple-500 outline-none bg-white text-gray-900 shadow-sm" />
                    <p className="text-[10px] text-gray-500 italic">Tanggal aktual (WIB). Setelah tengah malam gunakan tanggal berikutnya.</p>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-gray-800">Jam Mulai Dandori <span className="text-red-500">*</span></label>
                    <input type="time" name="jamMulaiDandori" required={showDandori} value={formData.jamMulaiDandori} onChange={handleChange}
                      className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-purple-500 outline-none bg-white text-gray-900 shadow-sm" />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-gray-800">Tanggal Selesai Dandori <span className="text-red-500">*</span></label>
                    <input type="date" name="tanggalSelesaiDandori" required={showDandori} value={formData.tanggalSelesaiDandori} onChange={handleChange}
                      className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-purple-500 outline-none bg-white text-gray-900 shadow-sm" />
                    <p className="text-[10px] text-gray-500 italic">Tanggal aktual (WIB). Setelah tengah malam gunakan tanggal berikutnya.</p>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-gray-800">Jam Selesai Dandori <span className="text-red-500">*</span></label>
                    <input type="time" name="jamSelesaiDandori" required={showDandori} value={formData.jamSelesaiDandori} onChange={handleChange}
                      className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-purple-500 outline-none bg-white text-gray-900 shadow-sm" />
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-semibold text-gray-800">Tahap Dandori <span className="text-red-500">*</span></label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {["MULAI BARU", "LANJUTAN SHIFT SEBELUMNYA"].map((t) => (
                      <label key={t} className="relative cursor-pointer">
                        <input type="radio" name="tahapDandori" value={t} required={showDandori} onChange={handleChange} checked={formData.tahapDandori === t} className="peer sr-only" />
                        <div className="p-3 border border-gray-300 bg-white text-gray-800 rounded-xl text-center text-sm peer-checked:bg-purple-600 peer-checked:text-white peer-checked:border-purple-600 transition-all font-semibold shadow-sm">
                          {t}
                        </div>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-semibold text-gray-800">Hasil Dandori <span className="text-red-500">*</span></label>
                  <div className="grid grid-cols-1 gap-3">
                    {["SELESAI - SIAP PRODUKSI", "BELUM SELESAI - LANJUT SHIFT BERIKUTNYA"].map((h) => (
                      <label key={h} className="relative cursor-pointer">
                        <input type="radio" name="hasilDandori" value={h} required={showDandori} onChange={handleChange} checked={formData.hasilDandori === h} className="peer sr-only" />
                        <div className="p-3 border border-gray-300 bg-white text-gray-800 rounded-xl text-center text-sm peer-checked:bg-purple-600 peer-checked:text-white peer-checked:border-purple-600 transition-all font-semibold shadow-sm">
                          {h}
                        </div>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-semibold text-gray-800">Catatan Dandori <span className="text-red-500">*</span></label>
                  <textarea name="catatanDandori" rows={2} required={showDandori} value={formData.catatanDandori} onChange={handleChange}
                    placeholder="Tuliskan pekerjaan yang selesai, kendala, serta pekerjaan tersisa bila perlu dilanjutkan." className="w-full border-gray-300 border p-3 rounded-xl focus:ring-2 focus:ring-purple-500 outline-none bg-white text-gray-900 placeholder-gray-400 shadow-sm" />
                </div>
              </div>
            </div>
          )}

          </fieldset>
          {/* STICKY SUBMIT */}
          <div className="fixed bottom-0 left-0 w-full bg-white border-t border-gray-200 p-4 z-50 shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)]">
            <div role="status" aria-live="polite" aria-atomic="true" className="max-w-4xl mx-auto">
              {isSubmitting ? (
                <div className="flex items-center gap-3 mb-3 rounded-lg bg-blue-50 p-3 text-sm text-blue-950">
                  <span aria-hidden="true" className="size-5 shrink-0 rounded-full border-2 border-blue-200 border-t-blue-700 motion-safe:animate-spin" />
                  <div>
                    <p className="font-bold">Mengirim laporan… Mohon tunggu</p>
                    <p>{submissionSlow ? "Konfirmasi membutuhkan waktu lebih lama. Tetap buka halaman ini." : "Sedang menunggu konfirmasi penyimpanan. Tetap buka halaman ini."}</p>
                  </div>
                </div>
              ) : pending ? (
                <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">Penyimpanan belum terkonfirmasi. Pilih <strong>Coba Kirim Ulang</strong> untuk melanjutkan laporan yang sama.</p>
              ) : null}
            </div>
            <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-4">
              <div className="hidden sm:block text-xs text-gray-500 leading-tight">
                <span className="font-bold text-blue-800">{lineSelected.replace("_", " ")}</span>
                {isLine8 && formData.jenisAktivitas && <> • {formData.jenisAktivitas}</>}
                {formData.operator.length > 0 && <> • {formData.operator.length} operator</>}
              </div>
              {!connection.ready && connection.source !== "loading" && !pending &&
                <button type="button" className="rounded-xl border px-4 py-3 font-bold" onClick={() => setMasterAttempt(n => n + 1)}>Muat ulang master</button>}
              <button type="submit" aria-busy={isSubmitting} disabled={isSubmitting || (!connection.ready && !pending) || !storageAvailable}
                className="w-full sm:w-auto px-10 py-3.5 bg-orange-700 hover:bg-orange-800 text-white rounded-xl font-extrabold text-lg shadow-lg shadow-orange-200 transition-all disabled:bg-slate-200 disabled:text-slate-700 disabled:shadow-none disabled:cursor-not-allowed">
                {isSubmitting ? "Sedang mengirim…" : (pending ? "Coba Kirim Ulang" : !connection.ready ? "Menunggu koneksi" : connection.mode === "test" ? "Kirim Data Uji" : "Kirim Laporan")}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
