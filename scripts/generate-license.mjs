#!/usr/bin/env node
/**
 * MY PHARMACY BILLING SYSTEM — CLI Device-Locked License Key Generator
 *
 * Usage:
 *   LICENSE_PRIVATE_KEY=<64-hex-chars> node scripts/generate-license.mjs <DEVICE_CODE> <1_month|1_year|unlimited> [CustomerName]
 *
 * Security:
 *   NEVER commit LICENSE_PRIVATE_KEY to GitHub. Keep it only on the owner's device.
 */
import crypto from 'node:crypto';

const EXPECTED_PUBLIC_KEY_HEX = 'ac7c88b9b7973c01bb371e28afb60853242780435e35e6cab408c4b6c528a7fe';
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

const PLAN_META = {
  '1_month': { label: '1 Month Plan (30 Days)', shortCode: '1M', durationDays: 30 },
  '1_year': { label: '1 Year Plan (365 Days)', shortCode: '1Y', durationDays: 365 },
  unlimited: { label: 'Unlimited Lifetime Plan', shortCode: 'UNL', durationDays: null },
};

function toBase64Url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function toUtcDateString(ms = Date.now()) {
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function addDaysToIsoDate(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

const privHex = (process.env.LICENSE_PRIVATE_KEY || '').trim();
const [deviceCodeRaw, planRaw, ...customerParts] = process.argv.slice(2);

if (!privHex || !deviceCodeRaw || !planRaw) {
  console.error('Usage: LICENSE_PRIVATE_KEY=<hex> node scripts/generate-license.mjs <DEVICE_CODE> <1_month|1_year|unlimited> [CustomerName]');
  process.exit(1);
}

if (!/^[0-9a-fA-F]{64}$/.test(privHex)) {
  console.error('Error: LICENSE_PRIVATE_KEY must be exactly 64 hex characters (32 bytes).');
  process.exit(1);
}

const plan = planRaw.trim();
const meta = PLAN_META[plan];
if (!meta) {
  console.error(`Error: Unsupported plan "${plan}". Use one of: 1_month, 1_year, unlimited`);
  process.exit(1);
}

const deviceCode = deviceCodeRaw.trim().toUpperCase();
if (deviceCode.length < 6) {
  console.error('Error: Invalid Device Code (expected format like MP-8A4F-29C1).');
  process.exit(1);
}

const privateKeyObj = crypto.createPrivateKey({
  key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(privHex, 'hex')]),
  format: 'der',
  type: 'pkcs8',
});
const derivedPubHex = crypto.createPublicKey(privateKeyObj).export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
if (derivedPubHex !== EXPECTED_PUBLIC_KEY_HEX) {
  console.error(`Error: LICENSE_PRIVATE_KEY does not match the embedded app Public Key!`);
  process.exit(1);
}

const issuedAt = toUtcDateString();
const expiresAt = meta.durationDays === null ? null : addDaysToIsoDate(issuedAt, meta.durationDays);
const customer = customerParts.join(' ').trim().slice(0, 40);
const payload = {
  v: 1,
  plan,
  deviceCode,
  issuedAt,
  expiresAt,
  ...(customer ? { customer } : {}),
};

const payloadBuf = Buffer.from(JSON.stringify(payload), 'utf8');
const sigBuf = crypto.sign(null, payloadBuf, privateKeyObj);
const licenseKey = `MPBS-${meta.shortCode}-${toBase64Url(payloadBuf)}.${toBase64Url(sigBuf)}`;

console.log('=== MY PHARMACY — Device-Locked Activation Key ===');
console.log(`Device Code : ${deviceCode}`);
console.log(`Plan        : ${meta.label}`);
console.log(`Issued      : ${issuedAt}`);
console.log(`Expires     : ${expiresAt || 'Unlimited (Lifetime)'}`);
if (customer) console.log(`Customer    : ${customer}`);
console.log('\nActivation Key:');
console.log(licenseKey);
