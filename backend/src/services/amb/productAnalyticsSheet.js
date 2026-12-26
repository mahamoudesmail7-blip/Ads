// A courier company's sheet (xlsx or csv) → rows with our field names. The columns are guessed from the header names (Arabic / English)
// and the owner can correct every guess before anything is saved.
import ExcelJS from 'exceljs';

export const FIELDS = [
  { key: 'order', label: 'رقم الأوردر', names: ['رقم الاوردر', 'رقم الطلب', 'كود الاوردر', 'order id', 'order number', 'order', 'reference', 'business reference', 'كود الراسل', 'ref'] },
  { key: 'phone', label: 'تليفون العميل', names: ['تليفون', 'موبايل', 'رقم العميل', 'هاتف', 'phone', 'mobile', 'receiver phone', 'consignee phone'] },
  { key: 'status', label: 'حالة الشحنة', required: true, not: /whats ?app|واتس/, names: ['delivery state', 'الحالة', 'حاله الشحنه', 'حالة الطلب', 'status', 'state', 'delivery status'] },
  { key: 'type', label: 'نوع الشحنة', names: ['type', 'نوع الشحنه', 'shipment type', 'delivery type'] },
  { key: 'reason', label: 'سبب الإلغاء / المرتجع', names: ['السبب', 'سبب', 'ملاحظات المندوب', 'reason', 'exception', 'return reason'] },
  { key: 'date', label: 'تاريخ الحالة / التسليم', names: ['تاريخ التسليم', 'تاريخ الحالة', 'اخر تحديث', 'التاريخ', 'delivery date', 'delivered at', 'updated at', 'date'] },
  { key: 'collected', label: 'المبلغ المحصل', names: ['المحصل', 'المبلغ المحصل', 'التحصيل', 'cod', 'cod amount', 'collected', 'cash'] },
  { key: 'shipFee', label: 'مصاريف الشحن', names: ['مصاريف الشحن', 'رسوم الشحن', 'سعر الشحن', 'shipping fee', 'delivery fee', 'fees'] },
  { key: 'returnFee', label: 'مصاريف المرتجع', names: ['مصاريف المرتجع', 'رسوم الارتجاع', 'return fee', 'return cost'] },
  { key: 'courier', label: 'شركة الشحن', names: ['شركة الشحن', 'courier', 'carrier'] },
  { key: 'tracking', label: 'رقم التتبع', names: ['رقم التتبع', 'بوليصة', 'رقم الشحنه', 'tracking', 'awb', 'waybill', 'tracking number'] },
];
const fold = (s) => String(s ?? '').trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ');

/** Exact header matches first, then "header contains the name"; one column is used by one field only. Pure. */
export function guessMapping(headers) {
  const h = headers.map(fold), used = new Set(), map = {};
  for (const exact of [true, false]) {
    for (const f of FIELDS) {
      if (map[f.key] !== undefined) continue;
      for (const name of f.names.map(fold)) {
        const i = h.findIndex((x, n) => !used.has(n) && x && !f.not?.test(x) && (exact ? x === name : x.includes(name)));
        if (i >= 0) { map[f.key] = i; used.add(i); break; }
      }
    }
  }
  return map;
}

export function parseCsv(text) {
  const clean = text.replace(/^﻿/, '');
  const firstLine = clean.slice(0, clean.indexOf('\n') + 1 || clean.length);
  const sep = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < clean.length; i += 1) {
    const c = clean[i];
    if (quoted) { if (c === '"' && clean[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === sep) { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  rows.at(-1).push(cell);
  return rows;
}
export const cellText = (v) => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return cellText(v.result ?? v.text ?? (v.richText || []).map((x) => x.text).join(''));
  return String(v).trim();
};

export async function readSheet({ fileBase64, name }) {
  const buf = Buffer.from(String(fileBase64 || ''), 'base64');
  if (!buf.length) { const e = new Error('الملف فاضي.'); e.status = 400; throw e; }
  let rows;
  if (/\.(csv|txt)$/i.test(name || '')) rows = parseCsv(buf.toString('utf8'));
  else {
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buf); } catch { const e = new Error('مقدرتش أقرا الملف — ارفع xlsx أو csv.'); e.status = 400; throw e; }
    const ws = wb.worksheets[0];
    rows = [];
    ws?.eachRow((row) => rows.push(row.values.slice(1).map(cellText)));
  }
  rows = rows.filter((r) => r.some((c) => cellText(c) !== ''));
  if (rows.length < 2) { const e = new Error('الملف محتاج صف عناوين وصف بيانات على الأقل.'); e.status = 400; throw e; }
  return { headers: rows[0].map(cellText), rows: rows.slice(1) };
}

export const toRecords = (rows, mapping) => rows.map((r) => Object.fromEntries(FIELDS.filter((f) => Number.isInteger(mapping[f.key]) && mapping[f.key] >= 0).map((f) => [f.key, cellText(r[mapping[f.key]])])));
