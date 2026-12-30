// Zero-dependency RFC 8032 Ed25519 (SHA-512 + Twisted Edwards Curve25519)
// Works identically in HTTPS, localhost, HTTP Wi-Fi LAN origins, Android WebView, Electron, Node, and Bun.

const SHA512_K = [
  0x428a2f98d728ae22n, 0x7137449123ef65cdn, 0xb5c0fbcfec4d3b2fn, 0xe9b5dba58189dbbcn,
  0x3956c25bf348b538n, 0x59f111f1b605d019n, 0x923f82a4af194f9bn, 0xab1c5ed5da6d8118n,
  0xd807aa98a3030242n, 0x12835b0145706fben, 0x243185be4ee4b28cn, 0x550c7dc3d5ffb4e2n,
  0x72be5d74f27b896fn, 0x80deb1fe3b1696b1n, 0x9bdc06a725c71235n, 0xc19bf174cf692694n,
  0xe49b69c19ef14ad2n, 0xefbe4786384f25e3n, 0x0fc19dc68b8cd5b5n, 0x240ca1cc77ac9c65n,
  0x2de92c6f592b0275n, 0x4a7484aa6ea6e483n, 0x5cb0a9dcbd41fbd4n, 0x76f988da831153b5n,
  0x983e5152ee66dfabn, 0xa831c66d2db43210n, 0xb00327c898fb213fn, 0xbf597fc7beef0ee4n,
  0xc6e00bf33da88fc2n, 0xd5a79147930aa725n, 0x06ca6351e003826fn, 0x142929670a0e6e70n,
  0x27b70a8546d22ffcn, 0x2e1b21385c26c926n, 0x4d2c6dfc5ac42aedn, 0x53380d139d95b3dfn,
  0x650a73548baf63den, 0x766a0abb3c77b2a8n, 0x81c2c92e47edaee6n, 0x92722c851482353bn,
  0xa2bfe8a14cf10364n, 0xa81a664bbc423001n, 0xc24b8b70d0f89791n, 0xc76c51a30654be30n,
  0xd192e819d6ef5218n, 0xd69906245565a910n, 0xf40e35855771202an, 0x106aa07032bbd1b8n,
  0x19a4c116b8d2d0c8n, 0x1e376c085141ab53n, 0x2748774cdf8eeb99n, 0x34b0bcb5e19b48a8n,
  0x391c0cb3c5c95a63n, 0x4ed8aa4ae3418acbn, 0x5b9cca4f7763e373n, 0x682e6ff3d6b2b8a3n,
  0x748f82ee5defb2fcn, 0x78a5636f43172f60n, 0x84c87814a1f0ab72n, 0x8cc702081a6439ecn,
  0x90befffa23631e28n, 0xa4506cebde82bde9n, 0xbef9a3f7b2c67915n, 0xc67178f2e372532bn,
  0xca273eceea26619cn, 0xd186b8c721c0c207n, 0xeada7dd6cde0eb1en, 0xf57d4f7fee6ed178n,
  0x06f067aa72176fban, 0x0a637dc5a2c898a6n, 0x113f9804bef90daen, 0x1b710b35131c471bn,
  0x28db77f523047d84n, 0x32caab7b40c72493n, 0x3c9ebe0a15c9bebcn, 0x431d67c49c100d4cn,
  0x4cc5d4becb3e42b6n, 0x597f299cfc657e2an, 0x5fcb6fab3ad6faecn, 0x6c44198c4a475817n,
];

const MASK64 = 0xffffffffffffffffn;
const rotr64 = (x: bigint, n: bigint) => ((x >> n) | (x << (64n - n))) & MASK64;

export function sha512(msg: Uint8Array): Uint8Array {
  const len = msg.length;
  const bitLen = BigInt(len) * 8n;
  const padLen = Math.ceil((len + 17) / 128) * 128;
  const padded = new Uint8Array(padLen);
  padded.set(msg);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(padLen - 16, bitLen >> 64n, false);
  view.setBigUint64(padLen - 8, bitLen & MASK64, false);

  let h0 = 0x6a09e667f3bcc908n;
  let h1 = 0xbb67ae8584caa73bn;
  let h2 = 0x3c6ef372fe94f82bn;
  let h3 = 0xa54ff53a5f1d36f1n;
  let h4 = 0x510e527fade682d1n;
  let h5 = 0x9b05688c2b3e6c1fn;
  let h6 = 0x1f83d9abfb41bd6bn;
  let h7 = 0x5be0cd19137e2179n;

  const w = new Array<bigint>(80);

  for (let off = 0; off < padLen; off += 128) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getBigUint64(off + i * 8, false);
    }
    for (let i = 16; i < 80; i++) {
      const s0 = rotr64(w[i - 15], 1n) ^ rotr64(w[i - 15], 8n) ^ (w[i - 15] >> 7n);
      const s1 = rotr64(w[i - 2], 19n) ^ rotr64(w[i - 2], 61n) ^ (w[i - 2] >> 6n);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) & MASK64;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 80; i++) {
      const S1 = rotr64(e, 14n) ^ rotr64(e, 18n) ^ rotr64(e, 41n);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA512_K[i] + w[i]) & MASK64;
      const S0 = rotr64(a, 28n) ^ rotr64(a, 34n) ^ rotr64(a, 39n);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) & MASK64;

      h = g; g = f; f = e; e = (d + t1) & MASK64;
      d = c; c = b; b = a; a = (t1 + t2) & MASK64;
    }
    h0 = (h0 + a) & MASK64; h1 = (h1 + b) & MASK64; h2 = (h2 + c) & MASK64; h3 = (h3 + d) & MASK64;
    h4 = (h4 + e) & MASK64; h5 = (h5 + f) & MASK64; h6 = (h6 + g) & MASK64; h7 = (h7 + h) & MASK64;
  }

  const out = new Uint8Array(64);
  const ov = new DataView(out.buffer);
  ov.setBigUint64(0, h0, false); ov.setBigUint64(8, h1, false);
  ov.setBigUint64(16, h2, false); ov.setBigUint64(24, h3, false);
  ov.setBigUint64(32, h4, false); ov.setBigUint64(40, h5, false);
  ov.setBigUint64(48, h6, false); ov.setBigUint64(56, h7, false);
  return out;
}

const P = (1n << 255n) - 19n;
const L = (1n << 252n) + 27742317777372353535851937790883648493n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const I = 19681161376707505956807079304988542015446066515923890162744021073123829784752n;

function mod(a: bigint, m: bigint = P): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function modPow(base: bigint, exp: bigint, m: bigint = P): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

function modInv(a: bigint, m: bigint = P): bigint {
  return modPow(a, m - 2n, m);
}

interface Point {
  X: bigint;
  Y: bigint;
  Z: bigint;
  T: bigint;
}

const ZERO_POINT: Point = { X: 0n, Y: 1n, Z: 1n, T: 0n };
const GY = mod(4n * modInv(5n));
const GX = (() => {
  const y2 = mod(GY * GY);
  const x2 = mod((y2 - 1n) * modInv(D * y2 + 1n));
  let x = modPow(x2, (P + 3n) / 8n);
  if (mod(x * x - x2) !== 0n) x = mod(x * I);
  if (x % 2n !== 0n) x = P - x;
  return x;
})();
const BASE_POINT: Point = { X: GX, Y: GY, Z: 1n, T: mod(GX * GY) };

function pointAdd(p1: Point, p2: Point): Point {
  const A = mod((p1.Y - p1.X) * (p2.Y - p2.X));
  const B = mod((p1.Y + p1.X) * (p2.Y + p2.X));
  const C = mod(2n * D * p1.T * p2.T);
  const D2 = mod(2n * p1.Z * p2.Z);
  const E = mod(B - A);
  const F = mod(D2 - C);
  const G = mod(D2 + C);
  const H = mod(B + A);
  return {
    X: mod(E * F),
    Y: mod(G * H),
    Z: mod(F * G),
    T: mod(E * H),
  };
}

function pointMul(p: Point, scalar: bigint): Point {
  let q = ZERO_POINT;
  let n = p;
  let s = scalar;
  while (s > 0n) {
    if (s & 1n) q = pointAdd(q, n);
    n = pointAdd(n, n);
    s >>= 1n;
  }
  return q;
}

function bytesToBigIntLE(bytes: Uint8Array): bigint {
  let res = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) {
    res = (res << 8n) | BigInt(bytes[i]);
  }
  return res;
}

function bigIntToBytesLE(n: bigint, length = 32): Uint8Array {
  const out = new Uint8Array(length);
  let v = n;
  for (let i = 0; i < length; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function encodePoint(p: Point): Uint8Array {
  const zInv = modInv(p.Z);
  const x = mod(p.X * zInv);
  const y = mod(p.Y * zInv);
  const out = bigIntToBytesLE(y, 32);
  if (x & 1n) out[31] |= 0x80;
  return out;
}

function decodePoint(bytes: Uint8Array): Point | null {
  if (bytes.length !== 32) return null;
  const copy = new Uint8Array(bytes);
  const xSign = (copy[31] >> 7) & 1;
  copy[31] &= 0x7f;
  const y = bytesToBigIntLE(copy);
  if (y >= P) return null;

  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const v3 = mod(v * v * v);
  const v7 = mod(v3 * v3 * v);
  let x = mod(u * v3 * modPow(u * v7, (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  if (vx2 === u) {
    // valid
  } else if (vx2 === mod(-u)) {
    x = mod(x * I);
  } else {
    return null;
  }
  if (x === 0n && xSign === 1) return null;
  if (Number(x & 1n) !== xSign) x = P - x;
  return { X: x, Y: y, Z: 1n, T: mod(x * y) };
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, '');
  if (clean.length % 2 !== 0) throw new Error('Invalid hex length');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function ed25519GetPublicKey(privateKey32: Uint8Array): Uint8Array {
  if (privateKey32.length !== 32) throw new Error('Ed25519 private key must be 32 bytes');
  const h = sha512(privateKey32);
  h[0] &= 248;
  h[31] &= 127;
  h[31] |= 64;
  const s = bytesToBigIntLE(h.subarray(0, 32));
  return encodePoint(pointMul(BASE_POINT, s));
}

export function ed25519Sign(message: Uint8Array, privateKey32: Uint8Array): Uint8Array {
  if (privateKey32.length !== 32) throw new Error('Ed25519 private key must be 32 bytes');
  const h = sha512(privateKey32);
  h[0] &= 248;
  h[31] &= 127;
  h[31] |= 64;
  const a = bytesToBigIntLE(h.subarray(0, 32));
  const prefix = h.subarray(32, 64);
  const A = encodePoint(pointMul(BASE_POINT, a));

  const rHash = sha512(concatBytes(prefix, message));
  const r = mod(bytesToBigIntLE(rHash), L);
  const R = encodePoint(pointMul(BASE_POINT, r));

  const kHash = sha512(concatBytes(R, A, message));
  const k = mod(bytesToBigIntLE(kHash), L);
  const S = mod(r + k * a, L);

  return concatBytes(R, bigIntToBytesLE(S, 32));
}

export function ed25519Verify(signature64: Uint8Array, message: Uint8Array, publicKey32: Uint8Array): boolean {
  if (signature64.length !== 64 || publicKey32.length !== 32) return false;
  const A = decodePoint(publicKey32);
  if (!A) return false;
  const Rbytes = signature64.subarray(0, 32);
  const R = decodePoint(Rbytes);
  if (!R) return false;
  const S = bytesToBigIntLE(signature64.subarray(32, 64));
  if (S >= L) return false;

  const kHash = sha512(concatBytes(Rbytes, publicKey32, message));
  const k = mod(bytesToBigIntLE(kHash), L);

  const left = encodePoint(pointMul(BASE_POINT, S));
  const right = encodePoint(pointAdd(R, pointMul(A, k)));
  for (let i = 0; i < 32; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}
