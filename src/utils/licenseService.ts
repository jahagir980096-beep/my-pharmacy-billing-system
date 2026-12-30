// Dual-persisted (IndexedDB + localStorage) Device-Only License & 30-Day Free Trial Manager.
// IMPORTANT: deviceLicense is NEVER exported inside backups and NEVER synced over Wi-Fi,
// so restoring a backup or syncing to a second phone/PC NEVER copies the license across devices!

import { db } from '../db/database';
import type { DeviceLicenseRecord } from '../types';
import {
  FREE_TRIAL_DAYS,
  LICENSE_PLAN_META,
  generateDeviceLicenseCode,
  verifyDeviceLicenseKey,
  type LicensePlanId,
  type MatchedLicenseKey,
} from './crypto';

const LS_DEVICE_LIC_KEY = 'my_pharmacy_device_license_v2';
const DAY_MS = 24 * 60 * 60 * 1000;
const CLOCK_TOLERANCE_MS = 24 * 60 * 60 * 1000;

export interface AppLicenseEvaluation {
  allowed: boolean;
  expired: boolean;
  clockTampered: boolean;
  plan: LicensePlanId;
  label: string;
  labelNe: string;
  deviceCode: string;
  expiresAt: string | null;
  daysLeft: number | null; // null for unlimited
  trialExpiresAt: string;
  licensedTo?: string;
}

function readMirror(): DeviceLicenseRecord | null {
  try {
    const raw = localStorage.getItem(LS_DEVICE_LIC_KEY);
    return raw ? (JSON.parse(raw) as DeviceLicenseRecord) : null;
  } catch {
    return null;
  }
}

function writeMirror(rec: DeviceLicenseRecord): void {
  try {
    localStorage.setItem(LS_DEVICE_LIC_KEY, JSON.stringify(rec));
  } catch {
    // ignore in headless tests
  }
}

export async function getOrInitDeviceLicense(nowMs: number = Date.now()): Promise<DeviceLicenseRecord> {
  const fromDb = await db.get('deviceLicense', 'default');
  const fromLs = readMirror();

  let rec: DeviceLicenseRecord;
  if (fromDb && fromLs) {
    // Anti-reset merge: always preserve earliest trial start/expiry and highest seen clock
    rec = {
      id: 'default',
      deviceCode: fromDb.deviceCode || fromLs.deviceCode,
      trialStartedAt: fromDb.trialStartedAt < fromLs.trialStartedAt ? fromDb.trialStartedAt : fromLs.trialStartedAt,
      trialExpiresAt: fromDb.trialExpiresAt < fromLs.trialExpiresAt ? fromDb.trialExpiresAt : fromLs.trialExpiresAt,
      maxSeenTimestamp: Math.max(fromDb.maxSeenTimestamp || 0, fromLs.maxSeenTimestamp || 0),
      activeLicenseKey: fromDb.activeLicenseKey || fromLs.activeLicenseKey,
      activePlan: fromDb.activePlan || fromLs.activePlan,
      activeExpiresAt: fromDb.activeExpiresAt !== undefined ? fromDb.activeExpiresAt : fromLs.activeExpiresAt,
      activatedAt: fromDb.activatedAt || fromLs.activatedAt,
      licensedTo: fromDb.licensedTo || fromLs.licensedTo,
    };
  } else if (fromDb) {
    rec = { ...fromDb };
  } else if (fromLs) {
    rec = { ...fromLs };
  } else {
    const startedIso = new Date(nowMs).toISOString();
    const trialEndIso = new Date(nowMs + FREE_TRIAL_DAYS * DAY_MS).toISOString();
    rec = {
      id: 'default',
      deviceCode: generateDeviceLicenseCode(),
      trialStartedAt: startedIso,
      trialExpiresAt: trialEndIso,
      maxSeenTimestamp: nowMs,
      activePlan: 'free_trial',
      activeExpiresAt: trialEndIso,
    };
  }

  if (nowMs > rec.maxSeenTimestamp) {
    rec.maxSeenTimestamp = nowMs;
  }

  await db.put('deviceLicense', rec);
  writeMirror(rec);
  return rec;
}

export async function evaluateAppLicense(nowMs: number = Date.now()): Promise<AppLicenseEvaluation> {
  const rec = await getOrInitDeviceLicense(nowMs);
  const clockTampered = nowMs + CLOCK_TOLERANCE_MS < rec.maxSeenTimestamp;
  const effectiveNowMs = Math.max(nowMs, rec.maxSeenTimestamp);

  // 1. Check active Ed25519 Device-Locked Paid License Key first
  if (rec.activeLicenseKey) {
    const check = verifyDeviceLicenseKey(rec.activeLicenseKey, rec.deviceCode, effectiveNowMs);
    if (check.ok) {
      const m = check.matched;
      const meta = LICENSE_PLAN_META[m.plan];
      if (m.plan === 'unlimited' || !m.expiresAt) {
        return {
          allowed: !clockTampered,
          expired: clockTampered,
          clockTampered,
          plan: 'unlimited',
          label: meta.label,
          labelNe: meta.labelNe,
          deviceCode: rec.deviceCode,
          expiresAt: null,
          daysLeft: null,
          trialExpiresAt: rec.trialExpiresAt,
          licensedTo: m.customer,
        };
      }
      const diffMs = new Date(m.expiresAt).getTime() - effectiveNowMs;
      const expired = clockTampered || diffMs <= 0;
      const daysLeft = expired ? 0 : Math.ceil(diffMs / DAY_MS);
      return {
        allowed: !expired,
        expired,
        clockTampered,
        plan: m.plan,
        label: meta.label,
        labelNe: meta.labelNe,
        deviceCode: rec.deviceCode,
        expiresAt: m.expiresAt,
        daysLeft,
        trialExpiresAt: rec.trialExpiresAt,
        licensedTo: m.customer,
      };
    }

    // Paid key expired or invalid
    const fallbackPlan = rec.activePlan && rec.activePlan !== 'free_trial' ? rec.activePlan : '1_month';
    const meta = LICENSE_PLAN_META[fallbackPlan];
    return {
      allowed: false,
      expired: true,
      clockTampered,
      plan: fallbackPlan,
      label: meta.label,
      labelNe: meta.labelNe,
      deviceCode: rec.deviceCode,
      expiresAt: rec.activeExpiresAt || null,
      daysLeft: 0,
      trialExpiresAt: rec.trialExpiresAt,
      licensedTo: rec.licensedTo,
    };
  }

  // 2. Otherwise evaluate automatic 30-Day (1 Month) Free Trial for this device
  const trialMeta = LICENSE_PLAN_META.free_trial;
  const trialEndMs = new Date(rec.trialExpiresAt).getTime();
  const diffMs = trialEndMs - effectiveNowMs;
  const expired = clockTampered || !Number.isFinite(trialEndMs) || diffMs <= 0;
  const daysLeft = expired ? 0 : Math.ceil(diffMs / DAY_MS);

  return {
    allowed: !expired,
    expired,
    clockTampered,
    plan: 'free_trial',
    label: trialMeta.label,
    labelNe: trialMeta.labelNe,
    deviceCode: rec.deviceCode,
    expiresAt: rec.trialExpiresAt,
    daysLeft,
    trialExpiresAt: rec.trialExpiresAt,
  };
}

export async function activateDeviceLicenseKey(
  rawKey: string,
  nowMs: number = Date.now()
): Promise<{ ok: true; matched: MatchedLicenseKey; evaluation: AppLicenseEvaluation } | { ok: false; error: string }> {
  const rec = await getOrInitDeviceLicense(nowMs);
  const check = verifyDeviceLicenseKey(rawKey, rec.deviceCode, Math.max(nowMs, rec.maxSeenTimestamp));
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  const next: DeviceLicenseRecord = {
    ...rec,
    activeLicenseKey: rawKey.trim().replace(/\s+/g, ''),
    activePlan: check.matched.plan,
    activeExpiresAt: check.matched.expiresAt,
    activatedAt: new Date(nowMs).toISOString(),
    licensedTo: check.matched.customer,
    maxSeenTimestamp: Math.max(rec.maxSeenTimestamp, nowMs),
  };

  await db.put('deviceLicense', next);
  writeMirror(next);
  const evaluation = await evaluateAppLicense(nowMs);
  return { ok: true, matched: check.matched, evaluation };
}

export function buildJahagirWhatsAppUrl(deviceCode: string, pharmacyName?: string): string {
  const shopPart = pharmacyName?.trim() ? ` (${pharmacyName.trim()})` : '';
  const text = `Namaste Jahagir, please send Activation Key for MY PHARMACY BILLING SYSTEM${shopPart}. My Device Code: ${deviceCode}`;
  return `https://wa.me/9779800961009?text=${encodeURIComponent(text)}`;
}
