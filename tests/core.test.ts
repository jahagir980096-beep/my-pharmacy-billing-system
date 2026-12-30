import { describe, expect, test, beforeEach } from 'bun:test';
import { adToBs, bsToAd, formatBsDate, getNepalFiscalYear } from '../src/utils/bsCalendar';
import { NEPAL_DISTRICTS, NEPAL_LOCAL_LEVELS, NEPAL_PROVINCES, getDistrictsByProvince, getLocalLevelsByDistrict } from '../src/utils/nepalAddress';
import { calculateSaleUnits, decomposeStockPieces, normalizeConversion } from '../src/utils/unitConversion';
import { numberToEnglishWords, numberToNepaliWords } from '../src/utils/numberToWords';
import { romanizedToNepali } from '../src/utils/nepaliTransliterate';
import {
  hashSecret,
  verifySecret,
  generateSalt,
  createDeviceLicenseKey,
  verifyDeviceLicenseKey,
  LICENSE_PUBLIC_KEY_HEX,
} from '../src/utils/crypto';
import {
  ed25519GetPublicKey,
  ed25519Sign,
  ed25519Verify,
  bytesToHex,
  hexToBytes,
} from '../src/utils/ed25519';
import { evaluateAppLicense, getOrInitDeviceLicense } from '../src/utils/licenseService';
import nodeCrypto from 'node:crypto';
import {
  cancelInvoiceTransaction,
  createDefaultShopSettings,
  createInvoiceTransaction,
  createPurchaseTransaction,
  db,
  editInvoiceTransaction,
  getRoleDefaultPermissions,
  returnInvoiceItemsTransaction,
} from '../src/db/database';
import { renderInvoiceHtml, buildEscPosBytes } from '../src/services/receiptRenderer';
import {
  ALL_BACKUP_DATASET_KEYS,
  buildBackupZipBytes,
  buildFullBackupExcelBytes,
  buildXlsxBytes,
  collectFullBackupData,
  extractZipArchive,
  inspectBackupBytes,
  parseBackupBytes,
  restoreSelectedDatasets,
  saveRealtimeAutoBackup,
  tryAutoRestoreOnAppOpen,
  unlockBackupFile,
} from '../src/services/zipAndExcel';
import { buildSimplePdfBytes, generateQrSvg } from '../src/services/pdfAndQr';
import { parseSyncQrData } from '../src/services/syncService';
import type { Medicine, MedicineBatch, Supplier, User } from '../src/types';

describe('1. Bikram Sambat (BS) <-> AD Calendar', () => {
  test('matches exact Nepal date 2026-12-28 AD === 2083/09/13 BS', () => {
    const bs = adToBs('2026-12-28');
    expect(formatBsDate(bs, 'en')).toBe('2083/09/13');
    expect(bsToAd(2083, 9, 13)).toBe('2026-12-28');
  });

  test('computes Nepal Fiscal Year correctly (Shrawan-Ashadh)', () => {
    expect(getNepalFiscalYear('2026-12-28')).toBe('2083/84');
    expect(getNepalFiscalYear('2026-05-01')).toBe('2082/83'); // Baisakh 2083 -> FY 2082/83
  });
});

describe('2. Official Nepal Administrative Address Database (Offline)', () => {
  test('contains exact 7 provinces, 77 districts, 753 local levels, and 6743 wards', () => {
    expect(NEPAL_PROVINCES.length).toBe(7);
    expect(NEPAL_DISTRICTS.length).toBe(77);
    expect(NEPAL_LOCAL_LEVELS.length).toBe(753);
    const totalWards = NEPAL_LOCAL_LEVELS.reduce((s, l) => s + l.ward_count, 0);
    expect(totalWards).toBe(6743);

    const bagmatiDistricts = getDistrictsByProvince(3);
    expect(bagmatiDistricts.length).toBe(13);
    const ktm = bagmatiDistricts.find((d) => d.name === 'Kathmandu')!;
    const ktmLocals = getLocalLevelsByDistrict(ktm.district_id);
    expect(ktmLocals.some((l) => l.name === 'Kathmandu' && l.typeEn === 'Metropolitan City' && l.ward_count === 32)).toBe(true);
  });
});

describe('3. Box / Strip / Tablet / Piece Conversion Engine', () => {
  const paracetamol = normalizeConversion({
    hasBox: true,
    hasStrip: true,
    baseUnitName: 'Tablet',
    stripsPerBox: 10,
    piecesPerStrip: 10,
    boxPrice: 500,
    stripPrice: 50,
    piecePrice: 5,
  });

  test('deducts exact tablets for 1 Box, 1 Strip, 1 Tablet, and Mixed 2 Box + 3 Strip + 5 Tablets', () => {
    const rBox = calculateSaleUnits(paracetamol, { mode: 'box', boxQty: 1, stripQty: 0, pieceQty: 0 });
    expect(rBox.totalPieces).toBe(100);
    expect(rBox.grossAmount).toBe(500);

    const rStrip = calculateSaleUnits(paracetamol, { mode: 'strip', boxQty: 0, stripQty: 1, pieceQty: 0 });
    expect(rStrip.totalPieces).toBe(10);
    expect(rStrip.grossAmount).toBe(50);

    const rTab = calculateSaleUnits(paracetamol, { mode: 'piece', boxQty: 0, stripQty: 0, pieceQty: 1 });
    expect(rTab.totalPieces).toBe(1);
    expect(rTab.grossAmount).toBe(5);

    const rMixed = calculateSaleUnits(paracetamol, { mode: 'mixed', boxQty: 2, stripQty: 3, pieceQty: 5 });
    expect(rMixed.totalPieces).toBe(235);
    expect(rMixed.grossAmount).toBe(1175);
  });

  test('supports medicines WITHOUT Strip (e.g., Syrup: 1 Box = 12 Bottles)', () => {
    const syrup = normalizeConversion({
      hasBox: true,
      hasStrip: false,
      baseUnitName: 'Bottle',
      piecesPerBox: 12,
      boxPrice: 1200,
      piecePrice: 110,
    });
    expect(syrup.hasStrip).toBe(false);
    expect(syrup.piecesPerBox).toBe(12);
    const mixed = calculateSaleUnits(syrup, { mode: 'mixed', boxQty: 1, stripQty: 5, pieceQty: 2 });
    expect(mixed.stripQty).toBe(0);
    expect(mixed.totalPieces).toBe(14);
    expect(mixed.grossAmount).toBe(1420);
  });

  test('decomposes stock pieces accurately', () => {
    const dec = decomposeStockPieces(235, paracetamol);
    expect(dec.boxes).toBe(2);
    expect(dec.strips).toBe(3);
    expect(dec.pieces).toBe(5);
  });
});

describe('4. Bilingual Amount in Words & Offline Password/PIN Crypto', () => {
  test('converts NPR amounts into both English and Nepali words', () => {
    expect(numberToEnglishWords(1175)).toBe('Rupees One Thousand One Hundred Seventy Five Only');
    expect(numberToNepaliWords(1175)).toBe('रु. एक हजार एक सय पचहत्तर मात्र');
  });

  test('hashes and verifies password and PIN deterministically offline', async () => {
    const salt = generateSalt();
    const hash = await hashSecret('Secret@123', salt);
    expect(await verifySecret('Secret@123', salt, hash)).toBe(true);
    expect(await verifySecret('WrongPass', salt, hash)).toBe(false);
  });
});

describe('5. Transactional POS Billing, Stock Integrity, Expired Block, Credit Notes, Backup & Restore', () => {
  const testUser: User = {
    id: 'usr_owner',
    username: 'owner',
    fullName: 'Ram Bahadur',
    role: 'owner',
    passwordHash: 'x',
    passwordSalt: 'y',
    active: true,
    permissions: getRoleDefaultPermissions('owner'),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    version: 1,
  };

  const med: Medicine = {
    id: 'med_para',
    name: 'PARACETAMOL 500 MG',
    genericName: 'Acetaminophen',
    brandName: 'Cetamol',
    companyName: 'Nepal Pharma',
    category: 'Analgesic / Antipyretic',
    medicineType: 'Tablet',
    strength: '500 mg',
    barcode: '8901234567890',
    minStockPieces: 50,
    rackNumber: 'A-1',
    supplierId: 'sup_1',
    supplierName: 'Himalayan Medico',
    prescriptionRequired: false,
    vatApplicable: false,
    hasBox: true,
    hasStrip: true,
    baseUnitName: 'Tablet',
    stripsPerBox: 10,
    piecesPerStrip: 10,
    piecesPerBox: 100,
    boxPrice: 500,
    stripPrice: 50,
    piecePrice: 5,
    mrp: 50,
    purchasePriceBox: 350,
    purchasePricePiece: 3.5,
    active: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    version: 1,
  };

  beforeEach(async () => {
    db.resetMemoryForTests();
    const settings = {
      ...createDefaultShopSettings(),
      pharmacyName: 'Alpine Care Pharmacy',
      pharmacyNameNe: 'अल्पाइन केयर फार्मेसी',
      panNumber: '609630237',
      setupCompleted: true,
    };
    await db.put('shopSettings', settings);
    await db.put('users', testUser);
    await db.put('medicines', med);
    const activeBatch: MedicineBatch = {
      id: 'bat_ok',
      medicineId: med.id,
      batchNumber: 'B-2027',
      mfgDate: '2026-01-01',
      expiryDate: '2028-12-31',
      purchasePricePiece: 3.5,
      sellingPricePiece: 5,
      mrp: 50,
      totalPieces: 500,
      initialPieces: 500,
      rackNumber: 'A-1',
      supplierId: 'sup_1',
      supplierName: 'Himalayan Medico',
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: 1,
    };
    const expiredBatch: MedicineBatch = {
      ...activeBatch,
      id: 'bat_exp',
      batchNumber: 'B-OLD',
      expiryDate: '2025-01-01',
      totalPieces: 100,
      status: 'expired',
    };
    await db.put('batches', activeBatch);
    await db.put('batches', expiredBatch);

    const sup: Supplier = {
      id: 'sup_1',
      name: 'Himalayan Medico',
      contactPerson: 'Sita',
      phone: '9800000000',
      openingBalance: 0,
      totalPurchased: 0,
      totalPaid: 0,
      dueAmount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: 1,
    };
    await db.put('suppliers', sup);
  });

  test('blocks expired medicine sale strictly at DB transaction level', async () => {
    let err: Error | null = null;
    try {
      await createInvoiceTransaction({
        customerName: 'Test Patient',
        customerPhone: '9841000000',
        items: [
          {
            lineId: 'l1',
            medicineId: med.id,
            batchId: 'bat_exp',
            medicineName: med.name,
            genericName: med.genericName,
            batchNumber: 'B-OLD',
            expiryDate: '2025-01-01',
            baseUnitName: 'Tablet',
            hasBox: true,
            hasStrip: true,
            stripsPerBox: 10,
            piecesPerStrip: 10,
            piecesPerBox: 100,
            unitMode: 'strip',
            boxQty: 0,
            stripQty: 1,
            pieceQty: 0,
            totalPieces: 10,
            unitSummary: '1 Strip',
            boxPrice: 500,
            stripPrice: 50,
            piecePrice: 5,
            displayRate: 50,
            grossAmount: 50,
            discountPercent: 0,
            discountAmount: 0,
            vatApplicable: false,
            taxableAmount: 0,
            vatAmount: 0,
            lineTotal: 50,
            purchaseCostPiece: 3.5,
            purchaseCostTotal: 35,
          },
        ],
        billDiscountPercent: 0,
        billDiscountAmount: 0,
        vatRate: 0,
        paidAmount: 50,
        paymentMethod: 'cash',
        paymentBreakdown: { cash: 50, card: 0, qr: 0 },
        user: testUser,
      });
    } catch (e) {
      err = e as Error;
    }
    expect(err?.message).toContain('EXPIRED_BLOCKED');
  });

  test('deducts mixed qty stock, prevents duplicate tx, edits stock cleanly, returns with Credit Note, and cancels cleanly', async () => {
    const txId = 'tx-unique-001';
    const inv = await createInvoiceTransaction({
      transactionId: txId,
      customerName: 'Hari Prasad',
      customerPhone: '9841222333',
      items: [
        {
          lineId: 'l1',
          medicineId: med.id,
          batchId: 'bat_ok',
          medicineName: med.name,
          genericName: med.genericName,
          batchNumber: 'B-2027',
          expiryDate: '2028-12-31',
          baseUnitName: 'Tablet',
          hasBox: true,
          hasStrip: true,
          stripsPerBox: 10,
          piecesPerStrip: 10,
          piecesPerBox: 100,
          unitMode: 'mixed',
          boxQty: 2,
          stripQty: 3,
          pieceQty: 5,
          totalPieces: 235,
          unitSummary: '2 Box + 3 Strip + 5 Tablet',
          boxPrice: 500,
          stripPrice: 50,
          piecePrice: 5,
          displayRate: 5,
          grossAmount: 1175,
          discountPercent: 0,
          discountAmount: 0,
          vatApplicable: false,
          taxableAmount: 0,
          vatAmount: 0,
          lineTotal: 1175,
          purchaseCostPiece: 3.5,
          purchaseCostTotal: 822.5,
        },
      ],
      billDiscountPercent: 0,
      billDiscountAmount: 0,
      vatRate: 0,
      paidAmount: 1000,
      paymentMethod: 'partial',
      paymentBreakdown: { cash: 1000, card: 0, qr: 0 },
      user: testUser,
    });

    // Stock deducted from 500 -> 265
    expect((await db.get('batches', 'bat_ok'))!.totalPieces).toBe(265);
    expect(inv.dueAmount).toBe(175);

    // Duplicate prevention: same transactionId returns same invoice & does not double-deduct stock!
    const dupInv = await createInvoiceTransaction({
      transactionId: txId,
      customerName: 'Hari Prasad',
      customerPhone: '9841222333',
      items: inv.items,
      billDiscountPercent: 0,
      billDiscountAmount: 0,
      vatRate: 0,
      paidAmount: 1000,
      paymentMethod: 'partial',
      paymentBreakdown: { cash: 1000, card: 0, qr: 0 },
      user: testUser,
    });
    expect(dupInv.id).toBe(inv.id);
    expect((await db.get('batches', 'bat_ok'))!.totalPieces).toBe(265);

    // Edit bill: reduce from 235 -> 200 pieces (+35 restored => 300)
    await editInvoiceTransaction({
      invoiceId: inv.id,
      newItems: [{ ...inv.items[0], totalPieces: 200, grossAmount: 1000, lineTotal: 1000 }],
      billDiscountPercent: 0,
      billDiscountAmount: 0,
      paidAmount: 1000,
      paymentMethod: 'cash',
      customerName: 'Hari Prasad',
      customerPhone: '9841222333',
      reason: 'Customer reduced qty',
      user: testUser,
    });
    expect((await db.get('batches', 'bat_ok'))!.totalPieces).toBe(300);

    // Partial Return: return 20 pieces -> Credit Note issued, stock 300 -> 320
    const { creditNote } = await returnInvoiceItemsTransaction({
      invoiceId: inv.id,
      returnQuantities: { l1: 20 },
      reason: 'Returned 2 strips',
      user: testUser,
    });
    expect(creditNote.invoiceType).toBe('CREDIT_NOTE');
    expect((await db.get('batches', 'bat_ok'))!.totalPieces).toBe(320);

    // Cancel remaining bill -> restores remaining 180 pieces -> back to 500!
    await cancelInvoiceTransaction({ invoiceId: inv.id, reason: 'Voided', user: testUser });
    expect((await db.get('batches', 'bat_ok'))!.totalPieces).toBe(500);

    // Purchase entry increments stock +200 -> 700
    await createPurchaseTransaction({
      supplierId: 'sup_1',
      purchaseInvoiceNumber: 'PUR-901',
      dateAd: '2026-12-28',
      dateBs: '2083/09/13',
      items: [
        {
          lineId: 'pl1',
          medicineId: med.id,
          medicineName: med.name,
          batchNumber: 'B-2027',
          mfgDate: '2026-01-01',
          expiryDate: '2028-12-31',
          boxQty: 2,
          stripQty: 0,
          pieceQty: 0,
          totalPieces: 200,
          purchasePricePerPiece: 3.5,
          purchasePricePerBox: 350,
          sellingPricePiece: 5,
          mrp: 50,
          discountAmount: 0,
          taxAmount: 0,
          lineTotal: 700,
          rackNumber: 'A-1',
        },
      ],
      paidAmount: 500,
      user: testUser,
    });
    expect((await db.get('batches', 'bat_ok'))!.totalPieces).toBe(700);
    expect((await db.get('suppliers', 'sup_1'))!.dueAmount).toBe(200);

    // Verify Bilingual Nepal Bill Pad HTML includes BOTH Nepali & English + PAN boxes + Words
    const settings = (await db.get('shopSettings', 'default'))!;
    const billHtml = renderInvoiceHtml(inv, settings, 'billpad', 'both');
    expect(billHtml).toContain('प्यान नं. / PAN NO.');
    expect(billHtml).toContain('क्र.सं. / S.NO.');
    expect(billHtml).toContain('अक्षरमा रुपैयाँ / In words rupees');
    expect(billHtml).toContain('अल्पाइन केयर फार्मेसी');
    expect(billHtml).toContain('Alpine Care Pharmacy');

    // Verify ESC/POS bytes, PDF bytes, QR SVG, ZIP backup & Selective Restore + Pre-Restore Snapshot
    expect(buildEscPosBytes(inv, settings).length).toBeGreaterThan(80);
    const pdfBytes = buildSimplePdfBytes('Test', ['Line 1']);
    expect(new TextDecoder().decode(pdfBytes.slice(0, 8))).toBe('%PDF-1.4');
    expect(generateQrSvg('{"url":"http://192.168.1.5:8080"}')).toContain('<svg');

    const xlsxBytes = buildXlsxBytes([{ name: 'Sales', headers: ['Inv', 'Total'], rows: [['INV-1', 1175]] }]);
    const xlsxEntries = await extractZipArchive(xlsxBytes);
    expect(xlsxEntries['xl/workbook.xml']).toContain('Sales');

    const { bytes: zipBytes } = await buildBackupZipBytes();
    const zipEntries = await extractZipArchive(zipBytes);
    expect(zipEntries['manifest.json']).toBeDefined();
    expect(zipEntries['medicines.json']).toBeDefined();
    expect(zipEntries['audit_history.json']).toBeDefined();
    expect(zipEntries['database_backup.json']).toBeDefined();

    // Clear medicines, then restore ONLY medicines and verify automatic Pre-Restore safety snapshot was created!
    await db.clear('medicines');
    expect((await db.getAll('medicines')).length).toBe(0);
    const parsedZip = await parseBackupBytes('backup.zip', zipBytes);
    const restoreRes = await restoreSelectedDatasets({
      payload: parsedZip,
      selectedKeys: ['medicines'],
      user: testUser,
    });
    expect((await db.getAll('medicines')).length).toBe(1);
    const preSnap = await db.get('backupSnapshots', restoreRes.preRestoreSnapshotId);
    expect(preSnap?.reason).toBe('pre_restore');
  });
});

describe('6. Offline Romanized English -> Nepali Devanagari Transliteration', () => {
  test('converts common pharmacy names, Nepali names, and places accurately', () => {
    expect(romanizedToNepali('Himalayan Care Pharmacy')).toBe('हिमालयन केयर फार्मेसी');
    expect(romanizedToNepali('Shree Krishna Medical Hall')).toBe('श्री कृष्ण मेडिकल हल');
    expect(romanizedToNepali('Ram Bahadur Thapa')).toBe('राम बहादुर थापा');
    expect(romanizedToNepali('Putalisadak, Kathmandu')).toBe('पुतलीसडक, काठमाडौँ');
  });

  test('phonetically transliterates custom names and preserves existing Devanagari', () => {
    expect(romanizedToNepali('prem')).toBe('प्रेम');
    expect(romanizedToNepali('suman')).toBe('सुमन');
    expect(romanizedToNepali('हिमालयन pharmacy')).toBe('हिमालयन फार्मेसी');
  });
});

describe('7. Named Password-Protected Backup & Exact Full Restore', () => {
  test('saves backup name and password, encrypts payload, rejects wrong password, and restores identical data', async () => {
    db.resetMemoryForTests();
    const passSalt = generateSalt();
    const passHash = await hashSecret('OwnerPass@2083', passSalt);
    const pinSalt = generateSalt();
    const pinHash = await hashSecret('4321', pinSalt);

    const owner: User = {
      id: 'usr_real_owner',
      username: 'jahagir',
      fullName: 'Jahagir Pharmacy Owner',
      role: 'owner',
      passwordHash: passHash,
      passwordSalt: passSalt,
      pinHash,
      pinSalt,
      active: true,
      permissions: getRoleDefaultPermissions('owner'),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: 1,
    };

    const settings = {
      ...createDefaultShopSettings(),
      pharmacyName: 'Janata Care Pharmacy',
      pharmacyNameNe: 'जनता केयर फार्मेसी',
      ownerName: 'Jahagir',
      panNumber: '601234567',
      setupCompleted: true,
    };

    await db.put('shopSettings', settings);
    await db.put('users', owner);
    await db.put('calculatorHistory', {
      id: 'calc_1',
      expression: '100+250',
      result: '350',
      mode: 'standard',
      createdAt: new Date().toISOString(),
    });
    await db.put('syncDevices', {
      id: 'dev_1',
      deviceId: 'DEV-01',
      deviceName: 'Cashier Phone',
      role: 'client',
      ipAddress: '192.168.1.25',
      serverUrl: 'http://192.168.1.10:8080',
      status: 'connected',
      pairedAt: new Date().toISOString(),
    });

    const { bytes, isProtected, backupName } = await buildBackupZipBytes({
      backupName: 'Janata_Master_Backup',
      password: 'BackupPassword#99',
      createdByUser: owner.fullName,
    });
    expect(isProtected).toBe(true);
    expect(backupName).toBe('Janata_Master_Backup');

    // Confirm plaintext shop data is NOT leaked in encrypted ZIP entries
    const rawZip = await extractZipArchive(bytes);
    expect(rawZip['manifest.json']).toBeDefined();
    expect(rawZip['encrypted_backup.bin']).toBeDefined();
    expect(rawZip['medicines.json']).toBeUndefined();
    expect(rawZip['users.json']).toBeUndefined();
    expect(rawZip['encrypted_backup.bin']).not.toContain('Janata Care Pharmacy');

    // Inspect metadata shows saved backup name & protected flag
    const inspected = await inspectBackupBytes('test.zip', bytes);
    expect(inspected.isProtected).toBe(true);
    expect(inspected.backupName).toBe('Janata_Master_Backup');

    // Wrong password must be rejected
    let wrongErr = '';
    try {
      await unlockBackupFile(inspected, 'WrongPassword');
    } catch (e) {
      wrongErr = e instanceof Error ? e.message : String(e);
    }
    expect(wrongErr.toLowerCase()).toContain('invalid backup password');

    // Correct password unlocks the exact payload
    const unlocked = await unlockBackupFile(inspected, 'BackupPassword#99');
    expect(unlocked.backupName).toBe('Janata_Master_Backup');

    // Wipe entire database (simulates fresh install on new device)
    for (const store of ['shopSettings', 'users', 'calculatorHistory', 'syncDevices'] as const) {
      await db.clear(store);
    }
    expect((await db.getAll('users')).length).toBe(0);

    // Restore ALL datasets from unlocked backup
    await restoreSelectedDatasets({
      payload: unlocked,
      selectedKeys: ALL_BACKUP_DATASET_KEYS,
      user: owner,
      skipPreBackup: true,
    });

    // Verify exact same shop, password login, PIN login, calculator history & paired device
    const restoredShop = await db.get('shopSettings', 'default');
    expect(restoredShop?.pharmacyName).toBe('Janata Care Pharmacy');
    expect(restoredShop?.pharmacyNameNe).toBe('जनता केयर फार्मेसी');
    expect(restoredShop?.panNumber).toBe('601234567');

    const restoredUsers = await db.getAll('users');
    expect(restoredUsers.length).toBe(1);
    const ru = restoredUsers[0];
    expect(ru.username).toBe('jahagir');
    expect(await verifySecret('OwnerPass@2083', ru.passwordSalt, ru.passwordHash)).toBe(true);
    expect(await verifySecret('4321', ru.pinSalt!, ru.pinHash!)).toBe(true);
    expect((await db.getAll('calculatorHistory')).length).toBe(1);
    expect((await db.getAll('syncDevices')).length).toBe(1);
  });
});

describe('8. Dual Excel+JSON Backup & Real-Time Auto-Restore on App Open', () => {
  test('exports restorable .xlsx backup with _FullBackupData and auto-restores empty DB on startup', async () => {
    await db.clear('users');
    await db.clear('shopSettings');
    const now = new Date().toISOString();
    const passSalt = generateSalt();
    const passHash = await hashSecret('ExcelPass#123', passSalt);
    const owner: User = {
      id: 'usr_rt_1',
      username: 'jahagir',
      fullName: 'Jahagir',
      phone: '+9779800961009',
      role: 'owner',
      passwordSalt: passSalt,
      passwordHash: passHash,
      active: true,
      permissions: getRoleDefaultPermissions('owner'),
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    await db.put('users', owner);
    await db.put('shopSettings', {
      ...createDefaultShopSettings(),
      pharmacyName: 'Jahagir Medicos',
      pharmacyNameNe: 'जहागीर मेडिकोज',
      setupCompleted: true,
      updatedAt: now,
      version: 1,
    });

    // Build & inspect restorable Excel backup
    const fullData = await collectFullBackupData('Dual_Excel_Test');
    const xlsxBytes = buildFullBackupExcelBytes(fullData);
    const xlsxEntries = await extractZipArchive(xlsxBytes);
    expect(xlsxEntries['xl/workbook.xml']).toContain('_FullBackupData');
    expect(xlsxEntries['xl/workbook.xml']).toContain('Medicines');

    const inspectedXlsx = await inspectBackupBytes('Dual_Excel_Test.xlsx', xlsxBytes);
    expect(inspectedXlsx.isProtected).toBe(false);
    expect(inspectedXlsx.payload?.backupName).toBe('Dual_Excel_Test');
    expect(inspectedXlsx.payload?.datasets.users.length).toBe(1);

    // Save real-time auto-backup snapshot
    const saved = await saveRealtimeAutoBackup('manual');
    expect(saved).toBe(true);

    // Simulate clearing app DB (fresh app open)
    await db.clear('users');
    await db.clear('shopSettings');
    expect((await db.getAll('users')).length).toBe(0);

    // Auto-restore on app open recovers exact shop & user credentials
    const autoRes = await tryAutoRestoreOnAppOpen();
    expect(autoRes.restored).toBe(true);
    const restoredShop = await db.get('shopSettings', 'default');
    const restoredUsers = await db.getAll('users');
    expect(restoredShop?.pharmacyName).toBe('Jahagir Medicos');
    expect(restoredUsers.length).toBe(1);
    expect(await verifySecret('ExcelPass#123', restoredUsers[0].passwordSalt, restoredUsers[0].passwordHash)).toBe(true);
  });
});

describe('9. Wi-Fi SQLite QR Code Pairing Parser', () => {
  test('parses JSON QR payload, Phone Camera pairing URL, and plain 6-digit code', () => {
    const jsonQr = parseSyncQrData(
      JSON.stringify({
        type: 'MY_PHARMACY_LAN_SYNC',
        serverUrl: 'http://192.168.1.50:8080/',
        pairingCode: '654321',
      })
    );
    expect(jsonQr).toEqual({ serverUrl: 'http://192.168.1.50:8080', pairingCode: '654321' });

    const urlQr = parseSyncQrData(
      'http://192.168.1.50:8080/?syncUrl=http%3A%2F%2F192.168.1.50%3A8080&pair=778899'
    );
    expect(urlQr).toEqual({ serverUrl: 'http://192.168.1.50:8080', pairingCode: '778899' });

    const plainCode = parseSyncQrData('123456');
    expect(plainCode).toEqual({ pairingCode: '123456' });

    expect(parseSyncQrData('not-a-qr')).toBeNull();
  });
});

describe('10. Ed25519 1-Key=1-Device Licensing & 1-Month Free Trial', () => {
  test('pure-TS RFC 8032 Ed25519 cross-verifies 100% with Node native crypto', () => {
    const { privateKey, publicKey } = nodeCrypto.generateKeyPairSync('ed25519');
    const privSeed = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
    const expectedPub = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);

    const derivedPub = ed25519GetPublicKey(new Uint8Array(privSeed));
    expect(bytesToHex(derivedPub)).toBe(expectedPub.toString('hex'));

    const msg = new TextEncoder().encode('MY-PHARMACY-DEVICE-LOCK-TEST-2083');
    const sigTs = ed25519Sign(msg, new Uint8Array(privSeed));
    expect(ed25519Verify(sigTs, msg, derivedPub)).toBe(true);
    expect(nodeCrypto.verify(null, Buffer.from(msg), publicKey, Buffer.from(sigTs))).toBe(true);

    // Reverse direction: signature created by Node native crypto must verify in pure-TS ed25519Verify
    const sigNode = new Uint8Array(nodeCrypto.sign(null, Buffer.from(msg), privateKey));
    expect(ed25519Verify(sigNode, msg, derivedPub)).toBe(true);

    // Embedded production public key is valid 32-byte hex
    expect(hexToBytes(LICENSE_PUBLIC_KEY_HEX).length).toBe(32);
  });

  test('enforces strict 1-Key = 1-Device lock, tamper rejection, and plan expiry', () => {
    const { privateKey, publicKey } = nodeCrypto.generateKeyPairSync('ed25519');
    const privHex = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32).toString('hex');
    const pubHex = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');

    const { licenseKey: key1M } = createDeviceLicenseKey({
      deviceCode: 'MP-AAAA-1111',
      plan: '1_month',
      privateKeyHex: privHex,
      customer: 'Shree Ganesh Pharmacy',
      issuedAtDate: '2026-12-30',
    });
    const { licenseKey: keyUnl } = createDeviceLicenseKey({
      deviceCode: 'MP-AAAA-1111',
      plan: 'unlimited',
      privateKeyHex: privHex,
      issuedAtDate: '2026-12-30',
    });

    const day1Ms = new Date('2026-12-31T10:00:00Z').getTime();
    // Valid on Device A
    const okA = verifyDeviceLicenseKey(key1M, 'MP-AAAA-1111', day1Ms, pubHex);
    expect(okA.ok).toBe(true);
    if (okA.ok) {
      expect(okA.matched.plan).toBe('1_month');
      expect(okA.matched.customer).toBe('Shree Ganesh Pharmacy');
    }

    // REJECTED on Device B (cannot share 1 key to 2 phones/PCs!)
    const failB = verifyDeviceLicenseKey(key1M, 'MP-BBBB-2222', day1Ms, pubHex);
    expect(failB.ok).toBe(false);
    if (!failB.ok) expect(failB.code).toBe('WRONG_DEVICE');

    // REJECTED if someone tampers with payload or signature
    const parts = key1M.split('.');
    const tampered = `${parts[0]}.${parts[1].slice(0, -2)}AA`;
    const failTamper = verifyDeviceLicenseKey(tampered, 'MP-AAAA-1111', day1Ms, pubHex);
    expect(failTamper.ok).toBe(false);
    if (!failTamper.ok) expect(failTamper.code).toBe('INVALID_SIGNATURE');

    // REJECTED after 30-day expiry
    const day35Ms = new Date('2027-02-05T10:00:00Z').getTime();
    const failExp = verifyDeviceLicenseKey(key1M, 'MP-AAAA-1111', day35Ms, pubHex);
    expect(failExp.ok).toBe(false);
    if (!failExp.ok) expect(failExp.code).toBe('EXPIRED');

    // Unlimited key remains valid far in the future on Device A, still blocked on Device B
    const year2035Ms = new Date('2035-01-01T00:00:00Z').getTime();
    const okUnl = verifyDeviceLicenseKey(keyUnl, 'MP-AAAA-1111', year2035Ms, pubHex);
    expect(okUnl.ok).toBe(true);
    const failUnlB = verifyDeviceLicenseKey(keyUnl, 'MP-BBBB-2222', year2035Ms, pubHex);
    expect(failUnlB.ok).toBe(false);
  });

  test('grants automatic 30-day Free Trial, locks on Day 31, blocks clock rollback, and excludes license from backups', async () => {
    db.resetMemoryForTests();
    const startMs = new Date('2026-12-30T12:00:00Z').getTime();

    // Day 1: Automatic 1-Month (30-Day) Free Trial
    const rec = await getOrInitDeviceLicense(startMs);
    expect(rec.deviceCode).toMatch(/^MP-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    const day1Eval = await evaluateAppLicense(startMs);
    expect(day1Eval.allowed).toBe(true);
    expect(day1Eval.expired).toBe(false);
    expect(day1Eval.plan).toBe('free_trial');
    expect(day1Eval.daysLeft).toBe(30);

    // Day 15: Still active with 15 days left
    const day15Ms = startMs + 15 * 24 * 60 * 60 * 1000;
    const day15Eval = await evaluateAppLicense(day15Ms);
    expect(day15Eval.allowed).toBe(true);
    expect(day15Eval.daysLeft).toBe(15);

    // Anti-clock rollback: setting clock back 3 days from Day 15 locks app
    const rolledBackMs = day15Ms - 3 * 24 * 60 * 60 * 1000;
    const rollbackEval = await evaluateAppLicense(rolledBackMs);
    expect(rollbackEval.clockTampered).toBe(true);
    expect(rollbackEval.allowed).toBe(false);
    expect(rollbackEval.expired).toBe(true);

    // Day 31: Free trial expires automatically
    const day31Ms = startMs + 31 * 24 * 60 * 60 * 1000;
    const day31Eval = await evaluateAppLicense(day31Ms);
    expect(day31Eval.allowed).toBe(false);
    expect(day31Eval.expired).toBe(true);
    expect(day31Eval.daysLeft).toBe(0);

    // Backup isolation: deviceLicense must NEVER be exported into backups
    const backup = await collectFullBackupData('License_Isolation_Check');
    expect((backup.datasets as Record<string, unknown>).deviceLicense).toBeUndefined();
  });
});

