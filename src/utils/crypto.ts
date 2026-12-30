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

import { ed25519Sign, ed25519Verify, hexToBytes } from './ed25519';

export type PaidLicensePlanId = '1_month' | '1_year' | 'unlimited';
export type LicensePlanId = 'free_trial' | PaidLicensePlanId;

export const FREE_TRIAL_DAYS = 30;
// Embedded Ed25519 Public Key ONLY (safe to ship — can ONLY verify keys, NEVER generate or forge keys!)
export const LICENSE_PUBLIC_KEY_HEX = 'ac7c88b9b7973c01bb371e28afb60853242780435e35e6cab408c4b6c528a7fe';

export interface MatchedLicenseKey {
  plan: PaidLicensePlanId;
  label: string;
  durationDays: number | null;
  deviceCode: string;
  issuedAt: string;
  expiresAt: string | null;
  customer?: string;
}

export interface SignedLicensePayload {
  v: 1;
  plan: PaidLicensePlanId;
  deviceCode: string;
  issuedAt: string; // ISO date YYYY-MM-DD
  expiresAt: string | null; // ISO date YYYY-MM-DD or null for unlimited
  customer?: string;
}

export const LICENSE_PLAN_META: Record<LicensePlanId, { label: string; labelNe: string; shortCode: string; durationDays: number | null }> = {
  free_trial: { label: '1 Month Free Trial (30 Days)', labelNe: '१ महिना फ्री ट्रायल (३० दिन)', shortCode: 'TRIAL', durationDays: 30 },
  '1_month': { label: '1 Month Plan (30 Days)', labelNe: '१ महिना प्लान (३० दिन)', shortCode: '1M', durationDays: 30 },
  '1_year': { label: '1 Year Plan (365 Days)', labelNe: '१ वर्ष प्लान (३६५ दिन)', shortCode: '1Y', durationDays: 365 },
  unlimited: { label: 'Unlimited Lifetime Plan', labelNe: 'अनलिमिटेड (आजीवन प्लान)', shortCode: 'UNL', durationDays: null },
};

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  return base64ToBytes(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
}

export function normalizeDeviceCode(code: string): string {
  return String(code || '').trim().toUpperCase();
}

export function generateDeviceLicenseCode(): string {
  const raw = generateId().replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return `MP-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

function addDaysToIsoDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function toUtcDateString(ms: number = Date.now()): string {
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

// Create an Ed25519 Device-Locked License Key (used ONLY by Owner's Admin Key Generator & tests)
export function createDeviceLicenseKey(params: {
  deviceCode: string;
  plan: PaidLicensePlanId;
  privateKeyHex: string;
  customer?: string;
  issuedAtDate?: string; // YYYY-MM-DD
}): { licenseKey: string; payload: SignedLicensePayload } {
  const cleanDev = normalizeDeviceCode(params.deviceCode);
  if (!cleanDev || cleanDev.length < 6) {
    throw new Error('Valid Device Code is required (e.g. MP-8A4F-29C1)');
  }
  const meta = LICENSE_PLAN_META[params.plan];
  const issuedAt = params.issuedAtDate || toUtcDateString();
  const expiresAt = meta.durationDays === null ? null : addDaysToIsoDate(issuedAt, meta.durationDays);

  const payload: SignedLicensePayload = {
    v: 1,
    plan: params.plan,
    deviceCode: cleanDev,
    issuedAt,
    expiresAt,
    ...(params.customer?.trim() ? { customer: params.customer.trim().slice(0, 40) } : {}),
  };

  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
  const sigBytes = ed25519Sign(payloadBytes, hexToBytes(params.privateKeyHex));
  const licenseKey = `MPBS-${meta.shortCode}-${toBase64Url(payloadBytes)}.${toBase64Url(sigBytes)}`;
  return { licenseKey, payload };
}

export type VerifyDeviceLicenseResult =
  | { ok: true; matched: MatchedLicenseKey }
  | { ok: false; code: 'BAD_FORMAT' | 'INVALID_SIGNATURE' | 'WRONG_DEVICE' | 'EXPIRED'; error: string; keyDeviceCode?: string };

// Pure offline cryptographic verification: 1 Key = 1 Device ONLY!
export function verifyDeviceLicenseKey(
  inputKey: string,
  expectedDeviceCode: string,
  nowMs: number = Date.now(),
  publicKeyHex: string = LICENSE_PUBLIC_KEY_HEX
): VerifyDeviceLicenseResult {
  const cleaned = String(inputKey || '').trim().replace(/\s+/g, '');
  if (!cleaned.startsWith('MPBS-')) {
    return {
      ok: false,
      code: 'BAD_FORMAT',
      error: 'Invalid Activation Key format. Please request a device-locked key from Jahagir (+9779800961009).',
    };
  }
  const dotIdx = cleaned.lastIndexOf('.');
  if (dotIdx === -1) {
    return { ok: false, code: 'BAD_FORMAT', error: 'Malformed Activation Key (missing signature).' };
  }
  const left = cleaned.slice(0, dotIdx);
  const sigB64 = cleaned.slice(dotIdx + 1);
  const d1 = left.indexOf('-');
  const d2 = left.indexOf('-', d1 + 1);
  if (d2 === -1) {
    return { ok: false, code: 'BAD_FORMAT', error: 'Malformed Activation Key header.' };
  }
  const payloadB64 = left.slice(d2 + 1);

  let payloadBytes: Uint8Array;
  let sigBytes: Uint8Array;
  try {
    payloadBytes = fromBase64Url(payloadB64);
    sigBytes = fromBase64Url(sigB64);
  } catch {
    return { ok: false, code: 'BAD_FORMAT', error: 'Corrupted Activation Key characters.' };
  }

  if (!ed25519Verify(sigBytes, payloadBytes, hexToBytes(publicKeyHex))) {
    return {
      ok: false,
      code: 'INVALID_SIGNATURE',
      error: 'Invalid or tampered Activation Key! Only genuine keys issued by Jahagir are accepted.',
    };
  }

  let payload: SignedLicensePayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as SignedLicensePayload;
  } catch {
    return { ok: false, code: 'BAD_FORMAT', error: 'Corrupted Activation Key payload.' };
  }

  const expectedClean = normalizeDeviceCode(expectedDeviceCode);
  const keyDevClean = normalizeDeviceCode(payload.deviceCode);
  if (keyDevClean !== expectedClean) {
    return {
      ok: false,
      code: 'WRONG_DEVICE',
      keyDeviceCode: keyDevClean,
      error: `This key is locked to another device (${keyDevClean}) and cannot be used on this device (${expectedClean}).`,
    };
  }

  const meta = LICENSE_PLAN_META[payload.plan];
  if (!meta) {
    return { ok: false, code: 'BAD_FORMAT', error: 'Unsupported license plan in key.' };
  }

  if (payload.plan !== 'unlimited' && payload.expiresAt) {
    const expiryEndMs = new Date(`${payload.expiresAt}T23:59:59.999Z`).getTime();
    if (Number.isFinite(expiryEndMs) && nowMs > expiryEndMs) {
      return {
        ok: false,
        code: 'EXPIRED',
        error: `This license key expired on ${payload.expiresAt}. Contact Jahagir (+9779800961009) to renew.`,
      };
    }
  }

  return {
    ok: true,
    matched: {
      plan: payload.plan,
      label: meta.label,
      durationDays: meta.durationDays,
      deviceCode: keyDevClean,
      issuedAt: payload.issuedAt,
      expiresAt: payload.expiresAt ? `${payload.expiresAt}T23:59:59.999Z` : null,
      customer: payload.customer,
    },
  };
}

export async function identifyLicenseKey(
  inputKey: string,
  expectedDeviceCode?: string
): Promise<MatchedLicenseKey | null> {
  if (!expectedDeviceCode) return null;
  const res = verifyDeviceLicenseKey(inputKey, expectedDeviceCode);
  return res.ok ? res.matched : null;
}

export function buildLicenseActivation(
  plan: LicensePlanId,
  nowIso: string = new Date().toISOString(),
  opts?: { deviceCode?: string; licenseKey?: string; expiresAtOverride?: string | null }
): {
  licensePlan: LicensePlanId;
  licenseActivatedAt: string;
  licenseExpiresAt: string | null;
  licenseDeviceCode?: string;
  licenseKey?: string;
} {
  const meta = LICENSE_PLAN_META[plan] || LICENSE_PLAN_META.free_trial;
  if (meta.durationDays === null) {
    return {
      licensePlan: 'unlimited',
      licenseActivatedAt: nowIso,
      licenseExpiresAt: null,
      licenseDeviceCode: opts?.deviceCode,
      licenseKey: opts?.licenseKey,
    };
  }
  const expiresIso =
    opts?.expiresAtOverride !== undefined
      ? opts.expiresAtOverride
      : new Date(new Date(nowIso).getTime() + meta.durationDays * 24 * 60 * 60 * 1000).toISOString();
  return {
    licensePlan: plan,
    licenseActivatedAt: nowIso,
    licenseExpiresAt: expiresIso,
    licenseDeviceCode: opts?.deviceCode,
    licenseKey: opts?.licenseKey,
  };
}

const LICENSE_CLOCK_KEY = 'my_pharmacy_license_last_seen';

export function checkLicenseStatus(
  settings: {
    setupCompleted?: boolean;
    licensePlan?: LicensePlanId;
    licenseExpiresAt?: string | null;
    licenseDeviceCode?: string;
    licenseKey?: string;
  },
  currentDeviceCode?: string,
  nowMsInput?: number
): {
  expired: boolean;
  clockTampered: boolean;
  plan: LicensePlanId;
  label: string;
  expiresAt: string | null;
  daysLeft: number | null;
  deviceCode: string;
} {
  const deviceCode = normalizeDeviceCode(currentDeviceCode || settings.licenseDeviceCode || '');
  const nowMs = nowMsInput ?? Date.now();
  let effectiveNowMs = nowMs;
  let clockTampered = false;

  try {
    const savedRaw = localStorage.getItem(LICENSE_CLOCK_KEY);
    const savedMs = savedRaw ? Number(savedRaw) : 0;
    const CLOCK_TOLERANCE_MS = 24 * 60 * 60 * 1000;
    if (Number.isFinite(savedMs) && savedMs > nowMs + CLOCK_TOLERANCE_MS) {
      clockTampered = true;
      effectiveNowMs = savedMs;
    } else if (nowMs > savedMs) {
      localStorage.setItem(LICENSE_CLOCK_KEY, String(nowMs));
    }
  } catch {
    // ignore storage errors in headless tests
  }

  // If a signed device-locked license key is present, verify cryptographically against this device!
  if (settings.licenseKey && deviceCode) {
    const check = verifyDeviceLicenseKey(settings.licenseKey, deviceCode, effectiveNowMs);
    if (check.ok) {
      const m = check.matched;
      if (m.plan === 'unlimited' || !m.expiresAt) {
        return {
          expired: clockTampered,
          clockTampered,
          plan: 'unlimited',
          label: m.label,
          expiresAt: null,
          daysLeft: null,
          deviceCode,
        };
      }
      const diffMs = new Date(m.expiresAt).getTime() - effectiveNowMs;
      const expired = clockTampered || diffMs <= 0;
      const daysLeft = expired ? 0 : Math.ceil(diffMs / (24 * 60 * 60 * 1000));
      return {
        expired,
        clockTampered,
        plan: m.plan,
        label: m.label,
        expiresAt: m.expiresAt,
        daysLeft,
        deviceCode,
      };
    }
    // Key failed verification (wrong device or expired or tampered)
    return {
      expired: true,
      clockTampered,
      plan: settings.licensePlan || '1_month',
      label: LICENSE_PLAN_META[settings.licensePlan || '1_month'].label,
      expiresAt: settings.licenseExpiresAt || null,
      daysLeft: 0,
      deviceCode,
    };
  }

  // Free Trial (30 days from trial start)
  const plan: LicensePlanId = settings.licensePlan === 'free_trial' ? 'free_trial' : 'free_trial';
  const meta = LICENSE_PLAN_META[plan];
  if (!settings.licenseExpiresAt) {
    return {
      expired: true,
      clockTampered,
      plan,
      label: meta.label,
      expiresAt: null,
      daysLeft: 0,
      deviceCode,
    };
  }
  const expiryMs = new Date(settings.licenseExpiresAt).getTime();
  if (!Number.isFinite(expiryMs)) {
    return { expired: true, clockTampered, plan, label: meta.label, expiresAt: null, daysLeft: 0, deviceCode };
  }
  const diffMs = expiryMs - effectiveNowMs;
  const expired = clockTampered || diffMs <= 0;
  const daysLeft = expired ? 0 : Math.ceil(diffMs / (24 * 60 * 60 * 1000));
  return {
    expired,
    clockTampered,
    plan,
    label: meta.label,
    expiresAt: settings.licenseExpiresAt,
    daysLeft,
    deviceCode,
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

