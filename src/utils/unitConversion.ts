import type { Medicine, SaleUnitMode } from '../types';

export interface UnitConversionConfig {
  hasBox: boolean;
  hasStrip: boolean;
  baseUnitName: string;
  stripsPerBox: number;
  piecesPerStrip: number;
  piecesPerBox: number;
  boxPrice: number;
  stripPrice: number;
  piecePrice: number;
}

export interface UnitQuantityInput {
  mode: SaleUnitMode;
  boxQty: number;
  stripQty: number;
  pieceQty: number;
}

export interface CalculatedSaleUnits {
  boxQty: number;
  stripQty: number;
  pieceQty: number;
  totalPieces: number;
  grossAmount: number;
  displayRate: number;
  unitSummaryEn: string;
  unitSummaryNe: string;
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function normalizeConversion(med: Partial<UnitConversionConfig>): UnitConversionConfig {
  const hasBox = Boolean(med.hasBox ?? true);
  const hasStrip = Boolean(med.hasStrip ?? true);
  const baseUnitName = (med.baseUnitName || 'Tablet').trim() || 'Piece';
  const piecesPerStrip = hasStrip ? Math.max(1, Math.floor(Number(med.piecesPerStrip) || 10)) : 1;
  const stripsPerBox = hasBox && hasStrip ? Math.max(1, Math.floor(Number(med.stripsPerBox) || 10)) : 1;
  const piecesPerBox = hasBox
    ? hasStrip
      ? stripsPerBox * piecesPerStrip
      : Math.max(1, Math.floor(Number(med.piecesPerBox) || 1))
    : 1;

  const piecePrice = Math.max(0, Number(med.piecePrice) || 0);
  const stripPrice = hasStrip
    ? Math.max(0, Number(med.stripPrice) || roundMoney(piecePrice * piecesPerStrip))
    : 0;
  const boxPrice = hasBox
    ? Math.max(0, Number(med.boxPrice) || roundMoney(hasStrip ? stripPrice * stripsPerBox : piecePrice * piecesPerBox))
    : 0;

  return {
    hasBox,
    hasStrip,
    baseUnitName,
    stripsPerBox,
    piecesPerStrip,
    piecesPerBox,
    boxPrice,
    stripPrice,
    piecePrice,
  };
}

export function calculateSaleUnits(
  configInput: Pick<
    Medicine,
    'hasBox' | 'hasStrip' | 'baseUnitName' | 'stripsPerBox' | 'piecesPerStrip' | 'piecesPerBox' | 'boxPrice' | 'stripPrice' | 'piecePrice'
  >,
  qty: UnitQuantityInput
): CalculatedSaleUnits {
  const cfg = normalizeConversion(configInput);

  let boxQty = Math.max(0, Math.floor(Number(qty.boxQty) || 0));
  let stripQty = Math.max(0, Math.floor(Number(qty.stripQty) || 0));
  let pieceQty = Math.max(0, Math.floor(Number(qty.pieceQty) || 0));

  if (!cfg.hasBox) boxQty = 0;
  if (!cfg.hasStrip) stripQty = 0;

  if (qty.mode === 'box') {
    stripQty = 0;
    pieceQty = 0;
  } else if (qty.mode === 'strip') {
    boxQty = 0;
    pieceQty = 0;
  } else if (qty.mode === 'piece') {
    boxQty = 0;
    stripQty = 0;
  }

  const totalPieces = boxQty * cfg.piecesPerBox + stripQty * cfg.piecesPerStrip + pieceQty;
  const grossAmount = roundMoney(boxQty * cfg.boxPrice + stripQty * cfg.stripPrice + pieceQty * cfg.piecePrice);

  let displayRate = cfg.piecePrice;
  if (qty.mode === 'box' && boxQty > 0) displayRate = cfg.boxPrice;
  else if (qty.mode === 'strip' && stripQty > 0) displayRate = cfg.stripPrice;
  else if (qty.mode === 'piece' && pieceQty > 0) displayRate = cfg.piecePrice;
  else if (totalPieces > 0) displayRate = roundMoney(grossAmount / totalPieces);

  const partsEn: string[] = [];
  const partsNe: string[] = [];
  if (boxQty > 0) {
    partsEn.push(`${boxQty} Box`);
    partsNe.push(`${boxQty} बक्स`);
  }
  if (stripQty > 0) {
    partsEn.push(`${stripQty} Strip`);
    partsNe.push(`${stripQty} स्ट्रिप`);
  }
  if (pieceQty > 0) {
    partsEn.push(`${pieceQty} ${cfg.baseUnitName}`);
    partsNe.push(`${pieceQty} ${cfg.baseUnitName}`);
  }

  return {
    boxQty,
    stripQty,
    pieceQty,
    totalPieces,
    grossAmount,
    displayRate,
    unitSummaryEn: partsEn.join(' + ') || `0 ${cfg.baseUnitName}`,
    unitSummaryNe: partsNe.join(' + ') || `0 ${cfg.baseUnitName}`,
  };
}

export function decomposeStockPieces(
  totalPieces: number,
  configInput: Pick<Medicine, 'hasBox' | 'hasStrip' | 'baseUnitName' | 'stripsPerBox' | 'piecesPerStrip' | 'piecesPerBox'>
): { boxes: number; strips: number; pieces: number; formatted: string } {
  const cfg = normalizeConversion(configInput);
  let remaining = Math.max(0, Math.floor(totalPieces));
  let boxes = 0;
  let strips = 0;

  if (cfg.hasBox && cfg.piecesPerBox > 1) {
    boxes = Math.floor(remaining / cfg.piecesPerBox);
    remaining %= cfg.piecesPerBox;
  }
  if (cfg.hasStrip && cfg.piecesPerStrip > 1) {
    strips = Math.floor(remaining / cfg.piecesPerStrip);
    remaining %= cfg.piecesPerStrip;
  }
  const pieces = remaining;

  const parts: string[] = [];
  if (boxes > 0) parts.push(`${boxes} Box`);
  if (strips > 0) parts.push(`${strips} Strip`);
  if (pieces > 0 || parts.length === 0) parts.push(`${pieces} ${cfg.baseUnitName}`);

  return {
    boxes,
    strips,
    pieces,
    formatted: `${parts.join(', ')} (${Math.max(0, Math.floor(totalPieces))} pcs)`,
  };
}

export function calculatePurchasePieces(
  configInput: Pick<Medicine, 'hasBox' | 'hasStrip' | 'stripsPerBox' | 'piecesPerStrip' | 'piecesPerBox' | 'baseUnitName'>,
  boxQty: number,
  stripQty: number,
  pieceQty: number
): number {
  const cfg = normalizeConversion(configInput);
  const b = cfg.hasBox ? Math.max(0, Math.floor(boxQty || 0)) : 0;
  const s = cfg.hasStrip ? Math.max(0, Math.floor(stripQty || 0)) : 0;
  const p = Math.max(0, Math.floor(pieceQty || 0));
  return b * cfg.piecesPerBox + s * cfg.piecesPerStrip + p;
}
