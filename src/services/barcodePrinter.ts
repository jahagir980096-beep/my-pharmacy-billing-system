import { appendAuditLog, db, enqueueSyncRecord } from '../db/database';
import type { Language, Medicine, ShopSettings, User } from '../types';
import { romanizedToNepali } from '../utils/nepaliTransliterate';
import {
  DEFAULT_PRICE_CODE_CIPHER,
  encodePriceCode,
  formatPriceCodeLegend,
  isValidPriceCodeCipher,
  normalizePriceCodeCipher,
} from '../utils/priceCode';
import { roundMoney } from '../utils/unitConversion';
import { escHtml } from './receiptRenderer';
import { openModal, showToast } from '../ui/helpers';

// ISO/IEC 15417 Code-128 Bar/Space Width Patterns (indices 0..106)
// Every pattern 0..105 sums to 11 modules (6 widths: B S B S B S); stop (106) sums to 13 modules (7 widths).
const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', // 0-9
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', // 10-19
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', // 20-29
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', // 30-39
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', // 40-49
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', // 50-59
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', // 60-69
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', // 70-79
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', // 80-89
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', // 90-99
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112', // 100-106 (104=Start B, 106=Stop)
];

/**
 * Encodes printable ASCII text using Code-128 Set B and returns a crisp, offline SVG barcode.
 */
export function generateCode128Svg(rawValue: string, opts?: { height?: number; quietZone?: number }): string {
  const height = opts?.height ?? 38;
  const quiet = opts?.quietZone ?? 6;
  const sanitized = (rawValue || '').replace(/[^\x20-\x7e]/g, '').trim() || '000000';

  const codes: number[] = [104]; // Start Code B
  let checksum = 104;
  for (let i = 0; i < sanitized.length; i++) {
    const val = sanitized.charCodeAt(i) - 32;
    codes.push(val);
    checksum += val * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop

  const rects: string[] = [];
  let x = quiet;
  for (const code of codes) {
    const pat = CODE128_PATTERNS[code];
    for (let j = 0; j < pat.length; j++) {
      const w = Number(pat[j]);
      if (j % 2 === 0) {
        rects.push(`<rect x="${x}" y="0" width="${w}" height="${height}" fill="#000000"/>`);
      }
      x += w;
    }
  }
  const totalW = x + quiet;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${height}" width="100%" height="${height}" preserveAspectRatio="none" shape-rendering="crispEdges"><rect width="${totalW}" height="${height}" fill="#ffffff"/>${rects.join('')}</svg>`;
}

export type LabelSizePreset = '52x25' | '38x25' | '40x30' | 'a4_grid';
export type LabelPriceMode = 'auto' | 'mrp' | 'piece' | 'strip' | 'box' | 'none';
export type LabelUnitMode = 'piece' | 'strip' | 'box' | 'box_and_strip';
export type SingleUnitKind = 'piece' | 'strip' | 'box';

export interface BarcodeLabelItem {
  medicineId: string;
  name: string;
  nameNe?: string;
  strength?: string;
  barcode: string;
  boxBarcode?: string;
  stripBarcode?: string;
  batchNumber?: string;
  expiryDate?: string;
  baseUnitName: string;
  mrp: number;
  piecePrice: number;
  stripPrice: number;
  boxPrice: number;
  purchasePricePiece?: number;
  purchasePriceBox?: number;
  stripsPerBox?: number;
  piecesPerStrip?: number;
  piecesPerBox?: number;
  hasStrip: boolean;
  hasBox: boolean;
  defaultCopies: number;
  defaultStripCopies?: number;
  missingBarcode?: boolean;
  missingBoxBarcode?: boolean;
  missingStripBarcode?: boolean;
}

interface LabelRowState {
  itemIndex: number;
  unitKind: SingleUnitKind;
  medicineId: string;
  name: string;
  nameNe: string;
  strength: string;
  baseUnitName: string;
  barcode: string;
  batchNumber: string;
  expiryDate: string;
  sellingPrice: number;
  mrp: number;
  costAmount: number;
  copies: number;
  missingBarcode: boolean;
  packNote: string;
}

export function deriveAutoUnitPrices(med: {
  hasBox: boolean;
  hasStrip: boolean;
  stripsPerBox?: number;
  piecesPerStrip?: number;
  piecesPerBox?: number;
  boxPrice?: number;
  stripPrice?: number;
  piecePrice?: number;
  mrp?: number;
  purchasePricePiece?: number;
  purchasePriceBox?: number;
}): {
  piecePrice: number;
  stripPrice: number;
  boxPrice: number;
  costPiece: number;
  costStrip: number;
  costBox: number;
} {
  const spb = Math.max(1, med.stripsPerBox || 1);
  const pps = Math.max(1, med.piecesPerStrip || 1);
  const ppb = Math.max(1, med.piecesPerBox || (med.hasStrip ? spb * pps : 1));
  const piecePrice = roundMoney(med.piecePrice || 0);
  const stripPrice = med.hasStrip
    ? roundMoney(med.stripPrice && med.stripPrice > 0 ? med.stripPrice : piecePrice * pps)
    : 0;
  const boxPrice = med.hasBox
    ? roundMoney(
        med.boxPrice && med.boxPrice > 0
          ? med.boxPrice
          : med.hasStrip && stripPrice > 0
          ? stripPrice * spb
          : piecePrice * ppb
      )
    : 0;
  const costPiece = roundMoney(
    med.purchasePricePiece && med.purchasePricePiece > 0
      ? med.purchasePricePiece
      : med.purchasePriceBox && med.purchasePriceBox > 0
      ? med.purchasePriceBox / ppb
      : 0
  );
  const costStrip = med.hasStrip ? roundMoney(costPiece * pps) : 0;
  const costBox = med.hasBox
    ? roundMoney(med.purchasePriceBox && med.purchasePriceBox > 0 ? med.purchasePriceBox : costPiece * ppb)
    : 0;
  return { piecePrice, stripPrice, boxPrice, costPiece, costStrip, costBox };
}

/**
 * Generates clearly distinct, 100% numeric barcodes for the SAME single medicine:
 * - Piece / Base : 890xxxxxxxxxx  (e.g. 8901234567890)
 * - Strip (पत्ता): 891xxxxxxxxxx  (same core digits, prefix 891 -> zero confusion with Box!)
 * - Box (बक्स)   : 892xxxxxxxxxx  (same core digits, prefix 892 -> zero confusion with Strip!)
 * Preserves any manually entered custom barcodes untouched.
 */
export function deriveDistinctUnitBarcodes(med: {
  id: string;
  name: string;
  barcode?: string;
  stripBarcode?: string;
  boxBarcode?: string;
}): {
  pieceBarcode: string;
  stripBarcode: string;
  boxBarcode: string;
  isAutoPiece: boolean;
  isAutoStrip: boolean;
  isAutoBox: boolean;
} {
  const existingBase = (med.barcode || '').trim();
  const idDigits = med.id.replace(/[^0-9]/g, '').slice(-8).padStart(8, '0');
  const chk = String(Math.abs(med.name.split('').reduce((s, c) => s + c.charCodeAt(0), 0)) % 100).padStart(2, '0');
  const autoCore10 = `${idDigits}${chk}`;

  const pieceBarcode = existingBase || `890${autoCore10}`;
  const existingNumeric = pieceBarcode.replace(/\D/g, '');
  const core10 = existingNumeric.length >= 10 ? existingNumeric.slice(-10) : autoCore10;

  const manualStrip = (med.stripBarcode || '').trim();
  const manualBox = (med.boxBarcode || '').trim();

  const stripBarcode = manualStrip || `891${core10}`;
  const boxBarcode = manualBox || `892${core10}`;

  return {
    pieceBarcode,
    stripBarcode,
    boxBarcode,
    isAutoPiece: !existingBase,
    isAutoStrip: !manualStrip,
    isAutoBox: !manualBox,
  };
}

export function generateFreshUnitBarcodeSet(): {
  pieceBarcode: string;
  stripBarcode: string;
  boxBarcode: string;
} {
  const core10 = String(Math.floor(1000000000 + Math.random() * 9000000000));
  return {
    pieceBarcode: `890${core10}`,
    stripBarcode: `891${core10}`,
    boxBarcode: `892${core10}`,
  };
}

export function medicineToLabelItem(
  med: Medicine,
  opts?: {
    batchNumber?: string;
    expiryDate?: string;
    defaultCopies?: number;
    defaultStripCopies?: number;
    mrp?: number;
    piecePrice?: number;
    stripPrice?: number;
    boxPrice?: number;
    purchasePricePiece?: number;
    purchasePriceBox?: number;
  }
): BarcodeLabelItem {
  const codes = deriveDistinctUnitBarcodes(med);
  const autoNe = (med.nameNe || '').trim() || romanizedToNepali(med.name);

  const pieceOverrideChanged =
    opts?.piecePrice !== undefined &&
    opts.piecePrice > 0 &&
    Math.abs(opts.piecePrice - (med.piecePrice || 0)) > 0.0001;

  const costOverrideChanged =
    opts?.purchasePricePiece !== undefined &&
    opts.purchasePricePiece > 0 &&
    Math.abs(opts.purchasePricePiece - (med.purchasePricePiece || 0)) > 0.0001;

  const eff = deriveAutoUnitPrices({
    hasBox: med.hasBox,
    hasStrip: med.hasStrip,
    stripsPerBox: med.stripsPerBox,
    piecesPerStrip: med.piecesPerStrip,
    piecesPerBox: med.piecesPerBox,
    // If piecePrice was updated via opts, recalculate strip/box prices cleanly instead of keeping stale med prices
    boxPrice: opts?.boxPrice !== undefined ? opts.boxPrice : pieceOverrideChanged ? undefined : med.boxPrice,
    stripPrice: opts?.stripPrice !== undefined ? opts.stripPrice : pieceOverrideChanged ? undefined : med.stripPrice,
    piecePrice: opts?.piecePrice ?? med.piecePrice,
    mrp: opts?.mrp ?? med.mrp,
    purchasePricePiece: opts?.purchasePricePiece ?? med.purchasePricePiece,
    purchasePriceBox:
      opts?.purchasePriceBox !== undefined
        ? opts.purchasePriceBox
        : costOverrideChanged
        ? undefined
        : med.purchasePriceBox,
  });

  const resolvedMrp =
    opts?.mrp !== undefined && opts.mrp > 0
      ? opts.mrp
      : pieceOverrideChanged
      ? med.hasStrip
        ? eff.stripPrice
        : eff.piecePrice
      : med.mrp || eff.stripPrice || eff.piecePrice || 0;

  return {
    medicineId: med.id,
    name: med.name,
    nameNe: autoNe,
    strength: med.strength,
    barcode: codes.pieceBarcode,
    boxBarcode: codes.boxBarcode,
    stripBarcode: codes.stripBarcode,
    batchNumber: opts?.batchNumber,
    expiryDate: opts?.expiryDate,
    baseUnitName: med.baseUnitName || 'Piece',
    mrp: resolvedMrp,
    piecePrice: eff.piecePrice,
    stripPrice: eff.stripPrice,
    boxPrice: eff.boxPrice,
    purchasePricePiece: eff.costPiece,
    purchasePriceBox: eff.costBox,
    stripsPerBox: Math.max(1, med.stripsPerBox || 1),
    piecesPerStrip: Math.max(1, med.piecesPerStrip || 1),
    piecesPerBox: Math.max(1, med.piecesPerBox || 1),
    hasStrip: med.hasStrip,
    hasBox: med.hasBox,
    defaultCopies: Math.max(1, Math.floor(opts?.defaultCopies ?? 1)),
    defaultStripCopies: opts?.defaultStripCopies,
    missingBarcode: codes.isAutoPiece,
    missingBoxBarcode: codes.isAutoBox,
    missingStripBarcode: codes.isAutoStrip,
  };
}

function buildRowsForMode(items: BarcodeLabelItem[], unitMode: LabelUnitMode): LabelRowState[] {
  const rows: LabelRowState[] = [];
  const makeRow = (it: BarcodeLabelItem, idx: number, kind: SingleUnitKind, overrideCopies?: number): LabelRowState => {
    const derived = deriveAutoUnitPrices(it);
    const baseCode = (it.barcode || '').trim() || '8900000000000';
    const numericCore = baseCode.replace(/\D/g, '');
    const core10 = numericCore.length >= 10 ? numericCore.slice(-10) : numericCore.padStart(10, '0');
    const barcode =
      kind === 'box'
        ? (it.boxBarcode || '').trim() || `892${core10}`
        : kind === 'strip'
        ? (it.stripBarcode || '').trim() || `891${core10}`
        : baseCode;
    const sellingPrice =
      kind === 'box' ? derived.boxPrice : kind === 'strip' ? derived.stripPrice : derived.piecePrice;
    const costAmount =
      kind === 'box' ? derived.costBox : kind === 'strip' ? derived.costStrip : derived.costPiece;
    const spb = Math.max(1, it.stripsPerBox || 1);
    const pps = Math.max(1, it.piecesPerStrip || 1);
    const ppb = Math.max(1, it.piecesPerBox || 1);
    const packNote =
      kind === 'box'
        ? it.hasStrip
          ? `1 Box = ${spb} पत्ता (${ppb} pcs)`
          : `1 Box = ${ppb} ${it.baseUnitName}`
        : kind === 'strip'
        ? `1 पत्ता = ${pps} ${it.baseUnitName}`
        : `1 ${it.baseUnitName}`;
    const copies =
      overrideCopies !== undefined
        ? Math.max(0, Math.floor(overrideCopies))
        : Math.max(1, Math.floor(it.defaultCopies || 1));

    return {
      itemIndex: idx,
      unitKind: kind,
      medicineId: it.medicineId,
      name: it.name,
      nameNe: (it.nameNe || '').trim() || romanizedToNepali(it.name),
      strength: it.strength || '',
      baseUnitName: it.baseUnitName || 'Pc',
      barcode,
      batchNumber: it.batchNumber || '',
      expiryDate: it.expiryDate || '',
      sellingPrice,
      mrp: it.mrp || sellingPrice,
      costAmount,
      copies,
      missingBarcode:
        kind === 'box'
          ? Boolean(it.missingBoxBarcode)
          : kind === 'strip'
          ? Boolean(it.missingStripBarcode)
          : Boolean(it.missingBarcode),
      packNote,
    };
  };

  items.forEach((it, idx) => {
    if (unitMode === 'box_and_strip') {
      if (it.hasBox) rows.push(makeRow(it, idx, 'box', it.defaultCopies));
      if (it.hasStrip) {
        const autoStripCopies =
          it.defaultStripCopies !== undefined
            ? it.defaultStripCopies
            : it.hasBox
            ? Math.max(1, it.defaultCopies * Math.max(1, it.stripsPerBox || 1))
            : it.defaultCopies;
        rows.push(makeRow(it, idx, 'strip', autoStripCopies));
      }
      if (!it.hasBox && !it.hasStrip) {
        rows.push(makeRow(it, idx, 'piece', it.defaultCopies));
      }
    } else if (unitMode === 'box') {
      rows.push(makeRow(it, idx, it.hasBox ? 'box' : it.hasStrip ? 'strip' : 'piece', it.defaultCopies));
    } else if (unitMode === 'strip') {
      const stripCopies =
        it.defaultStripCopies !== undefined ? it.defaultStripCopies : it.defaultCopies;
      rows.push(makeRow(it, idx, it.hasStrip ? 'strip' : 'piece', stripCopies));
    } else {
      rows.push(makeRow(it, idx, 'piece', it.defaultCopies));
    }
  });
  return rows;
}

function getRowSellingPriceText(row: LabelRowState, mode: LabelPriceMode, currencySymbol: string): string {
  if (mode === 'none') return '';
  if (mode === 'mrp') {
    const val = row.unitKind === 'box' || row.unitKind === 'strip' ? row.sellingPrice : row.mrp || row.sellingPrice;
    const prefix = row.unitKind === 'box' ? 'BOX ' : row.unitKind === 'strip' ? 'STRIP ' : 'MRP ';
    return val > 0 ? `${prefix}${currencySymbol}${val.toFixed(2)}` : '';
  }
  if (mode === 'auto') {
    const prefix = row.unitKind === 'box' ? 'BOX ' : row.unitKind === 'strip' ? 'STRIP ' : 'MRP ';
    return row.sellingPrice > 0 ? `${prefix}${currencySymbol}${row.sellingPrice.toFixed(2)}` : '';
  }
  if (mode === 'box' || mode === 'strip' || mode === 'piece') {
    const label = mode === 'box' ? 'BOX' : mode === 'strip' ? 'STRIP' : 'MRP';
    return row.sellingPrice > 0 ? `${label} ${currencySymbol}${row.sellingPrice.toFixed(2)}` : '';
  }
  return '';
}

function getRowCostCode(row: LabelRowState, showPriceCode: boolean, cipher: string): string {
  if (!showPriceCode || row.costAmount <= 0) return '';
  return encodePriceCode(row.costAmount, cipher);
}

function buildLabelCardHtml(
  row: LabelRowState,
  opts: {
    shopName: string;
    showShop: boolean;
    showBatchExp: boolean;
    showNepali: boolean;
    showPriceCode: boolean;
    cipher: string;
    priceMode: LabelPriceMode;
    currencySymbol: string;
    svgHeight: number;
    compact: boolean;
  }
): string {
  // ONLY Selling Price is printed for customers. Numeric cost is NEVER printed — only optional secret Price Code!
  const priceStr = getRowSellingPriceText(row, opts.priceMode, opts.currencySymbol);
  const costCode = getRowCostCode(row, opts.showPriceCode, opts.cipher);
  const unitBadgeHtml =
    row.unitKind === 'box'
      ? `<span class="bc-utag box">■ BOX</span>`
      : row.unitKind === 'strip'
      ? `<span class="bc-utag strip">□ STRIP</span>`
      : `<span class="bc-utag pc">PC</span>`;
  const fullNameEn = `${row.name}${row.strength ? ` ${row.strength}` : ''}`;
  const nameNe = opts.showNepali ? row.nameNe : '';
  const displayTitle = nameNe && nameNe !== row.name ? `${fullNameEn} • ${nameNe}` : fullNameEn;
  const metaParts: string[] = [];
  if (opts.showBatchExp && row.batchNumber) metaParts.push(`B:${row.batchNumber}`);
  if (opts.showBatchExp && row.expiryDate) metaParts.push(`E:${row.expiryDate.slice(2, 7)}`);
  const svg = generateCode128Svg(row.barcode, { height: opts.svgHeight, quietZone: 5 });
  const rightFooter =
    priceStr || costCode
      ? `<span class="bc-price-wrap">${priceStr ? `<strong class="bc-price">${escHtml(priceStr)}</strong>` : ''}${costCode ? `<span class="bc-pcode">${escHtml(costCode)}</span>` : ''}</span>`
      : '';

  return `
    <div class="bc-label ${opts.compact ? 'compact' : ''}">
      ${opts.showShop && opts.shopName ? `<div class="bc-shop">${escHtml(opts.shopName)}</div>` : ''}
      <div class="bc-name-row"><span class="bc-name">${escHtml(displayTitle)}</span>${unitBadgeHtml}</div>
      <div class="bc-svg-wrap">${svg}</div>
      <div class="bc-code">${escHtml(row.barcode)}</div>
      <div class="bc-foot">
        <span class="bc-meta">${escHtml(metaParts.join(' '))}</span>
        ${rightFooter}
      </div>
    </div>`;
}

function printLabelsViaIframe(htmlDoc: string): void {
  const existing = document.getElementById('barcode-print-iframe');
  if (existing) existing.remove();
  const iframe = document.createElement('iframe');
  iframe.id = 'barcode-print-iframe';
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc) {
    showToast('Could not open print frame', 'err');
    return;
  }
  doc.open();
  doc.write(htmlDoc);
  doc.close();

  const trigger = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } catch {
      showToast('Print dialog failed — check printer connection', 'err');
    }
    setTimeout(() => iframe.remove(), 30000);
  };
  setTimeout(trigger, 180);
}

function buildPrintDocument(
  expandedRows: LabelRowState[],
  preset: LabelSizePreset,
  opts: {
    shopName: string;
    showShop: boolean;
    showBatchExp: boolean;
    showNepali: boolean;
    showPriceCode: boolean;
    cipher: string;
    priceMode: LabelPriceMode;
    currencySymbol: string;
  }
): string {
  const dims =
    preset === '52x25'
      ? { w: '52mm', h: '25mm', pad: '1.4mm 2mm', svgH: 26, compact: true }
      : preset === '38x25'
      ? { w: '38mm', h: '25mm', pad: '1.2mm 1.5mm', svgH: 24, compact: true }
      : preset === '40x30'
      ? { w: '40mm', h: '30mm', pad: '1.6mm 2mm', svgH: 30, compact: false }
      : { w: '63mm', h: '27mm', pad: '2mm 2.5mm', svgH: 32, compact: false };

  const cards = expandedRows
    .map((row) =>
      buildLabelCardHtml(row, {
        ...opts,
        svgHeight: dims.svgH,
        compact: dims.compact,
      })
    )
    .join('');

  const pageCss =
    preset === 'a4_grid'
      ? `
      @page { size: A4 portrait; margin: 6mm; }
      body { margin: 0; font-family: Arial, Helvetica, sans-serif; background: #fff; }
      .sheet { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3mm; }
      .bc-label { border: 0.4pt dashed #94a3b8; border-radius: 1.5mm; padding: ${dims.pad}; height: ${dims.h}; box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between; overflow: hidden; break-inside: avoid; page-break-inside: avoid; }
    `
      : `
      @page { size: ${dims.w} ${dims.h}; margin: 0; }
      body { margin: 0; font-family: Arial, Helvetica, sans-serif; background: #fff; }
      .sheet { display: block; }
      .bc-label { width: ${dims.w}; height: ${dims.h}; padding: ${dims.pad}; box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between; overflow: hidden; page-break-after: always; break-after: page; }
      .bc-label:last-child { page-break-after: auto; break-after: auto; }
    `;

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8" /><title>Barcode Labels</title>
<style>
  ${pageCss}
  .bc-shop { font-size: 5.8pt; font-weight: 700; text-align: center; text-transform: uppercase; letter-spacing: 0.2pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #111; line-height: 1.05; }
  .bc-name-row { display: flex; align-items: center; justify-content: center; gap: 1.2mm; overflow: hidden; }
  .bc-name { font-size: 6.8pt; font-weight: 900; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000; line-height: 1.1; min-width: 0; }
  .bc-label.compact .bc-name { font-size: 6.2pt; }
  .bc-utag { font-size: 5pt; font-weight: 900; padding: 0.3mm 1mm; border-radius: 0.6mm; flex-shrink: 0; line-height: 1; letter-spacing: 0.2pt; }
  .bc-utag.box { background: #000; color: #fff; }
  .bc-utag.strip { background: #fff; color: #000; border: 0.5pt solid #000; }
  .bc-utag.pc { background: #fff; color: #333; border: 0.3pt dashed #666; }
  .bc-svg-wrap { width: 100%; display: flex; align-items: center; justify-content: center; flex: 1; min-height: 8mm; margin: 0.4mm 0; }
  .bc-svg-wrap svg { width: 96%; height: 100%; max-height: 11mm; }
  .bc-code { font-family: "Courier New", monospace; font-size: 6pt; font-weight: 700; text-align: center; letter-spacing: 0.5pt; color: #000; line-height: 1; }
  .bc-foot { display: flex; justify-content: space-between; align-items: center; gap: 1mm; font-size: 5.5pt; line-height: 1.05; color: #000; margin-top: 0.4mm; white-space: nowrap; overflow: hidden; }
  .bc-meta { font-family: "Courier New", monospace; font-size: 5pt; font-weight: 700; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .bc-price-wrap { display: inline-flex; align-items: center; gap: 1mm; flex-shrink: 0; }
  .bc-price { font-size: 5.9pt; font-weight: 900; flex-shrink: 0; }
  .bc-pcode { font-family: "Courier New", monospace; font-size: 5.2pt; font-weight: 900; color: #000; flex-shrink: 0; letter-spacing: 0.2pt; }
</style>
</head><body><div class="sheet">${cards}</div></body></html>`;
}

export function openBarcodePrintModal(params: {
  items: BarcodeLabelItem[];
  settings: ShopSettings;
  lang: Language;
  user?: User;
  title?: string;
  defaultUnitMode?: LabelUnitMode;
}): void {
  const { settings, lang, user } = params;
  const currencySymbol = settings.currencySymbol || 'Rs.';
  const shopNameEn = settings.pharmacyName || '';
  const shopNameNe = (settings.pharmacyNameNe || '').trim() || (shopNameEn ? romanizedToNepali(shopNameEn) : '');
  const getDisplayShop = (includeNe: boolean) =>
    includeNe && shopNameNe && shopNameNe !== shopNameEn ? `${shopNameNe} | ${shopNameEn}` : shopNameEn;

  if (params.items.length === 0) {
    showToast(lang === 'ne' ? 'प्रिन्ट गर्ने सामान छैन।' : 'No items selected for barcode print.', 'err');
    return;
  }

  let preset: LabelSizePreset = '52x25'; // Default: Zebra GC420t 52x25 mm
  let unitMode: LabelUnitMode =
    params.defaultUnitMode || (params.items.some((i) => i.hasBox && i.hasStrip) ? 'box_and_strip' : 'piece');
  let priceMode: LabelPriceMode = 'auto';
  let showShop = true;
  let showBatchExp = true;
  let showNepali = true;
  let showPriceCode = settings.showPriceCodeOnLabel !== false;
  let activeCipher = normalizePriceCodeCipher(settings.priceCodeCipher || DEFAULT_PRICE_CODE_CIPHER);

  let rowsState: LabelRowState[] = buildRowsForMode(params.items, unitMode);

  openModal({
    title:
      params.title ||
      `🏷 ${lang === 'ne' ? 'बारकोड लेबल प्रिन्ट (Box / पत्ता / Secret Price Code)' : 'Print Barcode Labels (Box / Strip / Secret Price Code)'}`,
    size: 'lg',
    bodyHtml: `
      <div class="grid" style="gap:10px;">
        <div class="card-pink grid grid-4" style="gap:8px;padding:10px 12px;">
          <div class="field">
            <label>Label Size / Printer</label>
            <select id="bp-size" class="select">
              <option value="52x25" selected>Zebra GC420t — 52 × 25 mm</option>
              <option value="38x25">Thermal Roll — 38 × 25 mm</option>
              <option value="40x30">Thermal Roll — 40 × 30 mm</option>
              <option value="a4_grid">A4 Sticker Sheet (3 × 10 grid)</option>
            </select>
          </div>
          <div class="field">
            <label>Unit Label (बक्स / पत्ता)</label>
            <select id="bp-unit-mode" class="select">
              <option value="box_and_strip" ${unitMode === 'box_and_strip' ? 'selected' : ''}>Box + Strip (बक्स और पत्ता दोनों)</option>
              <option value="box" ${unitMode === 'box' ? 'selected' : ''}>Box Only (सिर्फ बक्स)</option>
              <option value="strip" ${unitMode === 'strip' ? 'selected' : ''}>Strip Only (सिर्फ पत्ता)</option>
              <option value="piece" ${unitMode === 'piece' ? 'selected' : ''}>Piece / Base Unit (सिर्फ पिस)</option>
            </select>
          </div>
          <div class="field">
            <label>Selling Price on Label</label>
            <select id="bp-price" class="select">
              <option value="auto" selected>Auto (Unit Selling Price)</option>
              <option value="mrp">MRP</option>
              <option value="none">Hide Price</option>
            </select>
          </div>
          <div class="field" style="justify-content:flex-end;">
            <div style="display:flex;flex-wrap:wrap;gap:8px;padding-bottom:4px;font-size:11.5px;font-weight:700;">
              <label style="display:flex;align-items:center;gap:4px;"><input type="checkbox" id="bp-shop" checked style="accent-color:#db2777;" /> Shop</label>
              <label style="display:flex;align-items:center;gap:4px;"><input type="checkbox" id="bp-meta" checked style="accent-color:#db2777;" /> B/E</label>
              <label style="display:flex;align-items:center;gap:4px;"><input type="checkbox" id="bp-ne" checked style="accent-color:#db2777;" /> नेपाली</label>
              <label style="display:flex;align-items:center;gap:4px;" title="Print secret cost code instead of numeric cost"><input type="checkbox" id="bp-pcode-chk" ${showPriceCode ? 'checked' : ''} style="accent-color:#db2777;" /> Price Code</label>
            </div>
          </div>
        </div>

        <!-- Secret 10-Letter Cost Price Code Bar -->
        <div class="card" style="padding:8px 12px;background:#fffbeb;border:1px solid #fde68a;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
          <div style="font-size:11.5px;color:#92400e;">
            <strong>🔑 Secret Cost Price Code (ग्राहकलाई Selling Price मात्र देखिन्छ — Cost गुप्त कोडमा):</strong>
            <div id="bp-cipher-legend" class="mono" style="font-size:10.5px;margin-top:2px;font-weight:800;">${escHtml(formatPriceCodeLegend(activeCipher))}</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <input id="bp-cipher-inp" class="input mono" maxlength="10" style="width:128px;padding:4px 7px;text-transform:uppercase;font-weight:900;letter-spacing:1.2px;" value="${escHtml(activeCipher)}" title="10 unique letters for digits 1234567890" />
            <button type="button" id="bp-cipher-save" class="btn btn-soft btn-sm">Save Code</button>
          </div>
        </div>

        <div id="bp-save-bar" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;font-size:11.5px;">
          <span style="color:#475569;">एक ही सामान, एक ही स्टॉक — अलग-अलग पहचान वाला बारकोड: <strong class="mono">890…</strong> (PC) • <strong class="mono">891…</strong> (□ STRIP / पत्ता) • <strong class="mono">892…</strong> (■ BOX / बक्स)</span>
          <button type="button" id="bp-save-codes" class="btn btn-outline btn-sm">💾 Save Barcodes to Medicines</button>
        </div>

        <div class="table-wrap" style="max-height:220px;overflow-y:auto;">
          <table class="data-table">
            <thead>
              <tr>
                <th>Item / Unit</th>
                <th>Barcode Value</th>
                <th>Sell Price (Label)</th>
                <th>Cost → Secret Code</th>
                <th style="width:110px;">Copies</th>
              </tr>
            </thead>
            <tbody id="bp-rows-body"></tbody>
          </table>
        </div>

        <div class="card" style="background:#f8fafc;padding:10px 12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <strong style="font-size:12px;color:#475569;">Live Label Preview (ग्राहकले देख्ने लेबल — Cost लुकाइएको)</strong>
            <span id="bp-total-count" class="badge badge-pink"></span>
          </div>
          <div id="bp-preview-host" style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center;align-items:center;"></div>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-outline" data-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" id="bp-print-now">🖨 ${lang === 'ne' ? 'बारकोड प्रिन्ट गर्नुहोस्' : 'Print Barcodes'}</button>
    `,
    onMount(root, close) {
      root.querySelector('[data-cancel]')?.addEventListener('click', close);
      const sizeSel = root.querySelector('#bp-size') as HTMLSelectElement;
      const unitModeSel = root.querySelector('#bp-unit-mode') as HTMLSelectElement;
      const priceSel = root.querySelector('#bp-price') as HTMLSelectElement;
      const shopChk = root.querySelector('#bp-shop') as HTMLInputElement;
      const metaChk = root.querySelector('#bp-meta') as HTMLInputElement;
      const neChk = root.querySelector('#bp-ne') as HTMLInputElement;
      const pcodeChk = root.querySelector('#bp-pcode-chk') as HTMLInputElement;
      const cipherInp = root.querySelector('#bp-cipher-inp') as HTMLInputElement;
      const cipherLegend = root.querySelector('#bp-cipher-legend') as HTMLElement;
      const rowsBody = root.querySelector('#bp-rows-body') as HTMLElement;
      const prevHost = root.querySelector('#bp-preview-host') as HTMLElement;
      const countBadge = root.querySelector('#bp-total-count') as HTMLElement;

      const renderPreview = () => {
        const totalLabels = rowsState.reduce((s, r) => s + Math.max(0, r.copies), 0);
        countBadge.textContent = `${totalLabels} label${totalLabels === 1 ? '' : 's'} to print`;

        const previewRows = rowsState.filter((r) => r.copies > 0).slice(0, 4);
        const wPx = preset === '52x25' ? 196 : preset === '38x25' ? 150 : preset === '40x30' ? 162 : 210;
        const hPx = preset === '52x25' ? 95 : preset === '38x25' ? 95 : preset === '40x30' ? 114 : 98;
        const dispShop = getDisplayShop(showNepali);

        if (previewRows.length === 0) {
          prevHost.innerHTML = `<div style="color:#94a3b8;font-size:12px;padding:12px;">Set copies &gt; 0 to preview labels.</div>`;
          return;
        }
        prevHost.innerHTML = previewRows
          .map((row) => {
            const unitBadge =
              row.unitKind === 'box'
                ? `<span style="background:#000;color:#fff;font-size:7px;font-weight:900;padding:1px 4px;border-radius:3px;flex-shrink:0;">■ BOX</span>`
                : row.unitKind === 'strip'
                ? `<span style="background:#fff;color:#000;border:1px solid #000;font-size:7px;font-weight:900;padding:0px 3px;border-radius:3px;flex-shrink:0;">□ STRIP</span>`
                : `<span style="background:#fff;color:#334155;border:1px dashed #64748b;font-size:7px;font-weight:800;padding:0px 3px;border-radius:3px;flex-shrink:0;">PC</span>`;
            const fullEn = `${row.name}${row.strength ? ` ${row.strength}` : ''}`;
            const titleStr = showNepali && row.nameNe && row.nameNe !== row.name ? `${fullEn} • ${row.nameNe}` : fullEn;
            const metaParts: string[] = [];
            if (showBatchExp && row.batchNumber) metaParts.push(`B:${row.batchNumber}`);
            if (showBatchExp && row.expiryDate) metaParts.push(`E:${row.expiryDate.slice(2, 7)}`);
            const secretCode = getRowCostCode(row, showPriceCode, activeCipher);
            const priceText = getRowSellingPriceText(row, priceMode, currencySymbol);

            return `
              <div style="width:${wPx}px;height:${hPx}px;background:#fff;border:1.5px solid #cbd5e1;border-radius:6px;padding:5px 7px;box-sizing:border-box;display:flex;flex-direction:column;justify-content:space-between;overflow:hidden;box-shadow:0 2px 6px rgba(15,23,42,0.06);">
                ${showShop && dispShop ? `<div style="font-size:7.6px;font-weight:700;text-align:center;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#334155;">${escHtml(dispShop)}</div>` : ''}
                <div style="display:flex;align-items:center;justify-content:center;gap:4px;overflow:hidden;">
                  <span style="font-size:8.6px;font-weight:900;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#0f172a;min-width:0;">${escHtml(titleStr)}</span>
                  ${unitBadge}
                </div>
                <div style="flex:1;min-height:24px;display:flex;align-items:center;padding:1px 0;">${generateCode128Svg(row.barcode, { height: 28, quietZone: 5 })}</div>
                <div style="font-family:monospace;font-size:8px;font-weight:700;text-align:center;letter-spacing:0.5px;color:#0f172a;">${escHtml(row.barcode)}</div>
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:7.4px;font-weight:700;white-space:nowrap;overflow:hidden;gap:4px;">
                  <span style="font-family:monospace;color:#334155;overflow:hidden;text-overflow:ellipsis;min-width:0;">${escHtml(metaParts.join(' '))}</span>
                  ${
                    priceText || secretCode
                      ? `<span style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0;">
                          ${priceText ? `<strong style="color:#000;">${escHtml(priceText)}</strong>` : ''}
                          ${secretCode ? `<span style="font-family:monospace;font-size:7px;font-weight:900;color:#000;">${escHtml(secretCode)}</span>` : ''}
                        </span>`
                      : ''
                  }
                </div>
              </div>`;
          })
          .join('');
      };

      const renderTable = () => {
        rowsBody.innerHTML = rowsState
          .map((row, idx) => {
            const unitBadge =
              row.unitKind === 'box'
                ? `<span class="badge badge-pink">BOX</span>`
                : row.unitKind === 'strip'
                ? `<span class="badge badge-amber">STRIP / पत्ता</span>`
                : `<span class="badge" style="background:#f1f5f9;color:#334155;">${escHtml(row.baseUnitName)}</span>`;
            const secret = row.costAmount > 0 ? encodePriceCode(row.costAmount, activeCipher) : '—';
            return `<tr>
              <td>
                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                  <strong>${escHtml(row.name)}</strong> ${unitBadge}
                </div>
                <div style="font-size:10.5px;color:#64748b;">${escHtml(row.packNote)}</div>
              </td>
              <td><input type="text" class="input mono" style="padding:4px 7px;font-size:11px;min-width:130px;" data-bc-val="${idx}" value="${escHtml(row.barcode)}" /></td>
              <td class="tabular-nums" style="font-weight:800;color:#0f172a;">${escHtml(getRowSellingPriceText(row, priceMode === 'none' ? 'auto' : priceMode, currencySymbol) || '—')}</td>
              <td class="tabular-nums" style="font-size:11px;">
                ${
                  row.costAmount > 0
                    ? `<span style="color:#64748b;">${currencySymbol}${row.costAmount.toFixed(2)}</span> → <strong class="mono" style="color:#92400e;">${escHtml(secret)}</strong>`
                    : `<span style="color:#94a3b8;">No cost set</span>`
                }
              </td>
              <td><input type="number" min="0" max="500" class="input tabular-nums" style="width:68px;padding:4px 6px;" data-bc-qty="${idx}" value="${row.copies}" /></td>
            </tr>`;
          })
          .join('');

        rowsBody.querySelectorAll<HTMLInputElement>('[data-bc-val]').forEach((inp) => {
          inp.addEventListener('input', () => {
            const idx = Number(inp.dataset.bcVal);
            rowsState[idx].barcode = inp.value.trim() || '000000';
            renderPreview();
          });
        });

        rowsBody.querySelectorAll<HTMLInputElement>('[data-bc-qty]').forEach((inp) => {
          inp.addEventListener('input', () => {
            const idx = Number(inp.dataset.bcQty);
            rowsState[idx].copies = Math.max(0, Math.min(500, Math.floor(Number(inp.value) || 0)));
            renderPreview();
          });
        });
      };

      sizeSel.addEventListener('change', () => {
        preset = sizeSel.value as LabelSizePreset;
        renderPreview();
      });
      unitModeSel.addEventListener('change', () => {
        unitMode = unitModeSel.value as LabelUnitMode;
        rowsState = buildRowsForMode(params.items, unitMode);
        renderTable();
        renderPreview();
      });
      priceSel.addEventListener('change', () => {
        priceMode = priceSel.value as LabelPriceMode;
        renderTable();
        renderPreview();
      });
      shopChk.addEventListener('change', () => {
        showShop = shopChk.checked;
        renderPreview();
      });
      metaChk.addEventListener('change', () => {
        showBatchExp = metaChk.checked;
        renderPreview();
      });
      neChk.addEventListener('change', () => {
        showNepali = neChk.checked;
        renderPreview();
      });
      pcodeChk.addEventListener('change', () => {
        showPriceCode = pcodeChk.checked;
        renderPreview();
      });
      cipherInp.addEventListener('input', () => {
        const cleaned = cipherInp.value.toUpperCase().replace(/[^A-Z0-9!@#$%&*]/g, '').slice(0, 10);
        cipherInp.value = cleaned;
        if (isValidPriceCodeCipher(cleaned)) {
          activeCipher = cleaned;
          cipherLegend.textContent = formatPriceCodeLegend(activeCipher);
          renderTable();
          renderPreview();
        }
      });

      root.querySelector('#bp-cipher-save')?.addEventListener('click', async () => {
        const candidate = cipherInp.value.toUpperCase().trim();
        if (!isValidPriceCodeCipher(candidate)) {
          showToast('Enter exactly 10 unique letters/digits (e.g. ABCDEFGHIJ or BLACKHORSE)', 'err');
          return;
        }
        activeCipher = candidate;
        const currentShop = await db.get('shopSettings', 'default');
        if (currentShop) {
          const updatedShop: ShopSettings = {
            ...currentShop,
            priceCodeCipher: activeCipher,
            showPriceCodeOnLabel: showPriceCode,
            updatedAt: new Date().toISOString(),
            version: (currentShop.version || 1) + 1,
          };
          await db.put('shopSettings', updatedShop);
          await enqueueSyncRecord('shopSettings', updatedShop.id, updatedShop);
          settings.priceCodeCipher = activeCipher;
          settings.showPriceCodeOnLabel = showPriceCode;
        }
        cipherLegend.textContent = formatPriceCodeLegend(activeCipher);
        renderTable();
        renderPreview();
        showToast(`Secret Price Code saved: ${activeCipher}`, 'ok');
      });

      root.querySelector('#bp-save-codes')?.addEventListener('click', async () => {
        let saved = 0;
        const byMed = new Map<string, { barcode?: string; boxBarcode?: string; stripBarcode?: string }>();
        for (const r of rowsState) {
          const entry = byMed.get(r.medicineId) || {};
          if (r.unitKind === 'box') entry.boxBarcode = r.barcode.trim();
          else if (r.unitKind === 'strip') entry.stripBarcode = r.barcode.trim();
          else entry.barcode = r.barcode.trim();
          byMed.set(r.medicineId, entry);
        }
        for (const [medId, codes] of byMed.entries()) {
          const med = await db.get('medicines', medId);
          if (!med) continue;
          const nextBarcode = med.barcode || codes.barcode || '';
          const fallback = deriveDistinctUnitBarcodes({
            id: med.id,
            name: med.name,
            barcode: nextBarcode,
            stripBarcode: codes.stripBarcode || med.stripBarcode,
            boxBarcode: codes.boxBarcode || med.boxBarcode,
          });
          const nextBoxBarcode = fallback.boxBarcode;
          const nextStripBarcode = fallback.stripBarcode;
          if (
            nextBarcode === med.barcode &&
            nextBoxBarcode === (med.boxBarcode || '') &&
            nextStripBarcode === (med.stripBarcode || '')
          ) {
            continue;
          }
          const updated: Medicine = {
            ...med,
            barcode: nextBarcode,
            boxBarcode: nextBoxBarcode,
            stripBarcode: nextStripBarcode,
            updatedAt: new Date().toISOString(),
            version: (med.version || 1) + 1,
          };
          await db.put('medicines', updated);
          await enqueueSyncRecord('medicines', updated.id, updated);
          if (user) {
            await appendAuditLog({
              entityType: 'medicine',
              entityId: updated.id,
              action: 'UPDATE_BARCODE',
              summary: `Saved unit barcodes (Base: ${nextBarcode}, Box: ${nextBoxBarcode}, Strip: ${nextStripBarcode}) for ${updated.name}`,
              beforeData: med,
              afterData: updated,
              user,
            });
          }
          saved++;
        }
        showToast(saved > 0 ? `Saved unit barcodes for ${saved} medicine(s)!` : 'All barcodes are already saved', 'ok');
      });

      root.querySelector('#bp-print-now')?.addEventListener('click', () => {
        const expanded: LabelRowState[] = [];
        for (const r of rowsState) {
          const count = Math.max(0, Math.min(500, Math.floor(r.copies)));
          for (let k = 0; k < count; k++) expanded.push(r);
        }
        if (expanded.length === 0) {
          showToast('Set at least 1 label copy to print', 'err');
          return;
        }
        const doc = buildPrintDocument(expanded, preset, {
          shopName: getDisplayShop(showNepali),
          showShop,
          showBatchExp,
          showNepali,
          showPriceCode,
          cipher: activeCipher,
          priceMode,
          currencySymbol,
        });
        printLabelsViaIframe(doc);
        showToast(`Sending ${expanded.length} barcode label(s) to printer (${preset === '52x25' ? 'Zebra 52×25mm' : preset})`, 'ok');
      });

      renderTable();
      renderPreview();
    },
  });
}
