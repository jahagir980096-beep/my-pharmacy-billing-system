import { describe, expect, test, beforeEach } from 'bun:test';
import { adToBs, bsToAd, formatBsDate, getNepalFiscalYear } from '../src/utils/bsCalendar';
import { NEPAL_DISTRICTS, NEPAL_LOCAL_LEVELS, NEPAL_PROVINCES, getDistrictsByProvince, getLocalLevelsByDistrict } from '../src/utils/nepalAddress';
import { calculateSaleUnits, decomposeStockPieces, normalizeConversion } from '../src/utils/unitConversion';
import { numberToEnglishWords, numberToNepaliWords } from '../src/utils/numberToWords';
import { romanizedToNepali } from '../src/utils/nepaliTransliterate';
import { hashSecret, verifySecret, generateSalt } from '../src/utils/crypto';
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
  buildBackupZipBytes,
  buildXlsxBytes,
  extractZipArchive,
  parseBackupBytes,
  restoreSelectedDatasets,
} from '../src/services/zipAndExcel';
import { buildSimplePdfBytes, generateQrSvg } from '../src/services/pdfAndQr';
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

