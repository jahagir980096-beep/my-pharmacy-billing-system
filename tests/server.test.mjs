import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createPharmacyServer } from '../server.js';

test('Local Network SQLite Server: health, pairing, push, duplicate invoice prevention, conflict detection, pull', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmacy-srv-test-'));
  const server = createPharmacyServer({ dataDir: tmpDir });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Health & Network Info
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);

    const netInfo = await (await fetch(`${base}/api/network/info`)).json();
    assert.equal(netInfo.ok, true);
    assert.ok(netInfo.pairingCode.length === 6);
    assert.ok(netInfo.qrPayload.includes('MY_PHARMACY_LAN_SYNC'));
    assert.ok(typeof netInfo.pairingUrl === 'string' && netInfo.pairingUrl.includes(`pair=${netInfo.pairingCode}`));
    assert.equal(netInfo.recordsStored, 0);

    // 2. Reject invalid pairing code
    const badPair = await fetch(`${base}/api/devices/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'MOB-1', deviceName: 'Android POS', pairingCode: '000000' }),
    });
    assert.equal(badPair.status, 403);

    // 3. Accept valid pairing code
    const goodPair = await (
      await fetch(`${base}/api/devices/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: 'MOB-1', deviceName: 'Android POS', pairingCode: netInfo.pairingCode }),
      })
    ).json();
    assert.equal(goodPair.ok, true);

    // 4. Push invoice + duplicate prevention by transactionId
    const inv1 = {
      id: 'inv_1',
      transactionId: 'tx_unique_999',
      invoiceNumber: 'INV-208384-00001',
      grandTotal: 550,
      version: 1,
      updatedAt: '2026-12-28T10:00:00.000Z',
    };
    const push1 = await (
      await fetch(`${base}/api/sync/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: 'MOB-1',
          deviceName: 'Android POS',
          records: [{ entityType: 'invoices', entityId: inv1.id, payload: inv1 }],
        }),
      })
    ).json();
    assert.equal(push1.ok, true);
    assert.equal(push1.accepted, 1);

    // Push same transactionId under a different entityId -> must be skipped as duplicate!
    const pushDup = await (
      await fetch(`${base}/api/sync/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: 'MOB-2',
          deviceName: 'Tablet POS',
          records: [{ entityType: 'invoices', entityId: 'inv_1_dup', payload: { ...inv1, id: 'inv_1_dup' } }],
        }),
      })
    ).json();
    assert.equal(pushDup.accepted, 0);
    assert.equal(pushDup.duplicateSkipped, 1);

    // 5. Conflict detection on older version edit from another device
    const medV2 = { id: 'med_1', name: 'Amoxicillin', version: 2, updatedAt: '2026-12-28T10:05:00.000Z' };
    await fetch(`${base}/api/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'MOB-1',
        records: [{ entityType: 'medicines', entityId: 'med_1', payload: medV2 }],
      }),
    });

    const stalePush = await (
      await fetch(`${base}/api/sync/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: 'MOB-2',
          records: [{ entityType: 'medicines', entityId: 'med_1', payload: { ...medV2, name: 'Stale Name', version: 1 } }],
        }),
      })
    ).json();
    assert.equal(stalePush.conflicts.length, 1);

    // 6. Pull returns synced records
    const pull = await (await fetch(`${base}/api/sync/pull?deviceId=MOB-2`)).json();
    assert.equal(pull.ok, true);
    assert.equal(pull.records.length, 2);
    assert.equal(pull.recordsStored, 2);

    // 7. Clock-skew safety: client pushes record with an older client updatedAt after pull cursor
    const cursorBeforePush = pull.serverTimestamp;
    await new Promise((r) => setTimeout(r, 15));
    const oldClockCust = {
      id: 'cust_skew_1',
      name: 'Ram Pharmacy',
      version: 1,
      updatedAt: '2020-01-01T00:00:00.000Z',
    };
    const pushSkew = await (
      await fetch(`${base}/api/sync/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: 'MOB-1',
          deviceName: 'Android POS',
          records: [{ entityType: 'customers', entityId: oldClockCust.id, payload: oldClockCust }],
        }),
      })
    ).json();
    assert.equal(pushSkew.accepted, 1);

    const pullAfterSkew = await (
      await fetch(`${base}/api/sync/pull?since=${encodeURIComponent(cursorBeforePush)}&deviceId=MOB-2`)
    ).json();
    assert.ok(
      pullAfterSkew.records.some((r) => r.entityType === 'customers' && r.entityId === 'cust_skew_1'),
      'Pull must include records written after server cursor even with older client clock'
    );

    // 8. Unpair removes paired device
    const unpairRes = await (
      await fetch(`${base}/api/devices/unpair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: 'MOB-1' }),
      })
    ).json();
    assert.equal(unpairRes.ok, true);
    const devicesAfter = await (await fetch(`${base}/api/devices`)).json();
    assert.ok(!devicesAfter.devices.some((d) => d.device_id === 'MOB-1'));
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
