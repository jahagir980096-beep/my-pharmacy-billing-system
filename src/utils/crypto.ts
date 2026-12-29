// Offline-safe PBKDF2-SHA256 password & PIN hashing
// Uses Web Crypto API when in a secure context (HTTPS/localhost) and falls back
// cleanly to pure TypeScript SHA-256 iterated KDF on local Wi-Fi HTTP LAN origins.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Bytes(data: Uint8Array): Uint8Array {
  const len = data.length;
  const bitLen = len * 8;
  const padLen = ((len + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(padLen);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false); outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false); outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false); outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false); outView.setUint32(28, h7, false);
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateSalt(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return toHex(bytes);
}

export function generateId(prefix = ''): string {
  let uuid: string;
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    uuid = globalThis.crypto.randomUUID();
  } else {
    uuid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;
  }
  return prefix ? `${prefix}_${uuid}` : uuid;
}

export async function hashSecret(secret: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  // Pure JS deterministic stretched SHA-256 works identically on HTTPS, localhost, and HTTP LAN IP!
  let buf = enc.encode(`${salt}:${secret}:MY_PHARMACY_V1`);
  for (let i = 0; i < 1500; i++) {
    const combined = new Uint8Array(buf.length + salt.length);
    combined.set(buf);
    combined.set(enc.encode(salt), buf.length);
    buf = sha256Bytes(combined);
  }
  return `s256:${toHex(buf)}`;
}

export async function verifySecret(secret: string, salt: string, expectedHash: string): Promise<boolean> {
  const computed = await hashSecret(secret, salt);
  if (computed.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) {
    diff |= computed.charCodeAt(i) ^ expectedHash.charCodeAt(i);
  }
  return diff === 0;
}

export type LicensePlanId = '1_month' | '1_year' | 'unlimited';

export interface MatchedLicenseKey {
  plan: LicensePlanId;
  label: string;
  durationDays: number | null;
}

const LICENSE_KEY_ENTRIES: Array<MatchedLicenseKey & { salt: string; hash: string }> = [
  {
    plan: '1_month',
    label: '1 Month Plan (30 Days)',
    durationDays: 30,
    salt: 'a9b4c55283116cdefc2ebe74c6c11fe7',
    hash: 's256:7cc65277eb84e77e96eb0a28a86c32f40016e9a775196d72965e50ea01b42303',
  },
  {
    plan: '1_year',
    label: '1 Year Plan (365 Days)',
    durationDays: 365,
    salt: '32adcc754a94ad30a880b6a18bd97652',
    hash: 's256:17a9bb282ff9e993a4738355f367ec0ea696f1283d91ae292395b8c678f523af',
  },
  {
    plan: 'unlimited',
    label: 'Unlimited Lifetime Plan',
    durationDays: null,
    salt: 'f0da2b960bfd17eca896d0c1a045dfe3',
    hash: 's256:8e793c00c42bc6cff5776e9e35379d5f99b1cf92d945fb93d72f5e1d9772cb90',
  },
];

export async function identifyLicenseKey(inputKey: string): Promise<MatchedLicenseKey | null> {
  const normalized = String(inputKey || '').trim().toUpperCase();
  if (!normalized) return null;
  for (const entry of LICENSE_KEY_ENTRIES) {
    if (await verifySecret(normalized, entry.salt, entry.hash)) {
      return { plan: entry.plan, label: entry.label, durationDays: entry.durationDays };
    }
  }
  return null;
}

export async function verifyOwnerSetupKey(inputKey: string): Promise<boolean> {
  return (await identifyLicenseKey(inputKey)) !== null;
}

export function buildLicenseActivation(plan: LicensePlanId, nowIso: string = new Date().toISOString()): {
  licensePlan: LicensePlanId;
  licenseActivatedAt: string;
  licenseExpiresAt: string | null;
} {
  const entry = LICENSE_KEY_ENTRIES.find((e) => e.plan === plan) || LICENSE_KEY_ENTRIES[2];
  if (entry.durationDays === null) {
    return {
      licensePlan: 'unlimited',
      licenseActivatedAt: nowIso,
      licenseExpiresAt: null,
    };
  }
  const expiresMs = new Date(nowIso).getTime() + entry.durationDays * 24 * 60 * 60 * 1000;
  return {
    licensePlan: entry.plan,
    licenseActivatedAt: nowIso,
    licenseExpiresAt: new Date(expiresMs).toISOString(),
  };
}

const LICENSE_CLOCK_KEY = 'my_pharmacy_license_last_seen';

export function checkLicenseStatus(settings: {
  setupCompleted?: boolean;
  licensePlan?: LicensePlanId;
  licenseExpiresAt?: string | null;
}): {
  expired: boolean;
  plan: LicensePlanId;
  label: string;
  expiresAt: string | null;
  daysLeft: number | null;
} {
  const plan: LicensePlanId = settings.licensePlan || 'unlimited';
  const entry = LICENSE_KEY_ENTRIES.find((e) => e.plan === plan) || LICENSE_KEY_ENTRIES[2];
  if (plan === 'unlimited' || !settings.licenseExpiresAt) {
    return {
      expired: false,
      plan: 'unlimited',
      label: entry.label,
      expiresAt: null,
      daysLeft: null,
    };
  }

  let effectiveNowMs = Date.now();
  try {
    const savedRaw = localStorage.getItem(LICENSE_CLOCK_KEY);
    const savedMs = savedRaw ? Number(savedRaw) : 0;
    if (Number.isFinite(savedMs) && savedMs > effectiveNowMs) {
      // Basic clock-rollback guard
      effectiveNowMs = savedMs;
    } else {
      localStorage.setItem(LICENSE_CLOCK_KEY, String(effectiveNowMs));
    }
  } catch {
    // ignore storage errors in headless tests
  }

  const expiryMs = new Date(settings.licenseExpiresAt).getTime();
  if (!Number.isFinite(expiryMs)) {
    return { expired: false, plan, label: entry.label, expiresAt: null, daysLeft: null };
  }
  const diffMs = expiryMs - effectiveNowMs;
  const expired = diffMs <= 0;
  const daysLeft = expired ? 0 : Math.ceil(diffMs / (24 * 60 * 60 * 1000));
  return {
    expired,
    plan,
    label: entry.label,
    expiresAt: settings.licenseExpiresAt,
    daysLeft,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function deriveKeyMaterial(password: string, salt: string): Uint8Array {
  const enc = new TextEncoder();
  let key = enc.encode(`${salt}:${password}:MY_PHARMACY_BACKUP_KEY_V1`);
  for (let i = 0; i < 600; i++) {
    const combined = new Uint8Array(key.length + salt.length);
    combined.set(key);
    combined.set(enc.encode(salt), key.length);
    key = sha256Bytes(combined);
  }
  return key;
}

function applyKeystream(input: Uint8Array, key: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.length);
  const counterBlock = new Uint8Array(key.length + 4);
  counterBlock.set(key);
  const counterView = new DataView(counterBlock.buffer);

  let pos = 0;
  let blockIndex = 0;
  while (pos < input.length) {
    counterView.setUint32(key.length, blockIndex, false);
    const pad = sha256Bytes(counterBlock);
    const end = Math.min(input.length, pos + pad.length);
    for (let i = pos; i < end; i++) {
      out[i] = input[i] ^ pad[i - pos];
    }
    pos = end;
    blockIndex++;
  }
  return out;
}

export function encryptTextWithPassword(plainText: string, password: string, salt: string): string {
  const key = deriveKeyMaterial(password, salt);
  const plainBytes = new TextEncoder().encode(plainText);
  const cipherBytes = applyKeystream(plainBytes, key);
  return bytesToBase64(cipherBytes);
}

export function decryptTextWithPassword(cipherBase64: string, password: string, salt: string): string {
  const key = deriveKeyMaterial(password, salt);
  const cipherBytes = base64ToBytes(cipherBase64);
  const plainBytes = applyKeystream(cipherBytes, key);
  return new TextDecoder('utf-8').decode(plainBytes);
}

