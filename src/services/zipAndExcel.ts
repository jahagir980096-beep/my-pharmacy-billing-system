// Zero-dependency PKZIP (.zip) encoder & decoder + genuine Office Open XML (.xlsx) multi-sheet Excel generator
// + Full Backup & Selective Restore with Mandatory Pre-Restore Automatic Safety Backup!

import { appendAuditLog, db, type StoreName } from '../db/database';
import type { BackupSnapshot, User } from '../types';
import { getTodayDualDate } from '../utils/bsCalendar';
import {
  decryptTextWithPassword,
  encryptTextWithPassword,
  generateId,
  generateSalt,
  hashSecret,
  verifySecret,
} from '../utils/crypto';

// --- Standard IEEE 802.3 CRC-32 ---
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  name: string;
  content: string | Uint8Array;
}

// Build a 100% spec-compliant PKZIP archive (Store method 0 — opens in Windows Explorer, macOS, Android, Excel, Python zipfile)
export function createZipArchive(entries: ZipEntryInput[]): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const dataBytes = typeof entry.content === 'string' ? enc.encode(entry.content) : entry.content;
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    // Local File Header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true); // local header signature
    lhv.setUint16(4, 20, true); // version needed
    lhv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lhv.setUint16(8, 0, true); // compression method: 0 (store)
    lhv.setUint16(10, 0, true); // mod time
    lhv.setUint16(12, 0x5421, true); // mod date
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, size, true);
    lhv.setUint32(22, size, true);
    lhv.setUint16(26, nameBytes.length, true);
    lhv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, dataBytes);

    // Central Directory Header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const chv = new DataView(ch.buffer);
    chv.setUint32(0, 0x02014b50, true);
    chv.setUint16(4, 20, true);
    chv.setUint16(6, 20, true);
    chv.setUint16(8, 0x0800, true);
    chv.setUint16(10, 0, true);
    chv.setUint16(12, 0, true);
    chv.setUint16(14, 0x5421, true);
    chv.setUint32(16, crc, true);
    chv.setUint32(20, size, true);
    chv.setUint32(24, size, true);
    chv.setUint16(28, nameBytes.length, true);
    chv.setUint16(30, 0, true);
    chv.setUint16(32, 0, true);
    chv.setUint16(34, 0, true);
    chv.setUint16(36, 0, true);
    chv.setUint32(38, 0, true);
    chv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    centralParts.push(ch);

    offset += lh.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + 22;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const p of centralParts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(eocd, pos);
  return out;
}

// Parse PKZIP archive (supports stored method 0 and browser DecompressionStream for deflate method 8)
export async function extractZipArchive(bytes: Uint8Array): Promise<Record<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder('utf-8');
  const files: Record<string, string> = {};

  // Locate EOCD signature from end
  let eocdPos = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) throw new Error('Invalid ZIP file: End of Central Directory not found');

  const totalEntries = view.getUint16(eocdPos + 10, true);
  let cdOffset = view.getUint32(eocdPos + 16, true);

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);
    const name = dec.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));

    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      files[name] = dec.decode(rawSlice);
    } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(rawSlice);
      writer.close();
      const buf = await new Response(ds.readable).arrayBuffer();
      files[name] = dec.decode(new Uint8Array(buf));
    }

    cdOffset += 46 + nameLen + extraLen + commentLen;
  }

  return files;
}

// --- Genuine Office Open XML (.xlsx) Multi-Sheet Workbook Builder ---
function xmlEscape(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(index: number): string {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export interface ExcelSheetData {
  name: string;
  headers: string[];
  rows: (string | number | boolean | null | undefined)[][];
}

export function buildXlsxBytes(sheets: ExcelSheetData[]): Uint8Array {
  const safeSheets = sheets.map((s, i) => ({
    ...s,
    safeName: s.name.replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || `Sheet${i + 1}`,
  }));

  const entries: ZipEntryInput[] = [];

  const sheetOverrides = safeSheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  entries.push({
    name: '[Content_Types].xml',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheetOverrides}
</Types>`,
  });

  entries.push({
    name: '_rels/.rels',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  });

  const wbSheetsXml = safeSheets
    .map((s, i) => `<sheet name="${xmlEscape(s.safeName)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');

  entries.push({
    name: 'xl/workbook.xml',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${wbSheetsXml}</sheets>
</workbook>`,
  });

  const wbRelsXml = safeSheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join('');

  entries.push({
    name: 'xl/_rels/workbook.xml.rels',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRelsXml}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  });

  entries.push({
    name: 'xl/styles.xml',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFCE7F3"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="1" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`,
  });

  safeSheets.forEach((sheet, idx) => {
    const allRows: Array<{ cells: (string | number | boolean | null | undefined)[]; header?: boolean }> = [
      { cells: sheet.headers, header: true },
      ...sheet.rows.map((r) => ({ cells: r })),
    ];

    const rowsXml = allRows
      .map((row, rIdx) => {
        const rNum = rIdx + 1;
        const cellsXml = row.cells
          .map((val, cIdx) => {
            const ref = `${colLetter(cIdx)}${rNum}`;
            const styleAttr = row.header ? ' s="1"' : '';
            if (typeof val === 'number' && Number.isFinite(val)) {
              return `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
            }
            return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${xmlEscape(val ?? '')}</t></is></c>`;
          })
          .join('');
        return `<row r="${rNum}">${cellsXml}</row>`;
      })
      .join('');

    entries.push({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowsXml}</sheetData>
</worksheet>`,
    });
  });

  return createZipArchive(entries);
}

// --- Full Pharmacy Backup & Selective Restore ---
export type BackupDatasetKey =
  | 'medicines'
  | 'batches'
  | 'purchases'
  | 'invoices'
  | 'customers'
  | 'customerPayments'
  | 'suppliers'
  | 'supplierPayments'
  | 'stockAdjustments'
  | 'shopSettings'
  | 'users'
  | 'loginHistory'
  | 'auditLogs'
  | 'calculatorHistory'
  | 'syncDevices'
  | 'syncHistory';

export const ALL_BACKUP_DATASET_KEYS: BackupDatasetKey[] = [
  'medicines',
  'batches',
  'purchases',
  'invoices',
  'customers',
  'customerPayments',
  'suppliers',
  'supplierPayments',
  'stockAdjustments',
  'shopSettings',
  'users',
  'loginHistory',
  'auditLogs',
  'calculatorHistory',
  'syncDevices',
  'syncHistory',
];

export interface BackupProtectionMeta {
  backupName: string;
  protected: boolean;
  salt: string;
  passwordHash: string;
  createdByUser?: string;
  createdAt: string;
}

export interface FullBackupPayload {
  schemaVersion: number;
  appName: string;
  backupName?: string;
  exportedAt: string;
  dateBs: string;
  dateAd: string;
  datasets: Record<BackupDatasetKey, unknown[]>;
}

export interface EncryptedBackupEnvelope {
  schemaVersion: number;
  appName: string;
  format: 'encrypted-backup-v1';
  backupName: string;
  exportedAt: string;
  dateBs: string;
  dateAd: string;
  counts: Record<string, number>;
  protection: BackupProtectionMeta;
  encryptedPayload: string;
}

export interface InspectedBackupFile {
  filename: string;
  backupName: string;
  dateBs: string;
  dateAd: string;
  exportedAt: string;
  counts: Record<string, number>;
  isProtected: boolean;
  payload: FullBackupPayload | null;
  envelope?: EncryptedBackupEnvelope;
}

function sanitizeFilenamePart(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return cleaned || 'Backup';
}

export async function collectFullBackupData(backupName?: string): Promise<FullBackupPayload> {
  const today = getTodayDualDate();
  const [
    medicines,
    batches,
    purchases,
    invoices,
    customers,
    customerPayments,
    suppliers,
    supplierPayments,
    stockAdjustments,
    shopSettings,
    users,
    loginHistory,
    auditLogs,
    calculatorHistory,
    syncDevices,
    syncHistory,
  ] = await Promise.all([
    db.getAll('medicines'),
    db.getAll('batches'),
    db.getAll('purchases'),
    db.getAll('invoices'),
    db.getAll('customers'),
    db.getAll('customerPayments'),
    db.getAll('suppliers'),
    db.getAll('supplierPayments'),
    db.getAll('stockAdjustments'),
    db.getAll('shopSettings'),
    db.getAll('users'),
    db.getAll('loginHistory'),
    db.getAll('auditLogs'),
    db.getAll('calculatorHistory'),
    db.getAll('syncDevices'),
    db.getAll('syncHistory'),
  ]);

  return {
    schemaVersion: 2,
    appName: 'MY PHARMACY BILLING SYSTEM',
    backupName: backupName?.trim() || undefined,
    exportedAt: new Date().toISOString(),
    dateBs: today.bs,
    dateAd: today.ad,
    datasets: {
      medicines,
      batches,
      purchases,
      invoices,
      customers,
      customerPayments,
      suppliers,
      supplierPayments,
      stockAdjustments,
      shopSettings,
      users,
      loginHistory,
      auditLogs,
      calculatorHistory,
      syncDevices,
      syncHistory,
    },
  };
}

function buildDatasetCounts(payload: FullBackupPayload): Record<string, number> {
  return Object.fromEntries(
    Object.entries(payload.datasets).map(([k, arr]) => [k, Array.isArray(arr) ? arr.length : 0])
  );
}

async function wrapEncryptedEnvelope(params: {
  payload: FullBackupPayload;
  backupName: string;
  password: string;
  createdByUser?: string;
}): Promise<EncryptedBackupEnvelope> {
  const cleanName = params.backupName.trim();
  if (!cleanName) throw new Error('Backup name is required');
  if (!params.password || params.password.length < 4) {
    throw new Error('Backup password must be at least 4 characters');
  }
  const salt = generateSalt();
  const passwordHash = await hashSecret(params.password, salt);
  const plainJson = JSON.stringify({ ...params.payload, backupName: cleanName });
  const encryptedPayload = encryptTextWithPassword(plainJson, params.password, salt);
  return {
    schemaVersion: 2,
    appName: params.payload.appName,
    format: 'encrypted-backup-v1',
    backupName: cleanName,
    exportedAt: params.payload.exportedAt,
    dateBs: params.payload.dateBs,
    dateAd: params.payload.dateAd,
    counts: buildDatasetCounts(params.payload),
    protection: {
      backupName: cleanName,
      protected: true,
      salt,
      passwordHash,
      createdByUser: params.createdByUser,
      createdAt: params.payload.exportedAt,
    },
    encryptedPayload,
  };
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function recordsToSheet(name: string, rows: unknown[]): ExcelSheetData {
  if (!rows.length) return { name, headers: ['Info'], rows: [['No records']] };
  const keys = Array.from(
    new Set(
      rows.flatMap((r) =>
        Object.keys(r as Record<string, unknown>).filter(
          (k) => !['passwordHash', 'passwordSalt', 'pinHash', 'pinSalt', 'logoDataUrl'].includes(k)
        )
      )
    )
  );
  const matrix = rows.map((r) => {
    const obj = r as Record<string, unknown>;
    return keys.map((k) => {
      const v = obj[k];
      if (v === null || v === undefined) return '';
      if (typeof v === 'object') return JSON.stringify(v);
      return v as string | number | boolean;
    });
  });
  return { name, headers: keys, rows: matrix };
}

export async function exportBackupJson(
  user: Pick<User, 'id' | 'fullName' | 'role'>,
  options?: { backupName?: string; password?: string }
): Promise<string> {
  const cleanName = options?.backupName?.trim() || '';
  const data = await collectFullBackupData(cleanName);
  const hasPassword = Boolean(options?.password);
  const fileTag = cleanName ? `${sanitizeFilenamePart(cleanName)}_` : '';
  const filename = `MyPharmacy_${fileTag}${data.dateAd}.json`;

  let serialized: string;
  if (hasPassword) {
    const env = await wrapEncryptedEnvelope({
      payload: data,
      backupName: cleanName || `Backup_${data.dateAd}`,
      password: options!.password!,
      createdByUser: user.fullName,
    });
    serialized = JSON.stringify(env, null, 2);
  } else {
    serialized = JSON.stringify(data, null, 2);
  }

  const jsonBytes = new TextEncoder().encode(serialized);
  const savedOnDisk = await saveFileToServerBackupFolder(filename, jsonBytes);
  if (!(typeof window !== 'undefined' && window.pharmacyDesktop?.isDesktop && savedOnDisk.ok)) {
    triggerFileDownload(new Blob([serialized], { type: 'application/json' }), filename);
  }
  await db.put('backupSnapshots', {
    id: generateId('snap'),
    label: cleanName ? `${cleanName}${hasPassword ? ' (🔒)' : ''}` : filename,
    reason: 'manual',
    createdAt: data.exportedAt,
    dateBs: data.dateBs,
    sizeBytes: serialized.length,
    dataJson: serialized,
  });
  await appendAuditLog({
    entityType: 'backup',
    entityId: filename,
    action: hasPassword ? 'BACKUP_JSON_PROTECTED' : 'BACKUP_JSON',
    summary: `Exported JSON backup "${cleanName || filename}"${hasPassword ? ' (password-protected)' : ''}`,
    user,
  });
  return filename;
}

function xmlUnescape(val: string): string {
  return val
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const EXCEL_CELL_CHUNK = 25000;
const REALTIME_BACKUP_LS_KEY = 'my_pharmacy_realtime_backup_v1';
const REALTIME_BACKUP_ENABLED_KEY = 'my_pharmacy_realtime_backup_enabled';
const REALTIME_SNAPSHOT_ID = 'realtime_auto_latest';

export function buildFullBackupExcelBytes(data: FullBackupPayload): Uint8Array {
  const jsonText = JSON.stringify(data);
  const chunks: (string | number)[][] = [];
  for (let i = 0; i < jsonText.length; i += EXCEL_CELL_CHUNK) {
    chunks.push([Math.floor(i / EXCEL_CELL_CHUNK) + 1, jsonText.slice(i, i + EXCEL_CELL_CHUNK)]);
  }
  if (chunks.length === 0) chunks.push([1, '{}']);

  return buildXlsxBytes([
    recordsToSheet('Medicines', data.datasets.medicines),
    recordsToSheet('Stock_Batches', data.datasets.batches),
    recordsToSheet('Sales_Invoices', data.datasets.invoices),
    recordsToSheet('Purchases', data.datasets.purchases),
    recordsToSheet('Customers', data.datasets.customers),
    recordsToSheet('Customer_Payments', data.datasets.customerPayments),
    recordsToSheet('Suppliers', data.datasets.suppliers),
    recordsToSheet('Supplier_Payments', data.datasets.supplierPayments),
    recordsToSheet('Stock_Adjustments', data.datasets.stockAdjustments),
    recordsToSheet('Shop_Settings', data.datasets.shopSettings),
    recordsToSheet('Users', data.datasets.users),
    recordsToSheet('Login_History', data.datasets.loginHistory),
    recordsToSheet('Audit_History', data.datasets.auditLogs),
    {
      name: '_FullBackupData',
      headers: ['Chunk', 'PayloadJson'],
      rows: chunks,
    },
  ]);
}

function extractPayloadFromXlsxFiles(files: Record<string, string>): FullBackupPayload | null {
  const wbXml = files['xl/workbook.xml'];
  if (!wbXml) return null;
  const sheetMatch = wbXml.match(/<sheet[^>]*name="_FullBackupData"[^>]*r:id="([^"]+)"/i);
  if (!sheetMatch) return null;
  const relId = sheetMatch[1];
  const relsXml = files['xl/_rels/workbook.xml.rels'] || '';
  const relRegex = new RegExp(`Id="${relId}"[^>]*Target="([^"]+)"`, 'i');
  const relMatch = relsXml.match(relRegex);
  const rawTarget = relMatch?.[1] || '';
  if (!rawTarget) return null;
  const normalizedTarget = rawTarget.replace(/^\/+/, '');
  const sheetPath = normalizedTarget.startsWith('xl/') ? normalizedTarget : `xl/${normalizedTarget}`;
  const sheetXml = files[sheetPath];
  if (!sheetXml) return null;

  // Read column B cells from row 2+ (row 1 is header)
  const cellMatches = Array.from(sheetXml.matchAll(/<c r="B(\d+)"[^>]*><is><t>([\s\S]*?)<\/t><\/is><\/c>/g));
  const dataChunks = cellMatches
    .map((m) => ({ row: Number(m[1]), text: xmlUnescape(m[2]) }))
    .filter((x) => x.row >= 2)
    .sort((a, b) => a.row - b.row);

  if (!dataChunks.length) return null;
  const combined = dataChunks.map((c) => c.text).join('');
  const parsed = JSON.parse(combined) as FullBackupPayload;
  if (!parsed || !parsed.datasets) return null;
  return normalizePayloadDatasets(parsed);
}

export async function exportBackupExcel(
  user: Pick<User, 'id' | 'fullName' | 'role'>,
  options?: { backupName?: string }
): Promise<string> {
  const cleanName = options?.backupName?.trim() || '';
  const data = await collectFullBackupData(cleanName);
  const bytes = buildFullBackupExcelBytes(data);
  const fileTag = cleanName ? `${sanitizeFilenamePart(cleanName)}_` : '';
  const filename = `MyPharmacy_${fileTag}${data.dateAd}.xlsx`;
  const savedOnDisk = await saveFileToServerBackupFolder(filename, bytes);
  if (!(typeof window !== 'undefined' && window.pharmacyDesktop?.isDesktop && savedOnDisk.ok)) {
    triggerFileDownload(
      new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      filename
    );
  }
  await appendAuditLog({
    entityType: 'backup',
    entityId: filename,
    action: 'BACKUP_EXCEL',
    summary: `Exported restorable Excel (.xlsx) backup (${filename})`,
    user,
  });
  return filename;
}

export async function exportBackupBothExcelAndJson(
  user: Pick<User, 'id' | 'fullName' | 'role'>,
  options?: { backupName?: string; password?: string }
): Promise<{ jsonFile: string; excelFile: string }> {
  const cleanName = options?.backupName?.trim() || '';
  const jsonFile = await exportBackupJson(user, {
    backupName: cleanName,
    password: options?.password || undefined,
  });
  const excelFile = await exportBackupExcel(user, { backupName: cleanName });
  void saveRealtimeAutoBackup('manual_dual');
  return { jsonFile, excelFile };
}

export async function buildBackupZipBytes(options?: {
  backupName?: string;
  password?: string;
  createdByUser?: string;
}): Promise<{
  bytes: Uint8Array;
  filename: string;
  payload: FullBackupPayload;
  snapshotJson: string;
  isProtected: boolean;
  backupName: string;
}> {
  const cleanName = options?.backupName?.trim() || '';
  const payload = await collectFullBackupData(cleanName);
  const counts = buildDatasetCounts(payload);
  const fileTag = cleanName ? `${sanitizeFilenamePart(cleanName)}_` : 'FullBackup_';
  const filename = `MyPharmacy_${fileTag}${payload.dateAd}.zip`;

  if (options?.password) {
    const finalName = cleanName || `Backup_${payload.dateAd}`;
    const env = await wrapEncryptedEnvelope({
      payload,
      backupName: finalName,
      password: options.password,
      createdByUser: options.createdByUser,
    });
    const manifest = {
      schemaVersion: env.schemaVersion,
      appName: env.appName,
      format: env.format,
      backupName: finalName,
      exportedAt: env.exportedAt,
      dateBs: env.dateBs,
      dateAd: env.dateAd,
      counts,
      protection: env.protection,
    };
    const bytes = createZipArchive([
      { name: 'manifest.json', content: JSON.stringify(manifest, null, 2) },
      { name: 'encrypted_backup.bin', content: env.encryptedPayload },
    ]);
    return {
      bytes,
      filename,
      payload,
      snapshotJson: JSON.stringify(env),
      isProtected: true,
      backupName: finalName,
    };
  }

  const finalName = cleanName || `FullBackup_${payload.dateAd}`;
  const manifest = {
    schemaVersion: payload.schemaVersion,
    appName: payload.appName,
    backupName: finalName,
    exportedAt: payload.exportedAt,
    dateBs: payload.dateBs,
    dateAd: payload.dateAd,
    counts,
    protection: { protected: false, backupName: finalName },
  };

  const bytes = createZipArchive([
    { name: 'manifest.json', content: JSON.stringify(manifest, null, 2) },
    { name: 'medicines.json', content: JSON.stringify(payload.datasets.medicines, null, 2) },
    { name: 'stock_batches.json', content: JSON.stringify(payload.datasets.batches, null, 2) },
    { name: 'purchases.json', content: JSON.stringify(payload.datasets.purchases, null, 2) },
    { name: 'sales_invoices.json', content: JSON.stringify(payload.datasets.invoices, null, 2) },
    { name: 'customers.json', content: JSON.stringify(payload.datasets.customers, null, 2) },
    { name: 'customer_payments.json', content: JSON.stringify(payload.datasets.customerPayments, null, 2) },
    { name: 'suppliers.json', content: JSON.stringify(payload.datasets.suppliers, null, 2) },
    { name: 'supplier_payments.json', content: JSON.stringify(payload.datasets.supplierPayments, null, 2) },
    { name: 'stock_adjustments.json', content: JSON.stringify(payload.datasets.stockAdjustments, null, 2) },
    { name: 'shop_settings.json', content: JSON.stringify(payload.datasets.shopSettings, null, 2) },
    { name: 'users.json', content: JSON.stringify(payload.datasets.users, null, 2) },
    { name: 'login_history.json', content: JSON.stringify(payload.datasets.loginHistory, null, 2) },
    { name: 'audit_history.json', content: JSON.stringify(payload.datasets.auditLogs, null, 2) },
    { name: 'calculator_history.json', content: JSON.stringify(payload.datasets.calculatorHistory, null, 2) },
    { name: 'sync_devices.json', content: JSON.stringify(payload.datasets.syncDevices, null, 2) },
    { name: 'sync_history.json', content: JSON.stringify(payload.datasets.syncHistory, null, 2) },
    { name: 'database_backup.json', content: JSON.stringify(payload, null, 2) },
  ]);

  return {
    bytes,
    filename,
    payload,
    snapshotJson: JSON.stringify(payload),
    isProtected: false,
    backupName: finalName,
  };
}

export async function exportBackupZip(
  user: Pick<User, 'id' | 'fullName' | 'role'>,
  options?: { backupName?: string; password?: string }
): Promise<string> {
  const { bytes, filename, payload, snapshotJson, isProtected, backupName } = await buildBackupZipBytes({
    backupName: options?.backupName,
    password: options?.password,
    createdByUser: user.fullName,
  });
  const savedOnDisk = await saveFileToServerBackupFolder(filename, bytes);
  if (!(typeof window !== 'undefined' && window.pharmacyDesktop?.isDesktop && savedOnDisk.ok)) {
    triggerFileDownload(new Blob([bytes], { type: 'application/zip' }), filename);
  }

  const snapshot: BackupSnapshot = {
    id: generateId('snap'),
    label: `${backupName}${isProtected ? ' (🔒)' : ''}`,
    reason: 'manual',
    createdAt: payload.exportedAt,
    dateBs: payload.dateBs,
    sizeBytes: bytes.length,
    dataJson: snapshotJson,
  };
  await db.put('backupSnapshots', snapshot);
  await appendAuditLog({
    entityType: 'backup',
    entityId: filename,
    action: isProtected ? 'BACKUP_ZIP_PROTECTED' : 'BACKUP_ZIP',
    summary: `Exported ZIP backup "${backupName}" (${filename}, ${bytes.length} bytes)${isProtected ? ' [password-protected]' : ''}`,
    user,
  });
  return filename;
}

function isEncryptedEnvelope(obj: unknown): obj is EncryptedBackupEnvelope {
  if (!obj || typeof obj !== 'object') return false;
  const e = obj as Record<string, unknown>;
  return (
    e.format === 'encrypted-backup-v1' &&
    typeof e.encryptedPayload === 'string' &&
    Boolean(e.protection && typeof e.protection === 'object')
  );
}

function normalizePayloadDatasets(raw: FullBackupPayload): FullBackupPayload {
  const ds = raw.datasets || ({} as Record<BackupDatasetKey, unknown[]>);
  const normalized = {} as Record<BackupDatasetKey, unknown[]>;
  for (const key of ALL_BACKUP_DATASET_KEYS) {
    normalized[key] = Array.isArray(ds[key]) ? ds[key] : [];
  }
  return {
    ...raw,
    datasets: normalized,
  };
}

export async function inspectBackupBytes(filename: string, bytes: Uint8Array): Promise<InspectedBackupFile> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx')) {
    const files = await extractZipArchive(bytes);
    const extracted = extractPayloadFromXlsxFiles(files);
    if (!extracted) {
      throw new Error(
        'This Excel file does not contain a restorable pharmacy backup sheet (_FullBackupData). Please use an Excel backup exported from this app.'
      );
    }
    return {
      filename,
      backupName: extracted.backupName || filename,
      dateBs: extracted.dateBs,
      dateAd: extracted.dateAd,
      exportedAt: extracted.exportedAt,
      counts: buildDatasetCounts(extracted),
      isProtected: false,
      payload: extracted,
    };
  }

  if (lower.endsWith('.zip')) {
    const files = await extractZipArchive(bytes);
    if (files['manifest.json'] && files['encrypted_backup.bin']) {
      const manifest = JSON.parse(files['manifest.json']) as Omit<EncryptedBackupEnvelope, 'encryptedPayload'>;
      const env: EncryptedBackupEnvelope = {
        ...manifest,
        format: 'encrypted-backup-v1',
        encryptedPayload: files['encrypted_backup.bin'],
      };
      if (!isEncryptedEnvelope(env)) {
        throw new Error('Invalid encrypted backup archive.');
      }
      return {
        filename,
        backupName: env.backupName || env.protection.backupName || filename,
        dateBs: env.dateBs || '',
        dateAd: env.dateAd || '',
        exportedAt: env.exportedAt || '',
        counts: env.counts || {},
        isProtected: true,
        payload: null,
        envelope: env,
      };
    }

    if (files['database_backup.json']) {
      const raw = normalizePayloadDatasets(JSON.parse(files['database_backup.json']) as FullBackupPayload);
      const manifest = files['manifest.json'] ? (JSON.parse(files['manifest.json']) as { backupName?: string }) : {};
      return {
        filename,
        backupName: raw.backupName || manifest.backupName || filename,
        dateBs: raw.dateBs,
        dateAd: raw.dateAd,
        exportedAt: raw.exportedAt,
        counts: buildDatasetCounts(raw),
        isProtected: false,
        payload: raw,
      };
    }

    const read = (k: string) => (files[k] ? JSON.parse(files[k]) : []);
    const today = getTodayDualDate();
    const raw = normalizePayloadDatasets({
      schemaVersion: 2,
      appName: 'MY PHARMACY BILLING SYSTEM',
      backupName: filename,
      exportedAt: new Date().toISOString(),
      dateBs: today.bs,
      dateAd: today.ad,
      datasets: {
        medicines: read('medicines.json'),
        batches: read('stock_batches.json'),
        purchases: read('purchases.json'),
        invoices: read('sales_invoices.json'),
        customers: read('customers.json'),
        customerPayments: read('customer_payments.json'),
        suppliers: read('suppliers.json'),
        supplierPayments: read('supplier_payments.json'),
        stockAdjustments: read('stock_adjustments.json'),
        shopSettings: read('shop_settings.json'),
        users: read('users.json'),
        loginHistory: read('login_history.json'),
        auditLogs: read('audit_history.json'),
        calculatorHistory: read('calculator_history.json'),
        syncDevices: read('sync_devices.json'),
        syncHistory: read('sync_history.json'),
      },
    });
    return {
      filename,
      backupName: raw.backupName || filename,
      dateBs: raw.dateBs,
      dateAd: raw.dateAd,
      exportedAt: raw.exportedAt,
      counts: buildDatasetCounts(raw),
      isProtected: false,
      payload: raw,
    };
  }

  const text = new TextDecoder('utf-8').decode(bytes);
  const parsed = JSON.parse(text) as unknown;
  if (isEncryptedEnvelope(parsed)) {
    return {
      filename,
      backupName: parsed.backupName || parsed.protection.backupName || filename,
      dateBs: parsed.dateBs || '',
      dateAd: parsed.dateAd || '',
      exportedAt: parsed.exportedAt || '',
      counts: parsed.counts || {},
      isProtected: true,
      payload: null,
      envelope: parsed,
    };
  }

  const raw = parsed as FullBackupPayload;
  if (!raw || !raw.datasets) throw new Error('Invalid backup JSON format');
  const normalized = normalizePayloadDatasets(raw);
  return {
    filename,
    backupName: normalized.backupName || filename,
    dateBs: normalized.dateBs,
    dateAd: normalized.dateAd,
    exportedAt: normalized.exportedAt,
    counts: buildDatasetCounts(normalized),
    isProtected: false,
    payload: normalized,
  };
}

export async function unlockBackupFile(inspected: InspectedBackupFile, password: string): Promise<FullBackupPayload> {
  if (!inspected.isProtected) {
    if (!inspected.payload) throw new Error('Backup payload missing.');
    return inspected.payload;
  }
  const env = inspected.envelope;
  if (!env) throw new Error('Encrypted backup metadata missing.');
  const cleanPass = password || '';
  if (!cleanPass) throw new Error('Please enter the backup password.');
  const ok = await verifySecret(cleanPass, env.protection.salt, env.protection.passwordHash);
  if (!ok) {
    throw new Error('Invalid backup password. Please check and try again.');
  }
  let plainJson: string;
  try {
    plainJson = decryptTextWithPassword(env.encryptedPayload, cleanPass, env.protection.salt);
    const parsed = JSON.parse(plainJson) as FullBackupPayload;
    if (!parsed || !parsed.datasets) throw new Error('Malformed decrypted payload');
    return normalizePayloadDatasets(parsed);
  } catch {
    throw new Error('Could not decrypt backup file. Password or file may be corrupted.');
  }
}

export async function parseBackupBytes(
  filename: string,
  bytes: Uint8Array,
  password?: string
): Promise<FullBackupPayload> {
  const inspected = await inspectBackupBytes(filename, bytes);
  if (inspected.isProtected) {
    return unlockBackupFile(inspected, password || '');
  }
  return inspected.payload!;
}

export async function restoreSelectedDatasets(params: {
  payload: FullBackupPayload;
  selectedKeys: BackupDatasetKey[];
  user: Pick<User, 'id' | 'fullName' | 'role'>;
  skipPreBackup?: boolean;
}): Promise<{ preRestoreSnapshotId: string; restoredCounts: Record<string, number> }> {
  if (!params.selectedKeys.length) throw new Error('Select at least one dataset to restore');

  let preRestoreSnapshotId = 'initial_restore';
  if (!params.skipPreBackup) {
    // Mandatory automatic pre-restore safety backup
    const preBackup = await collectFullBackupData();
    const preJson = JSON.stringify(preBackup);
    const preSnapshot: BackupSnapshot = {
      id: generateId('pre_restore'),
      label: `Auto Pre-Restore Backup (${preBackup.dateAd})`,
      reason: 'pre_restore',
      createdAt: new Date().toISOString(),
      dateBs: preBackup.dateBs,
      sizeBytes: preJson.length,
      dataJson: preJson,
    };
    await db.put('backupSnapshots', preSnapshot);
    preRestoreSnapshotId = preSnapshot.id;
  }

  const restoredCounts: Record<string, number> = {};
  for (const key of params.selectedKeys) {
    const records = params.payload.datasets[key];
    if (!Array.isArray(records)) continue;
    const store = key as StoreName;
    if (store === 'auditLogs') {
      await db.bulkPut('auditLogs', records as never[]);
    } else {
      await db.clear(store);
      await db.bulkPut(store, records as never[]);
    }
    restoredCounts[key] = records.length;
  }

  await appendAuditLog({
    entityType: 'backup',
    entityId: preRestoreSnapshotId,
    action: 'RESTORE_BACKUP',
    summary: `Restored "${params.payload.backupName || 'Backup'}" [${params.selectedKeys.join(', ')}] (Safety snapshot: ${preRestoreSnapshotId})`,
    afterData: restoredCounts,
    user: params.user,
  });

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('my_pharmacy_last_pull_at');
    }
  } catch {
    // ignore
  }

  return { preRestoreSnapshotId, restoredCounts };
}

// --- Real-Time Dual Backup (Excel + JSON) & Auto-Restore on App Open ---
export interface RealtimeBackupStatus {
  enabled: boolean;
  hasLocalSnapshot: boolean;
  hasServerBackup: boolean;
  hasServerExcel: boolean;
  lastSavedAt: string | null;
  dateBs: string;
  dateAd: string;
  counts: Record<string, number>;
}

function payloadHasMeaningfulData(p: FullBackupPayload | null | undefined): boolean {
  if (!p || !p.datasets) return false;
  const ds = p.datasets;
  return (
    (Array.isArray(ds.users) && ds.users.length > 0) ||
    (Array.isArray(ds.medicines) && ds.medicines.length > 0) ||
    (Array.isArray(ds.invoices) && ds.invoices.length > 0) ||
    (Array.isArray(ds.purchases) && ds.purchases.length > 0)
  );
}

export function isRealtimeAutoBackupEnabled(): boolean {
  try {
    return localStorage.getItem(REALTIME_BACKUP_ENABLED_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setRealtimeAutoBackupEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(REALTIME_BACKUP_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}

let realtimeTimer: ReturnType<typeof setTimeout> | null = null;
let realtimeInFlight = false;
let realtimeDirty = false;
let lastCachedBackupJson: string | null = null;
let hasPendingCloseBackup = false;

export async function saveRealtimeAutoBackup(reason = 'auto'): Promise<boolean> {
  if (!isRealtimeAutoBackupEnabled() && reason === 'auto') return false;
  if (realtimeInFlight) {
    realtimeDirty = true;
    return false;
  }
  realtimeInFlight = true;
  try {
    const payload = await collectFullBackupData(reason === 'close' ? 'Close_Auto_Backup' : 'Auto_Realtime_Backup');
    if (!payloadHasMeaningfulData(payload)) {
      return false;
    }

    const serialized = JSON.stringify(payload);
    lastCachedBackupJson = serialized;
    hasPendingCloseBackup = false;
    try {
      localStorage.setItem(REALTIME_BACKUP_LS_KEY, serialized);
    } catch {
      // localStorage quota exceeded — server & IndexedDB snapshot still persist it
    }

    await db.put('backupSnapshots', {
      id: REALTIME_SNAPSHOT_ID,
      label: reason === 'close' ? 'Auto Backup on Close (JSON + Excel)' : 'Auto Real-Time Backup (JSON + Excel)',
      reason: 'auto',
      createdAt: payload.exportedAt,
      dateBs: payload.dateBs,
      sizeBytes: serialized.length,
      dataJson: serialized,
    });

    if (typeof fetch !== 'undefined' && typeof window !== 'undefined') {
      try {
        const xlsxBytes = buildFullBackupExcelBytes(payload);
        const excelBase64 = uint8ToBase64(xlsxBytes);
        await fetch('/api/backup/realtime', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            label: payload.backupName,
            payload,
            excelBase64,
          }),
          keepalive: serialized.length < 60000,
        });
      } catch {
        // Offline or standalone mode — localStorage + IndexedDB snapshot succeeded
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    realtimeInFlight = false;
    if (realtimeDirty) {
      realtimeDirty = false;
      scheduleRealtimeAutoBackup(1500);
    }
  }
}

export function scheduleRealtimeAutoBackup(delayMs = 300): void {
  if (!isRealtimeAutoBackupEnabled()) return;
  hasPendingCloseBackup = true;
  if (realtimeTimer) clearTimeout(realtimeTimer);
  realtimeTimer = setTimeout(() => {
    realtimeTimer = null;
    void saveRealtimeAutoBackup('auto');
  }, delayMs);
}

export function hasPendingBackupSave(): boolean {
  return hasPendingCloseBackup || realtimeInFlight;
}

export async function flushRealtimeAutoBackup(reason = 'close'): Promise<boolean> {
  if (realtimeTimer) {
    clearTimeout(realtimeTimer);
    realtimeTimer = null;
  }
  return saveRealtimeAutoBackup(reason);
}

export function flushRealtimeBackupOnClose(): boolean {
  if (!isRealtimeAutoBackupEnabled()) return false;
  const shouldGuardClose = hasPendingCloseBackup || realtimeInFlight;
  if (lastCachedBackupJson) {
    try {
      localStorage.setItem(REALTIME_BACKUP_LS_KEY, lastCachedBackupJson);
    } catch {
      // ignore storage errors
    }
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      try {
        const beaconBody = `{"label":"Close_Auto_Backup","payload":${lastCachedBackupJson}}`;
        navigator.sendBeacon('/api/backup/realtime', new Blob([beaconBody], { type: 'application/json' }));
      } catch {
        // ignore beacon error
      }
    }
  }
  if (hasPendingCloseBackup || !lastCachedBackupJson) {
    void flushRealtimeAutoBackup('close');
  }
  return shouldGuardClose;
}

export async function getRealtimeBackupStatus(): Promise<RealtimeBackupStatus> {
  const status: RealtimeBackupStatus = {
    enabled: isRealtimeAutoBackupEnabled(),
    hasLocalSnapshot: false,
    hasServerBackup: false,
    hasServerExcel: false,
    lastSavedAt: null,
    dateBs: '',
    dateAd: '',
    counts: {},
  };

  try {
    const lsRaw = localStorage.getItem(REALTIME_BACKUP_LS_KEY);
    if (lsRaw) {
      const p = JSON.parse(lsRaw) as FullBackupPayload;
      if (payloadHasMeaningfulData(p)) {
        status.hasLocalSnapshot = true;
        status.lastSavedAt = p.exportedAt || null;
        status.dateBs = p.dateBs || '';
        status.dateAd = p.dateAd || '';
        status.counts = buildDatasetCounts(p);
      }
    }
  } catch {
    // ignore corrupt LS
  }

  try {
    if (typeof fetch !== 'undefined') {
      const res = await fetch('/api/backup/realtime?metaOnly=1', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as {
          exists?: boolean;
          meta?: {
            updatedAt?: string;
            dateBs?: string;
            dateAd?: string;
            counts?: Record<string, number>;
            hasXlsx?: boolean;
          };
        };
        if (data.exists && data.meta) {
          status.hasServerBackup = true;
          status.hasServerExcel = Boolean(data.meta.hasXlsx);
          const srvTime = data.meta.updatedAt || '';
          if (!status.lastSavedAt || srvTime > status.lastSavedAt) {
            status.lastSavedAt = srvTime || status.lastSavedAt;
            status.dateBs = data.meta.dateBs || status.dateBs;
            status.dateAd = data.meta.dateAd || status.dateAd;
            status.counts = data.meta.counts || status.counts;
          }
        }
      }
    }
  } catch {
    // offline
  }

  return status;
}

export async function tryAutoRestoreOnAppOpen(): Promise<{
  restored: boolean;
  source?: 'server' | 'localStorage' | 'snapshot';
  dateBs?: string;
  dateAd?: string;
  counts?: Record<string, number>;
}> {
  if (!isRealtimeAutoBackupEnabled()) return { restored: false };

  const [existingUsers, existingSettings] = await Promise.all([
    db.getAll('users'),
    db.get('shopSettings', 'default'),
  ]);
  // Never overwrite an already populated database on startup
  if (existingUsers.length > 0 && existingSettings?.setupCompleted) {
    return { restored: false };
  }

  const candidates: Array<{ source: 'server' | 'localStorage' | 'snapshot'; payload: FullBackupPayload }> = [];

  // 1. Server real-time backup file (data/backups/latest-backup.json)
  if (typeof fetch !== 'undefined') {
    try {
      const res = await fetch('/api/backup/realtime', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { exists?: boolean; payload?: FullBackupPayload | null };
        if (data.exists && data.payload && payloadHasMeaningfulData(data.payload)) {
          candidates.push({ source: 'server', payload: normalizePayloadDatasets(data.payload) });
        }
      }
    } catch {
      // Offline — continue checking local backups
    }
  }

  // 2. Browser localStorage real-time backup
  try {
    const lsRaw = localStorage.getItem(REALTIME_BACKUP_LS_KEY);
    if (lsRaw) {
      const parsed = JSON.parse(lsRaw) as FullBackupPayload;
      if (payloadHasMeaningfulData(parsed)) {
        candidates.push({ source: 'localStorage', payload: normalizePayloadDatasets(parsed) });
      }
    }
  } catch {
    // ignore
  }

  // 3. IndexedDB rolling snapshot
  try {
    const snap = await db.get('backupSnapshots', REALTIME_SNAPSHOT_ID);
    if (snap?.dataJson) {
      const parsed = JSON.parse(snap.dataJson) as FullBackupPayload;
      if (payloadHasMeaningfulData(parsed)) {
        candidates.push({ source: 'snapshot', payload: normalizePayloadDatasets(parsed) });
      }
    }
  } catch {
    // ignore
  }

  if (candidates.length === 0) return { restored: false };

  candidates.sort((a, b) => (b.payload.exportedAt || '').localeCompare(a.payload.exportedAt || ''));
  const best = candidates[0];

  const { restoredCounts } = await restoreSelectedDatasets({
    payload: best.payload,
    selectedKeys: ALL_BACKUP_DATASET_KEYS,
    skipPreBackup: true,
    user: { id: 'auto_restore', fullName: 'Auto Restore on Open', role: 'owner' },
  });

  return {
    restored: true,
    source: best.source,
    dateBs: best.payload.dateBs,
    dateAd: best.payload.dateAd,
    counts: restoredCounts,
  };
}

export interface BackupFolderFileEntry {
  name: string;
  ext: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface BackupFolderInfo {
  supported: boolean;
  defaultDir: string;
  customDir: string;
  activeDir: string;
  files: BackupFolderFileEntry[];
}

export function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function getBackupFolderInfo(): Promise<BackupFolderInfo> {
  if (typeof fetch === 'undefined' || typeof window === 'undefined') {
    return { supported: false, defaultDir: '', customDir: '', activeDir: '', files: [] };
  }
  try {
    const res = await fetch('/api/backup/folder', { cache: 'no-store' });
    if (!res.ok) {
      return { supported: false, defaultDir: '', customDir: '', activeDir: '', files: [] };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      defaultDir?: string;
      customDir?: string;
      activeDir?: string;
      files?: BackupFolderFileEntry[];
    };
    if (!data.ok) {
      return { supported: false, defaultDir: '', customDir: '', activeDir: '', files: [] };
    }
    return {
      supported: true,
      defaultDir: data.defaultDir || '',
      customDir: data.customDir || '',
      activeDir: data.activeDir || data.defaultDir || '',
      files: Array.isArray(data.files) ? data.files : [],
    };
  } catch {
    return { supported: false, defaultDir: '', customDir: '', activeDir: '', files: [] };
  }
}

export async function setBackupFolderPath(folderPath: string): Promise<{
  ok: boolean;
  activeDir?: string;
  customDir?: string;
  files?: BackupFolderFileEntry[];
  error?: string;
}> {
  if (typeof fetch === 'undefined' || typeof window === 'undefined') {
    return { ok: false, error: 'Local server not available' };
  }
  try {
    const res = await fetch('/api/backup/folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderPath }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      activeDir?: string;
      customDir?: string;
      files?: BackupFolderFileEntry[];
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'Could not set backup folder' };
    }
    return {
      ok: true,
      activeDir: data.activeDir || '',
      customDir: data.customDir || '',
      files: Array.isArray(data.files) ? data.files : [],
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function saveFileToServerBackupFolder(
  fileName: string,
  bytes: Uint8Array
): Promise<{ ok: boolean; fullPath?: string; folderPath?: string }> {
  if (typeof fetch === 'undefined' || typeof window === 'undefined') {
    return { ok: false };
  }
  try {
    const res = await fetch('/api/backup/save-to-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName,
        base64Data: uint8ToBase64(bytes),
      }),
    });
    if (!res.ok) return { ok: false };
    const data = (await res.json()) as { ok?: boolean; fullPath?: string; folderPath?: string };
    return { ok: Boolean(data.ok), fullPath: data.fullPath, folderPath: data.folderPath };
  } catch {
    return { ok: false };
  }
}

export async function fetchBackupFileFromFolder(fileName: string): Promise<Uint8Array> {
  const res = await fetch(`/api/backup/folder/file?name=${encodeURIComponent(fileName)}`, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Could not load "${fileName}" from backup folder`);
  }
  return new Uint8Array(await res.arrayBuffer());
}



