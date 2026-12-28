// Zero-dependency PDF-1.4 document generator (for real downloadable PDF Invoices & Reports)
// + Zero-dependency ISO/IEC 18004 QR Code SVG generator (for Wi-Fi LAN Device Pairing)!

import { triggerFileDownload } from './zipAndExcel';

// --- Minimal Spec-Compliant PDF 1.4 Writer (Helvetica + Monospace multi-page text tables) ---
function pdfEscape(text: string): string {
  // PDF standard Helvetica supports WinAnsi/ASCII cleanly; transliterate non-ASCII cleanly for PDF text stream
  const ascii = text
    .replace(/[०-९]/g, (ch) => String(ch.charCodeAt(0) - 0x0966))
    .replace(/[^\x20-\x7e]/g, ' ');
  return ascii.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

export function buildSimplePdfBytes(title: string, lines: string[], pageWidthPt = 595, pageHeightPt = 842): Uint8Array {
  const marginX = 36;
  const lineHeight = 14;
  const linesPerPage = Math.max(15, Math.floor((pageHeightPt - 90) / lineHeight));
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += linesPerPage) {
    pages.push(lines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push(['(Empty)']);

  const objects: string[] = [];
  // Obj 1: Catalog, Obj 2: Pages, Obj 3: Font (Courier), Obj 4: Font Bold (Courier-Bold)
  const pageObjNums: number[] = [];
  let nextObj = 5;

  const pageStreams: { pageObj: number; contentObj: number; stream: string }[] = [];
  for (let p = 0; p < pages.length; p++) {
    const pageObj = nextObj++;
    const contentObj = nextObj++;
    pageObjNums.push(pageObj);
    let y = pageHeightPt - 40;
    const ops: string[] = [];
    ops.push('BT');
    ops.push('/F2 12 Tf');
    ops.push(`${marginX} ${y} Td`);
    ops.push(`(${pdfEscape(title)} ${pages.length > 1 ? `- Page ${p + 1}/${pages.length}` : ''}) Tj`);
    ops.push('ET');
    y -= 22;

    ops.push('BT');
    ops.push('/F1 9 Tf');
    for (const ln of pages[p]) {
      ops.push(`1 0 0 1 ${marginX} ${y} Tm`);
      ops.push(`(${pdfEscape(ln)}) Tj`);
      y -= lineHeight;
    }
    ops.push('ET');
    pageStreams.push({ pageObj, contentObj, stream: ops.join('\n') });
  }

  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>\nendobj\n`
  );
  objects.push(`3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n`);
  objects.push(`4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold >>\nendobj\n`);

  for (const ps of pageStreams) {
    objects.push(
      `${ps.pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidthPt} ${pageHeightPt}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${ps.contentObj} 0 R >>\nendobj\n`
    );
    objects.push(
      `${ps.contentObj} 0 obj\n<< /Length ${ps.stream.length} >>\nstream\n${ps.stream}\nendstream\nendobj\n`
    );
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  return new TextEncoder().encode(pdf);
}

export function downloadTextPdf(filename: string, title: string, lines: string[]): void {
  const bytes = buildSimplePdfBytes(title, lines);
  triggerFileDownload(new Blob([bytes], { type: 'application/pdf' }), filename.endsWith('.pdf') ? filename : `${filename}.pdf`);
}

// --- Zero-Dependency QR Code Generator (Version 1-10 Byte Mode, EC Level L) ---
// Clean Reed-Solomon over GF(256) with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) {
      rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

// Version specs (Level L, single block versions 1..6 + multi-block 7..10 -> up to 271 bytes)
const QR_VERSIONS: Array<{ ver: number; totalData: number; ecPerBlock: number; blocks: number; align: number[] }> = [
  { ver: 1, totalData: 19, ecPerBlock: 7, blocks: 1, align: [] },
  { ver: 2, totalData: 34, ecPerBlock: 10, blocks: 1, align: [6, 18] },
  { ver: 3, totalData: 55, ecPerBlock: 15, blocks: 1, align: [6, 22] },
  { ver: 4, totalData: 80, ecPerBlock: 20, blocks: 1, align: [6, 26] },
  { ver: 5, totalData: 108, ecPerBlock: 26, blocks: 1, align: [6, 30] },
  { ver: 6, totalData: 136, ecPerBlock: 18, blocks: 2, align: [6, 34] },
  { ver: 7, totalData: 156, ecPerBlock: 20, blocks: 2, align: [6, 22, 38] },
  { ver: 8, totalData: 194, ecPerBlock: 24, blocks: 2, align: [6, 24, 42] },
  { ver: 9, totalData: 232, ecPerBlock: 30, blocks: 2, align: [6, 26, 46] },
  { ver: 10, totalData: 274, ecPerBlock: 18, blocks: 4, align: [6, 28, 50] },
];

export function generateQrSvg(text: string, sizePx = 190): string {
  const bytes = new TextEncoder().encode(text);
  const spec = QR_VERSIONS.find((v) => bytes.length + 3 <= v.totalData) || QR_VERSIONS[QR_VERSIONS.length - 1];
  const ver = spec.ver;
  const dim = ver * 4 + 17;

  // Build bit buffer (Byte mode 0100)
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, ver <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = spec.totalData * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const dataCodewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    dataCodewords.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let pi = 0;
  while (dataCodewords.length < spec.totalData) {
    dataCodewords.push(padBytes[pi++ % 2]);
  }

  // Split into blocks & compute RS EC
  const baseBlockLen = Math.floor(spec.totalData / spec.blocks);
  const extraBlocks = spec.totalData % spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let cursor = 0;
  for (let b = 0; b < spec.blocks; b++) {
    const len = baseBlockLen + (b >= spec.blocks - extraBlocks ? 1 : 0);
    const slice = new Uint8Array(dataCodewords.slice(cursor, cursor + len));
    cursor += len;
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }

  // Interleave codewords
  const allCodewords: number[] = [];
  const maxDataBlock = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataBlock; i++) {
    for (const blk of dataBlocks) if (i < blk.length) allCodewords.push(blk[i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) allCodewords.push(blk[i]);
  }

  // Matrix: -1 = empty, 0 = white, 1 = black
  const mat: number[][] = Array.from({ length: dim }, () => Array(dim).fill(-1));
  const isFunc: boolean[][] = Array.from({ length: dim }, () => Array(dim).fill(false));

  const setFunc = (r: number, c: number, val: number) => {
    if (r < 0 || c < 0 || r >= dim || c >= dim) return;
    mat[r][c] = val;
    isFunc[r][c] = true;
  };

  const drawFinder = (tr: number, tc: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const border = r === 0 || r === 6 || c === 0 || c === 6;
        const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setFunc(tr + r, tc + c, inside && (border || center) ? 1 : 0);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, dim - 7);
  drawFinder(dim - 7, 0);

  // Timing patterns
  for (let i = 8; i < dim - 8; i++) {
    setFunc(6, i, i % 2 === 0 ? 1 : 0);
    setFunc(i, 6, i % 2 === 0 ? 1 : 0);
  }

  // Alignment patterns
  for (const r of spec.align) {
    for (const c of spec.align) {
      if (isFunc[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const black = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(r + dr, c + dc, black ? 1 : 0);
        }
      }
    }
  }

  // Reserve format info & dark module
  for (let i = 0; i < 9; i++) {
    if (!isFunc[8][i]) setFunc(8, i, 0);
    if (!isFunc[i][8]) setFunc(i, 8, 0);
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, dim - 1 - i, 0);
    setFunc(dim - 1 - i, 8, 0);
  }
  setFunc(dim - 8, 8, 1);

  // Version info for ver >= 7
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const vBits = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >>> i) & 1;
      const a = dim - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place data bits zigzag with mask 0 ((r + c) % 2 === 0)
  const bitStream: number[] = [];
  for (const cw of allCodewords) {
    for (let i = 7; i >= 0; i--) bitStream.push((cw >>> i) & 1);
  }
  let bi = 0;
  let up = true;
  for (let right = dim - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < dim; step++) {
      const r = up ? dim - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        const bit = bi < bitStream.length ? bitStream[bi++] : 0;
        const masked = (r + c) % 2 === 0 ? bit ^ 1 : bit;
        mat[r][c] = masked;
      }
    }
    up = !up;
  }

  // Format bits for EC Level L (01) + Mask 0 (000) => 0b01000 => BCH encoded + XOR 0x5412 = 0x77c4
  const fmtBits = 0x77c4;
  const f1Coords: [number, number][] = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const f2Coords: [number, number][] = [
    [dim - 1, 8], [dim - 2, 8], [dim - 3, 8], [dim - 4, 8], [dim - 5, 8], [dim - 6, 8], [dim - 7, 8],
    [8, dim - 8], [8, dim - 7], [8, dim - 6], [8, dim - 5], [8, dim - 4], [8, dim - 3], [8, dim - 2], [8, dim - 1],
  ];
  for (let i = 0; i < 15; i++) {
    const bit = (fmtBits >>> i) & 1;
    mat[f1Coords[i][0]][f1Coords[i][1]] = bit;
    mat[f2Coords[i][0]][f2Coords[i][1]] = bit;
  }

  const quiet = 3;
  const total = dim + quiet * 2;
  const rects: string[] = [];
  for (let r = 0; r < dim; r++) {
    for (let c = 0; c < dim; c++) {
      if (mat[r][c] === 1) {
        rects.push(`<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1" fill="#111827"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/>${rects.join('')}</svg>`;
}
