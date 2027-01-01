import type {
  AuditLog,
  BackupSnapshot,
  CalculatorHistoryItem,
  Customer,
  CustomerPayment,
  DeviceLicenseRecord,
  Invoice,
  InvoiceItem,
  LoginHistory,
  Medicine,
  MedicineBatch,
  PaymentBreakdown,
  PaymentMethod,
  Purchase,
  PurchaseItem,
  ShopSettings,
  StockAdjustment,
  Supplier,
  SupplierPayment,
  SyncConflict,
  SyncDevice,
  SyncHistoryItem,
  SyncQueueItem,
  User,
  UserPermissions,
  UserRole,
} from '../types';
import { daysUntilDate, getNepalFiscalYear, getTodayDualDate } from '../utils/bsCalendar';
import { generateId } from '../utils/crypto';
import { createEmptyNepalAddress } from '../utils/nepalAddress';
import { roundMoney } from '../utils/unitConversion';

export const STORE_NAMES = [
  'shopSettings',
  'users',
  'loginHistory',
  'medicines',
  'batches',
  'customers',
  'customerPayments',
  'suppliers',
  'supplierPayments',
  'invoices',
  'purchases',
  'stockAdjustments',
  'auditLogs',
  'calculatorHistory',
  'syncDevices',
  'syncHistory',
  'syncConflicts',
  'syncQueue',
  'backupSnapshots',
  'deviceLicense',
] as const;

export type StoreName = (typeof STORE_NAMES)[number];

export interface StoreTypeMap {
  shopSettings: ShopSettings;
  users: User;
  loginHistory: LoginHistory;
  medicines: Medicine;
  batches: MedicineBatch;
  customers: Customer;
  customerPayments: CustomerPayment;
  suppliers: Supplier;
  supplierPayments: SupplierPayment;
  invoices: Invoice;
  purchases: Purchase;
  stockAdjustments: StockAdjustment;
  auditLogs: AuditLog;
  calculatorHistory: CalculatorHistoryItem;
  syncDevices: SyncDevice;
  syncHistory: SyncHistoryItem;
  syncConflicts: SyncConflict;
  syncQueue: SyncQueueItem;
  backupSnapshots: BackupSnapshot;
  deviceLicense: DeviceLicenseRecord;
}

const DB_NAME = 'MyPharmacyBillingSystemDB';
const DB_VERSION = 2;

// Native IndexedDB wrapper with automatic in-memory fallback for headless Node/Bun unit tests
class PharmacyDatabase {
  private idbPromise: Promise<IDBDatabase> | null = null;
  private memStores: Map<StoreName, Map<string, unknown>> = new Map();
  private useMemory: boolean;

  constructor() {
    this.useMemory = typeof globalThis.indexedDB === 'undefined';
    for (const name of STORE_NAMES) {
      this.memStores.set(name, new Map());
    }
  }

  resetMemoryForTests() {
    for (const name of STORE_NAMES) {
      this.memStores.set(name, new Map());
    }
  }

  private openIDB(): Promise<IDBDatabase> {
    if (this.idbPromise) return this.idbPromise;
    this.idbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORE_NAMES) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name, { keyPath: 'id' });
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.idbPromise;
  }

  async getAll<K extends StoreName>(store: K): Promise<StoreTypeMap[K][]> {
    if (this.useMemory) {
      return Array.from(this.memStores.get(store)!.values()).map((v) => structuredClone(v) as StoreTypeMap[K]);
    }
    const idb = await this.openIDB();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(store, 'readonly');
      const req = tx.objectStore(store).getAll();
      req.onsuccess = () => resolve((req.result || []) as StoreTypeMap[K][]);
      req.onerror = () => reject(req.error);
    });
  }

  async get<K extends StoreName>(store: K, id: string): Promise<StoreTypeMap[K] | undefined> {
    if (this.useMemory) {
      const v = this.memStores.get(store)!.get(id);
      return v ? (structuredClone(v) as StoreTypeMap[K]) : undefined;
    }
    const idb = await this.openIDB();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(id);
      req.onsuccess = () => resolve(req.result as StoreTypeMap[K] | undefined);
      req.onerror = () => reject(req.error);
    });
  }

  async put<K extends StoreName>(store: K, record: StoreTypeMap[K]): Promise<void> {
    if (this.useMemory) {
      this.memStores.get(store)!.set((record as { id: string }).id, structuredClone(record));
      this.emitChange(store);
      return;
    }
    const idb = await this.openIDB();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(store, 'readwrite');
      tx.objectStore(store).put(record);
      tx.oncomplete = () => {
        this.emitChange(store);
        resolve();
      };
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  async bulkPut<K extends StoreName>(store: K, records: StoreTypeMap[K][]): Promise<void> {
    if (records.length === 0) return;
    if (this.useMemory) {
      const map = this.memStores.get(store)!;
      for (const r of records) map.set((r as { id: string }).id, structuredClone(r));
      this.emitChange(store);
      return;
    }
    const idb = await this.openIDB();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(store, 'readwrite');
      const os = tx.objectStore(store);
      for (const r of records) os.put(r);
      tx.oncomplete = () => {
        this.emitChange(store);
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  async clear(store: StoreName): Promise<void> {
    if (this.useMemory) {
      this.memStores.get(store)!.clear();
      this.emitChange(store);
      return;
    }
    const idb = await this.openIDB();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(store, 'readwrite');
      tx.objectStore(store).clear();
      tx.oncomplete = () => {
        this.emitChange(store);
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  async count(store: StoreName): Promise<number> {
    if (this.useMemory) return this.memStores.get(store)!.size;
    const idb = await this.openIDB();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(store, 'readonly');
      const req = tx.objectStore(store).count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  private changeListeners = new Set<(store: StoreName) => void>();

  onChange(listener: (store: StoreName) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private emitChange(store: StoreName) {
    if (store === 'backupSnapshots' || store === 'syncQueue') return;
    for (const listener of this.changeListeners) {
      try {
        listener(store);
      } catch {
        // never break DB writes
      }
    }
  }

  // Atomic multi-store batch commit (either all writes succeed or none)
  async atomicWrite(ops: Array<{ store: StoreName; record: unknown }>): Promise<void> {
    if (ops.length === 0) return;
    const storeSet = Array.from(new Set(ops.map((o) => o.store)));
    if (this.useMemory) {
      for (const op of ops) {
        this.memStores.get(op.store)!.set((op.record as { id: string }).id, structuredClone(op.record));
      }
      storeSet.forEach((s) => this.emitChange(s));
      return;
    }
    const idb = await this.openIDB();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(storeSet, 'readwrite');
      for (const op of ops) {
        tx.objectStore(op.store).put(op.record);
      }
      tx.oncomplete = () => {
        storeSet.forEach((s) => this.emitChange(s));
        resolve();
      };
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Atomic transaction aborted'));
    });
  }
}

export const db = new PharmacyDatabase();

export function onDatabaseChange(listener: (store: StoreName) => void): () => void {
  return db.onChange(listener);
}

export function getOrCreateDeviceId(): string {
  const key = 'my_pharmacy_device_id';
  try {
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const created = `DEV-${generateId().slice(0, 8).toUpperCase()}`;
    localStorage.setItem(key, created);
    return created;
  } catch {
    return 'DEV-LOCAL';
  }
}

export function getRoleDefaultPermissions(role: UserRole): UserPermissions {
  switch (role) {
    case 'owner':
      return {
        posBilling: true,
        manageMedicines: true,
        deleteMedicines: true,
        managePurchases: true,
        manageSuppliers: true,
        editBills: true,
        cancelOrReturnBills: true,
        viewReports: true,
        stockAdjustments: true,
        manageSettings: true,
        manageUsers: true,
        backupRestore: true,
        syncDevices: true,
      };
    case 'admin':
      return {
        posBilling: true,
        manageMedicines: true,
        deleteMedicines: true,
        managePurchases: true,
        manageSuppliers: true,
        editBills: true,
        cancelOrReturnBills: true,
        viewReports: true,
        stockAdjustments: true,
        manageSettings: true,
        manageUsers: true,
        backupRestore: true,
        syncDevices: true,
      };
    case 'cashier':
      return {
        posBilling: true,
        manageMedicines: false,
        deleteMedicines: false,
        managePurchases: false,
        manageSuppliers: false,
        editBills: false,
        cancelOrReturnBills: true,
        viewReports: true,
        stockAdjustments: false,
        manageSettings: false,
        manageUsers: false,
        backupRestore: false,
        syncDevices: true,
      };
    case 'staff':
    default:
      return {
        posBilling: true,
        manageMedicines: true,
        deleteMedicines: false,
        managePurchases: true,
        manageSuppliers: false,
        editBills: false,
        cancelOrReturnBills: false,
        viewReports: false,
        stockAdjustments: true,
        manageSettings: false,
        manageUsers: false,
        backupRestore: false,
        syncDevices: false,
      };
  }
}

export function createDefaultShopSettings(): ShopSettings {
  const today = getTodayDualDate();
  return {
    id: 'default',
    pharmacyName: '',
    pharmacyNameNe: '',
    ownerName: '',
    logoDataUrl: '',
    panNumber: '',
    vatRegistered: false,
    vatNumber: '',
    defaultVatRate: 0,
    registrationNumber: '',
    licenseNumber: '',
    phone: '',
    email: '',
    address: createEmptyNepalAddress(),
    openingDateAd: today.ad,
    openingDateBs: today.bs,
    currency: 'NPR',
    currencySymbol: 'रु.',
    receiptHeaderEn: 'Get Well Soon! Genuine Medicines Guaranteed.',
    receiptHeaderNe: 'शीघ्र स्वास्थ्य लाभको कामना! शुद्ध औषधिको विश्वास।',
    receiptFooterEn: 'Thank you for visiting! Please check medicines & expiry before leaving.',
    receiptFooterNe: 'धन्यवाद! कृपया औषधि र म्याद जाँच गरेर मात्र लैजानुहोला।',
    invoicePrefix: 'INV',
    creditNotePrefix: 'CN',
    nearExpiryAlertDays: 90,
    language: 'en',
    printer: {
      receiptFormat: 'billpad',
      paperWidth: '80mm',
      fontSize: 'normal',
      marginMm: 2,
      autoPrint: false,
      connectionType: 'browser',
      lanIp: '192.168.1.100',
      lanPort: 9100,
      bluetoothDeviceName: '',
      printLanguage: 'both',
      showLogo: true,
      showBatchExpiry: true,
    },
    setupCompleted: false,
    updatedAt: new Date().toISOString(),
    version: 1,
  };
}

function makeSyncQueueRecord(entityType: string, entityId: string, payload: unknown): SyncQueueItem {
  return {
    id: generateId('sq'),
    entityType,
    entityId,
    operation: 'upsert',
    payload: JSON.stringify(payload),
    createdAt: new Date().toISOString(),
    synced: 0,
  };
}

export async function enqueueSyncRecord(entityType: string, entityId: string, payload: unknown): Promise<void> {
  await db.put('syncQueue', makeSyncQueueRecord(entityType, entityId, payload));
}

function makeAuditRecord(params: {
  entityType: AuditLog['entityType'];
  entityId: string;
  action: string;
  summary: string;
  beforeData?: unknown;
  afterData?: unknown;
  user: Pick<User, 'id' | 'fullName' | 'role'>;
}): AuditLog {
  const today = getTodayDualDate();
  return {
    id: generateId('aud'),
    entityType: params.entityType,
    entityId: params.entityId,
    action: params.action,
    summary: params.summary,
    beforeData: params.beforeData !== undefined ? JSON.stringify(params.beforeData) : undefined,
    afterData: params.afterData !== undefined ? JSON.stringify(params.afterData) : undefined,
    userId: params.user.id,
    userName: params.user.fullName,
    userRole: params.user.role,
    deviceId: getOrCreateDeviceId(),
    dateAd: today.ad,
    dateBs: today.bs,
    createdAt: new Date().toISOString(),
  };
}

export async function appendAuditLog(params: {
  entityType: AuditLog['entityType'];
  entityId: string;
  action: string;
  summary: string;
  beforeData?: unknown;
  afterData?: unknown;
  user: Pick<User, 'id' | 'fullName' | 'role'>;
}): Promise<AuditLog> {
  const entry = makeAuditRecord(params);
  await db.atomicWrite([
    { store: 'auditLogs', record: entry },
    { store: 'syncQueue', record: makeSyncQueueRecord('auditLogs', entry.id, entry) },
  ]);
  return entry;
}

export async function generateNextInvoiceNumber(prefix: string, fiscalYear: string): Promise<string> {
  const fyCompact = fiscalYear.replace('/', '');
  const deviceTag = getOrCreateDeviceId().replace('DEV-', '').slice(0, 3);
  const all = await db.getAll('invoices');
  const matchingPrefix = `${prefix}-${fyCompact}-`;
  let maxSeq = 0;
  for (const inv of all) {
    if (inv.fiscalYear === fiscalYear && inv.invoiceNumber.startsWith(matchingPrefix)) {
      const tail = inv.invoiceNumber.slice(matchingPrefix.length).split('-')[0];
      const num = parseInt(tail, 10);
      if (!Number.isNaN(num) && num > maxSeq) maxSeq = num;
    }
  }
  const nextSeq = String(maxSeq + 1).padStart(5, '0');
  const deviceCount = await db.count('syncDevices');
  return deviceCount > 0 ? `${matchingPrefix}${nextSeq}-${deviceTag}` : `${matchingPrefix}${nextSeq}`;
}

export function computeInvoiceTotals(
  items: InvoiceItem[],
  billDiscountPercent: number,
  billDiscountAmountManual: number,
  vatEnabled: boolean,
  vatRate: number
) {
  const subtotal = roundMoney(items.reduce((sum, it) => sum + it.grossAmount, 0));
  const itemDiscounts = roundMoney(items.reduce((sum, it) => sum + it.discountAmount, 0));
  const afterItemDisc = roundMoney(Math.max(0, subtotal - itemDiscounts));

  const billDiscountAmount =
    billDiscountPercent > 0
      ? roundMoney((afterItemDisc * Math.min(100, billDiscountPercent)) / 100)
      : roundMoney(Math.min(afterItemDisc, Math.max(0, billDiscountAmountManual)));

  const totalDiscount = roundMoney(itemDiscounts + billDiscountAmount);
  const netAfterDiscount = roundMoney(Math.max(0, subtotal - totalDiscount));

  let taxableAmount = 0;
  let nonTaxableAmount = 0;
  const effectiveVatRate = vatEnabled && vatRate > 0 ? vatRate : 0;

  const updatedItems = items.map((it) => {
    const itemNet = roundMoney(Math.max(0, it.grossAmount - it.discountAmount));
    const share = afterItemDisc > 0 ? (itemNet / afterItemDisc) * billDiscountAmount : 0;
    const finalNet = roundMoney(Math.max(0, itemNet - share));
    const itemTaxable = vatEnabled && it.vatApplicable ? finalNet : 0;
    const itemVat = itemTaxable > 0 ? roundMoney((itemTaxable * effectiveVatRate) / 100) : 0;
    if (vatEnabled && it.vatApplicable) taxableAmount = roundMoney(taxableAmount + finalNet);
    else nonTaxableAmount = roundMoney(nonTaxableAmount + finalNet);
    return {
      ...it,
      taxableAmount: itemTaxable,
      vatAmount: itemVat,
      lineTotal: roundMoney(finalNet + itemVat),
    };
  });

  const vatAmount = effectiveVatRate > 0 ? roundMoney((taxableAmount * effectiveVatRate) / 100) : 0;
  const grandTotal = roundMoney(netAfterDiscount + vatAmount);

  return {
    items: updatedItems,
    subtotal,
    billDiscountAmount,
    totalDiscount,
    taxableAmount,
    nonTaxableAmount,
    vatRate: effectiveVatRate,
    vatAmount,
    grandTotal,
  };
}

export interface CreateInvoiceInput {
  transactionId?: string;
  customerName: string;
  customerPhone: string;
  customerAddress?: string;
  customerId?: string;
  doctorName?: string;
  prescriptionNumber?: string;
  items: InvoiceItem[];
  billDiscountPercent: number;
  billDiscountAmount: number;
  vatRate: number;
  paidAmount: number;
  paymentMethod: PaymentMethod;
  paymentBreakdown: PaymentBreakdown;
  notes?: string;
  user: Pick<User, 'id' | 'fullName' | 'role'>;
}

export async function createInvoiceTransaction(input: CreateInvoiceInput): Promise<Invoice> {
  if (!input.items || input.items.length === 0) throw new Error('Cannot save an empty bill');

  const transactionId = input.transactionId || generateId('tx');
  const existingInvoices = await db.getAll('invoices');
  const dup = existingInvoices.find((i) => i.transactionId === transactionId);
  if (dup) return dup;

  const today = getTodayDualDate();
  const fiscalYear = getNepalFiscalYear(today.ad);
  const settings = (await db.get('shopSettings', 'default')) || createDefaultShopSettings();

  const requiredByBatch = new Map<string, number>();
  for (const item of input.items) {
    if (item.totalPieces <= 0) throw new Error(`Invalid quantity for ${item.medicineName}`);
    requiredByBatch.set(item.batchId, (requiredByBatch.get(item.batchId) || 0) + item.totalPieces);
  }

  const nowIso = new Date().toISOString();
  const writes: Array<{ store: StoreName; record: unknown }> = [];

  for (const [batchId, neededPieces] of requiredByBatch.entries()) {
    const batch = await db.get('batches', batchId);
    if (!batch) throw new Error('Selected medicine batch not found');
    if (daysUntilDate(batch.expiryDate, today.ad) <= 0 || batch.status === 'expired') {
      throw new Error(`EXPIRED_BLOCKED: Batch ${batch.batchNumber} expired on ${batch.expiryDate} and cannot be sold.`);
    }
    if (batch.totalPieces < neededPieces) {
      throw new Error(
        `INSUFFICIENT_STOCK: Batch ${batch.batchNumber} has ${batch.totalPieces} pcs available, need ${neededPieces} pcs.`
      );
    }
    const remaining = batch.totalPieces - neededPieces;
    const updatedBatch: MedicineBatch = {
      ...batch,
      totalPieces: remaining,
      status: remaining === 0 ? 'depleted' : 'active',
      updatedAt: nowIso,
      version: (batch.version || 1) + 1,
    };
    writes.push({ store: 'batches', record: updatedBatch });
    writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('batches', updatedBatch.id, updatedBatch) });
  }

  const totals = computeInvoiceTotals(
    input.items,
    input.billDiscountPercent,
    input.billDiscountAmount,
    settings.vatRegistered,
    input.vatRate
  );

  const paidAmount = roundMoney(Math.max(0, input.paidAmount));
  const dueAmount = roundMoney(Math.max(0, totals.grandTotal - paidAmount));
  const changeAmount = roundMoney(Math.max(0, paidAmount - totals.grandTotal));

  let customerId = input.customerId;
  const cleanName = input.customerName.trim() || 'Walk-in Customer';
  const cleanPhone = input.customerPhone.trim();

  if (cleanPhone || (dueAmount > 0 && cleanName !== 'Walk-in Customer')) {
    const allCusts = await db.getAll('customers');
    let customer = customerId
      ? allCusts.find((c) => c.id === customerId)
      : cleanPhone
      ? allCusts.find((c) => c.phone === cleanPhone)
      : undefined;
    if (!customer) {
      customer = {
        id: generateId('cust'),
        name: cleanName,
        phone: cleanPhone,
        address: input.customerAddress?.trim() || undefined,
        totalPurchased: totals.grandTotal,
        totalPaid: Math.min(paidAmount, totals.grandTotal),
        dueAmount,
        createdAt: nowIso,
        updatedAt: nowIso,
        version: 1,
      };
    } else {
      customer = {
        ...customer,
        name: cleanName || customer.name,
        address: input.customerAddress?.trim() || customer.address,
        totalPurchased: roundMoney(customer.totalPurchased + totals.grandTotal),
        totalPaid: roundMoney(customer.totalPaid + Math.min(paidAmount, totals.grandTotal)),
        dueAmount: roundMoney(customer.dueAmount + dueAmount),
        updatedAt: nowIso,
        version: (customer.version || 1) + 1,
      };
    }
    customerId = customer.id;
    writes.push({ store: 'customers', record: customer });
    writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('customers', customer.id, customer) });
  }

  const invoiceNumber = await generateNextInvoiceNumber(settings.invoicePrefix || 'INV', fiscalYear);
  const invoice: Invoice = {
    id: generateId('inv'),
    transactionId,
    invoiceNumber,
    fiscalYear,
    invoiceType: 'SALE',
    dateAd: today.ad,
    dateBs: today.bs,
    timeStr: today.timeStr,
    customerId,
    customerName: cleanName,
    customerPhone: cleanPhone,
    doctorName: input.doctorName?.trim() || undefined,
    prescriptionNumber: input.prescriptionNumber?.trim() || undefined,
    items: totals.items,
    subtotal: totals.subtotal,
    billDiscountPercent: input.billDiscountPercent,
    billDiscountAmount: totals.billDiscountAmount,
    totalDiscount: totals.totalDiscount,
    taxableAmount: totals.taxableAmount,
    nonTaxableAmount: totals.nonTaxableAmount,
    vatRate: totals.vatRate,
    vatAmount: totals.vatAmount,
    grandTotal: totals.grandTotal,
    paidAmount,
    changeAmount,
    dueAmount,
    paymentMethod: input.paymentMethod,
    paymentBreakdown: input.paymentBreakdown,
    status: 'completed',
    printCount: 0,
    notes: input.notes?.trim() || undefined,
    createdByUserId: input.user.id,
    createdByName: input.user.fullName,
    deviceId: getOrCreateDeviceId(),
    createdAt: nowIso,
    updatedAt: nowIso,
    version: 1,
  };

  const audit = makeAuditRecord({
    entityType: 'invoice',
    entityId: invoice.id,
    action: 'CREATE_INVOICE',
    summary: `Created invoice ${invoice.invoiceNumber} for ${invoice.customerName} (Rs. ${invoice.grandTotal})`,
    afterData: invoice,
    user: input.user,
  });

  writes.push({ store: 'invoices', record: invoice });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('invoices', invoice.id, invoice) });
  writes.push({ store: 'auditLogs', record: audit });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('auditLogs', audit.id, audit) });

  await db.atomicWrite(writes);
  return invoice;
}

export async function editInvoiceTransaction(params: {
  invoiceId: string;
  newItems: InvoiceItem[];
  billDiscountPercent: number;
  billDiscountAmount: number;
  paidAmount: number;
  paymentMethod: PaymentMethod;
  customerName: string;
  customerPhone: string;
  reason: string;
  user: Pick<User, 'id' | 'fullName' | 'role'>;
}): Promise<Invoice> {
  if (!params.newItems.length) throw new Error('Edited bill must have at least one item');
  const oldInv = await db.get('invoices', params.invoiceId);
  if (!oldInv) throw new Error('Invoice not found');
  if (oldInv.status === 'cancelled') throw new Error('Cannot edit a cancelled invoice');

  const today = getTodayDualDate();
  const settings = (await db.get('shopSettings', 'default')) || createDefaultShopSettings();
  const nowIso = new Date().toISOString();
  const writes: Array<{ store: StoreName; record: unknown }> = [];

  const batchDelta = new Map<string, number>();
  for (const oldItem of oldInv.items) {
    const netOldSold = oldItem.totalPieces - (oldItem.returnedPieces || 0);
    batchDelta.set(oldItem.batchId, (batchDelta.get(oldItem.batchId) || 0) + netOldSold);
  }
  for (const newItem of params.newItems) {
    if (newItem.totalPieces <= 0) throw new Error(`Invalid qty for ${newItem.medicineName}`);
    batchDelta.set(newItem.batchId, (batchDelta.get(newItem.batchId) || 0) - newItem.totalPieces);
  }

  for (const [batchId, delta] of batchDelta.entries()) {
    if (delta === 0) continue;
    const batch = await db.get('batches', batchId);
    if (!batch) throw new Error('Referenced batch not found');
    if (delta < 0 && daysUntilDate(batch.expiryDate, today.ad) <= 0) {
      throw new Error(`EXPIRED_BLOCKED: Batch ${batch.batchNumber} is expired.`);
    }
    const nextPieces = batch.totalPieces + delta;
    if (nextPieces < 0) {
      throw new Error(`INSUFFICIENT_STOCK: Batch ${batch.batchNumber} lacks stock for this edit.`);
    }
    const updatedBatch: MedicineBatch = {
      ...batch,
      totalPieces: nextPieces,
      status: daysUntilDate(batch.expiryDate, today.ad) <= 0 ? 'expired' : nextPieces === 0 ? 'depleted' : 'active',
      updatedAt: nowIso,
      version: (batch.version || 1) + 1,
    };
    writes.push({ store: 'batches', record: updatedBatch });
    writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('batches', updatedBatch.id, updatedBatch) });
  }

  const totals = computeInvoiceTotals(
    params.newItems,
    params.billDiscountPercent,
    params.billDiscountAmount,
    settings.vatRegistered,
    oldInv.vatRate
  );
  const newPaid = roundMoney(Math.max(0, params.paidAmount));
  const newDue = roundMoney(Math.max(0, totals.grandTotal - newPaid));
  const newChange = roundMoney(Math.max(0, newPaid - totals.grandTotal));

  if (oldInv.customerId) {
    const cust = await db.get('customers', oldInv.customerId);
    if (cust) {
      const updatedCust: Customer = {
        ...cust,
        totalPurchased: roundMoney(Math.max(0, cust.totalPurchased - oldInv.grandTotal + totals.grandTotal)),
        totalPaid: roundMoney(
          Math.max(0, cust.totalPaid - Math.min(oldInv.paidAmount, oldInv.grandTotal) + Math.min(newPaid, totals.grandTotal))
        ),
        dueAmount: roundMoney(Math.max(0, cust.dueAmount - oldInv.dueAmount + newDue)),
        updatedAt: nowIso,
        version: (cust.version || 1) + 1,
      };
      writes.push({ store: 'customers', record: updatedCust });
      writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('customers', updatedCust.id, updatedCust) });
    }
  }

  const updatedInv: Invoice = {
    ...oldInv,
    customerName: params.customerName.trim() || oldInv.customerName,
    customerPhone: params.customerPhone.trim(),
    items: totals.items,
    subtotal: totals.subtotal,
    billDiscountPercent: params.billDiscountPercent,
    billDiscountAmount: totals.billDiscountAmount,
    totalDiscount: totals.totalDiscount,
    taxableAmount: totals.taxableAmount,
    nonTaxableAmount: totals.nonTaxableAmount,
    vatAmount: totals.vatAmount,
    grandTotal: totals.grandTotal,
    paidAmount: newPaid,
    changeAmount: newChange,
    dueAmount: newDue,
    paymentMethod: params.paymentMethod,
    status: 'edited',
    notes: [oldInv.notes, `Edited: ${params.reason}`].filter(Boolean).join(' | '),
    updatedAt: nowIso,
    version: (oldInv.version || 1) + 1,
  };

  const audit = makeAuditRecord({
    entityType: 'invoice',
    entityId: updatedInv.id,
    action: 'EDIT_INVOICE',
    summary: `Edited ${updatedInv.invoiceNumber}: Rs.${oldInv.grandTotal} -> Rs.${updatedInv.grandTotal}. Reason: ${params.reason}`,
    beforeData: oldInv,
    afterData: updatedInv,
    user: params.user,
  });

  writes.push({ store: 'invoices', record: updatedInv });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('invoices', updatedInv.id, updatedInv) });
  writes.push({ store: 'auditLogs', record: audit });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('auditLogs', audit.id, audit) });

  await db.atomicWrite(writes);
  return updatedInv;
}

export async function cancelInvoiceTransaction(params: {
  invoiceId: string;
  reason: string;
  user: Pick<User, 'id' | 'fullName' | 'role'>;
}): Promise<Invoice> {
  const oldInv = await db.get('invoices', params.invoiceId);
  if (!oldInv) throw new Error('Invoice not found');
  if (oldInv.status === 'cancelled') throw new Error('Invoice is already cancelled');

  const today = getTodayDualDate();
  const nowIso = new Date().toISOString();
  const writes: Array<{ store: StoreName; record: unknown }> = [];

  for (const item of oldInv.items) {
    const piecesToRestore = Math.max(0, item.totalPieces - (item.returnedPieces || 0));
    if (piecesToRestore <= 0) continue;
    const batch = await db.get('batches', item.batchId);
    if (batch) {
      const updatedBatch: MedicineBatch = {
        ...batch,
        totalPieces: batch.totalPieces + piecesToRestore,
        status: daysUntilDate(batch.expiryDate, today.ad) <= 0 ? 'expired' : 'active',
        updatedAt: nowIso,
        version: (batch.version || 1) + 1,
      };
      writes.push({ store: 'batches', record: updatedBatch });
      writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('batches', updatedBatch.id, updatedBatch) });
    }
  }

  if (oldInv.customerId) {
    const cust = await db.get('customers', oldInv.customerId);
    if (cust) {
      const updatedCust: Customer = {
        ...cust,
        totalPurchased: roundMoney(Math.max(0, cust.totalPurchased - oldInv.grandTotal)),
        totalPaid: roundMoney(Math.max(0, cust.totalPaid - Math.min(oldInv.paidAmount, oldInv.grandTotal))),
        dueAmount: roundMoney(Math.max(0, cust.dueAmount - oldInv.dueAmount)),
        updatedAt: nowIso,
        version: (cust.version || 1) + 1,
      };
      writes.push({ store: 'customers', record: updatedCust });
      writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('customers', updatedCust.id, updatedCust) });
    }
  }

  const cancelledInv: Invoice = {
    ...oldInv,
    status: 'cancelled',
    dueAmount: 0,
    notes: [oldInv.notes, `CANCELLED: ${params.reason}`].filter(Boolean).join(' | '),
    updatedAt: nowIso,
    version: (oldInv.version || 1) + 1,
  };

  const audit = makeAuditRecord({
    entityType: 'invoice',
    entityId: cancelledInv.id,
    action: 'CANCEL_INVOICE',
    summary: `Cancelled invoice ${cancelledInv.invoiceNumber} (Rs.${cancelledInv.grandTotal}). Reason: ${params.reason}`,
    beforeData: oldInv,
    afterData: cancelledInv,
    user: params.user,
  });

  writes.push({ store: 'invoices', record: cancelledInv });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('invoices', cancelledInv.id, cancelledInv) });
  writes.push({ store: 'auditLogs', record: audit });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('auditLogs', audit.id, audit) });

  await db.atomicWrite(writes);
  return cancelledInv;
}

export async function returnInvoiceItemsTransaction(params: {
  invoiceId: string;
  returnQuantities: Record<string, number>;
  reason: string;
  user: Pick<User, 'id' | 'fullName' | 'role'>;
}): Promise<{ updatedInvoice: Invoice; creditNote: Invoice }> {
  const oldInv = await db.get('invoices', params.invoiceId);
  if (!oldInv) throw new Error('Invoice not found');
  if (oldInv.status === 'cancelled') throw new Error('Cannot return items on a cancelled invoice');

  const today = getTodayDualDate();
  const fiscalYear = getNepalFiscalYear(today.ad);
  const settings = (await db.get('shopSettings', 'default')) || createDefaultShopSettings();
  const nowIso = new Date().toISOString();
  const writes: Array<{ store: StoreName; record: unknown }> = [];

  const returnItems: InvoiceItem[] = [];
  let allReturned = true;

  const updatedOriginalItems = oldInv.items.map((item) => {
    const alreadyReturned = item.returnedPieces || 0;
    const maxReturnable = Math.max(0, item.totalPieces - alreadyReturned);
    const reqReturn = Math.min(maxReturnable, Math.max(0, Math.floor(params.returnQuantities[item.lineId] || 0)));
    const nextReturned = alreadyReturned + reqReturn;
    if (nextReturned < item.totalPieces) allReturned = false;

    if (reqReturn > 0) {
      const ratio = item.totalPieces > 0 ? reqReturn / item.totalPieces : 0;
      returnItems.push({
        ...item,
        lineId: generateId('cnl'),
        unitMode: 'piece',
        boxQty: 0,
        stripQty: 0,
        pieceQty: reqReturn,
        totalPieces: reqReturn,
        unitSummary: `${reqReturn} ${item.baseUnitName} (Return)`,
        grossAmount: roundMoney(item.grossAmount * ratio),
        discountAmount: roundMoney(item.discountAmount * ratio),
        taxableAmount: roundMoney(item.taxableAmount * ratio),
        vatAmount: roundMoney(item.vatAmount * ratio),
        lineTotal: roundMoney(item.lineTotal * ratio),
        purchaseCostTotal: roundMoney(item.purchaseCostTotal * ratio),
      });
    }
    return { ...item, returnedPieces: nextReturned };
  });

  if (returnItems.length === 0) throw new Error('Select at least 1 piece to return');

  for (const ret of returnItems) {
    const batch = await db.get('batches', ret.batchId);
    if (batch) {
      const updatedBatch: MedicineBatch = {
        ...batch,
        totalPieces: batch.totalPieces + ret.totalPieces,
        status: daysUntilDate(batch.expiryDate, today.ad) <= 0 ? 'expired' : 'active',
        updatedAt: nowIso,
        version: (batch.version || 1) + 1,
      };
      writes.push({ store: 'batches', record: updatedBatch });
      writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('batches', updatedBatch.id, updatedBatch) });
    }
  }

  const creditSubtotal = roundMoney(returnItems.reduce((s, x) => s + x.grossAmount, 0));
  const creditDiscount = roundMoney(returnItems.reduce((s, x) => s + x.discountAmount, 0));
  const creditTaxable = roundMoney(returnItems.reduce((s, x) => s + x.taxableAmount, 0));
  const creditVat = roundMoney(returnItems.reduce((s, x) => s + x.vatAmount, 0));
  const creditGrandTotal = roundMoney(returnItems.reduce((s, x) => s + x.lineTotal, 0));
  const creditNonTaxable = roundMoney(Math.max(0, creditGrandTotal - creditVat - creditTaxable));

  const cnNumber = await generateNextInvoiceNumber(settings.creditNotePrefix || 'CN', fiscalYear);
  const creditNote: Invoice = {
    id: generateId('cn'),
    transactionId: generateId('tx_cn'),
    invoiceNumber: cnNumber,
    fiscalYear,
    invoiceType: 'CREDIT_NOTE',
    originalInvoiceId: oldInv.id,
    originalInvoiceNumber: oldInv.invoiceNumber,
    dateAd: today.ad,
    dateBs: today.bs,
    timeStr: today.timeStr,
    customerId: oldInv.customerId,
    customerName: oldInv.customerName,
    customerPhone: oldInv.customerPhone,
    items: returnItems,
    subtotal: creditSubtotal,
    billDiscountPercent: 0,
    billDiscountAmount: 0,
    totalDiscount: creditDiscount,
    taxableAmount: creditTaxable,
    nonTaxableAmount: creditNonTaxable,
    vatRate: oldInv.vatRate,
    vatAmount: creditVat,
    grandTotal: creditGrandTotal,
    paidAmount: creditGrandTotal,
    changeAmount: 0,
    dueAmount: 0,
    paymentMethod: 'cash',
    paymentBreakdown: { cash: creditGrandTotal, card: 0, qr: 0 },
    status: 'completed',
    printCount: 0,
    notes: `Credit Note for ${oldInv.invoiceNumber}. Reason: ${params.reason}`,
    createdByUserId: params.user.id,
    createdByName: params.user.fullName,
    deviceId: getOrCreateDeviceId(),
    createdAt: nowIso,
    updatedAt: nowIso,
    version: 1,
  };

  const dueReduction = Math.min(oldInv.dueAmount, creditGrandTotal);
  const updatedInvoice: Invoice = {
    ...oldInv,
    items: updatedOriginalItems,
    dueAmount: roundMoney(Math.max(0, oldInv.dueAmount - dueReduction)),
    status: allReturned ? 'returned' : 'partial_return',
    notes: [oldInv.notes, `Return (${cnNumber}): ${params.reason}`].filter(Boolean).join(' | '),
    updatedAt: nowIso,
    version: (oldInv.version || 1) + 1,
  };

  if (oldInv.customerId && dueReduction > 0) {
    const cust = await db.get('customers', oldInv.customerId);
    if (cust) {
      const updatedCust: Customer = {
        ...cust,
        dueAmount: roundMoney(Math.max(0, cust.dueAmount - dueReduction)),
        updatedAt: nowIso,
        version: (cust.version || 1) + 1,
      };
      writes.push({ store: 'customers', record: updatedCust });
      writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('customers', updatedCust.id, updatedCust) });
    }
  }

  const audit = makeAuditRecord({
    entityType: 'invoice',
    entityId: oldInv.id,
    action: 'RETURN_CREDIT_NOTE',
    summary: `Issued Credit Note ${cnNumber} (Rs.${creditGrandTotal}) against ${oldInv.invoiceNumber}. Reason: ${params.reason}`,
    beforeData: oldInv,
    afterData: { updatedInvoice, creditNote },
    user: params.user,
  });

  writes.push({ store: 'invoices', record: updatedInvoice });
  writes.push({ store: 'invoices', record: creditNote });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('invoices', updatedInvoice.id, updatedInvoice) });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('invoices', creditNote.id, creditNote) });
  writes.push({ store: 'auditLogs', record: audit });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('auditLogs', audit.id, audit) });

  await db.atomicWrite(writes);
  return { updatedInvoice, creditNote };
}

export async function createPurchaseTransaction(params: {
  supplierId: string;
  purchaseInvoiceNumber: string;
  dateAd: string;
  dateBs: string;
  items: PurchaseItem[];
  paidAmount: number;
  notes?: string;
  user: Pick<User, 'id' | 'fullName' | 'role'>;
}): Promise<Purchase> {
  if (!params.items.length) throw new Error('Purchase must contain at least one item');
  const supplier = await db.get('suppliers', params.supplierId);
  if (!supplier) throw new Error('Supplier not found');

  const subtotal = roundMoney(params.items.reduce((s, i) => s + i.totalPieces * i.purchasePricePerPiece, 0));
  const discountAmount = roundMoney(params.items.reduce((s, i) => s + i.discountAmount, 0));
  const taxAmount = roundMoney(params.items.reduce((s, i) => s + i.taxAmount, 0));
  const grandTotal = roundMoney(params.items.reduce((s, i) => s + i.lineTotal, 0));
  const paidAmount = roundMoney(Math.max(0, params.paidAmount));
  const dueAmount = roundMoney(Math.max(0, grandTotal - paidAmount));
  const paymentStatus: Purchase['paymentStatus'] =
    dueAmount <= 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'credit';

  const nowIso = new Date().toISOString();
  const today = getTodayDualDate();
  const allBatches = await db.getAll('batches');
  const writes: Array<{ store: StoreName; record: unknown }> = [];
  const batchByKey = new Map<string, MedicineBatch>();
  for (const b of allBatches) {
    batchByKey.set(`${b.medicineId}::${b.batchNumber.trim().toLowerCase()}`, b);
  }
  const touchedBatchIds = new Map<string, MedicineBatch>();
  const medCache = new Map<string, Medicine>();

  for (const item of params.items) {
    const cleanBno = item.batchNumber.trim();
    const key = `${item.medicineId}::${cleanBno.toLowerCase()}`;
    const match = batchByKey.get(key);
    if (match) {
      const alreadyTouched = touchedBatchIds.has(match.id);
      const updatedBatch: MedicineBatch = {
        ...match,
        mfgDate: item.mfgDate || match.mfgDate,
        expiryDate: item.expiryDate || match.expiryDate,
        purchasePricePiece: item.purchasePricePerPiece,
        sellingPricePiece: item.sellingPricePiece || match.sellingPricePiece,
        mrp: item.mrp || match.mrp,
        totalPieces: match.totalPieces + item.totalPieces,
        initialPieces: match.initialPieces + item.totalPieces,
        rackNumber: item.rackNumber || match.rackNumber,
        supplierId: supplier.id,
        supplierName: supplier.name,
        status: daysUntilDate(item.expiryDate || match.expiryDate, today.ad) <= 0 ? 'expired' : 'active',
        updatedAt: nowIso,
        version: alreadyTouched ? match.version : (match.version || 1) + 1,
      };
      batchByKey.set(key, updatedBatch);
      touchedBatchIds.set(updatedBatch.id, updatedBatch);
    } else {
      const newBatch: MedicineBatch = {
        id: generateId('bat'),
        medicineId: item.medicineId,
        batchNumber: cleanBno,
        mfgDate: item.mfgDate,
        expiryDate: item.expiryDate,
        purchasePricePiece: item.purchasePricePerPiece,
        sellingPricePiece: item.sellingPricePiece,
        mrp: item.mrp,
        totalPieces: item.totalPieces,
        initialPieces: item.totalPieces,
        rackNumber: item.rackNumber,
        supplierId: supplier.id,
        supplierName: supplier.name,
        status: daysUntilDate(item.expiryDate, today.ad) <= 0 ? 'expired' : 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
        version: 1,
      };
      batchByKey.set(key, newBatch);
      touchedBatchIds.set(newBatch.id, newBatch);
    }

    const med = medCache.get(item.medicineId) || (await db.get('medicines', item.medicineId));
    if (med) {
      const nextSellPc = item.sellingPricePiece > 0 ? roundMoney(item.sellingPricePiece) : med.piecePrice;
      const sellChanged = nextSellPc > 0 && (Math.abs(nextSellPc - (med.piecePrice || 0)) > 0.0001 || (med.piecePrice || 0) <= 0);
      const nextStripPrice = sellChanged
        ? med.hasStrip
          ? roundMoney(nextSellPc * Math.max(1, med.piecesPerStrip || 1))
          : 0
        : med.stripPrice;
      const nextBoxPrice = sellChanged
        ? med.hasBox
          ? roundMoney(nextSellPc * Math.max(1, med.piecesPerBox || 1))
          : 0
        : med.boxPrice;
      const nextMrp = sellChanged
        ? med.hasStrip && nextStripPrice > 0
          ? nextStripPrice
          : nextSellPc
        : item.mrp > 0
        ? roundMoney(item.mrp)
        : med.mrp;
      const updatedMed: Medicine = {
        ...med,
        purchasePricePiece: item.purchasePricePerPiece,
        purchasePriceBox: item.purchasePricePerBox || roundMoney(item.purchasePricePerPiece * med.piecesPerBox),
        piecePrice: nextSellPc,
        stripPrice: nextStripPrice,
        boxPrice: nextBoxPrice,
        mrp: nextMrp,
        supplierId: supplier.id,
        supplierName: supplier.name,
        updatedAt: nowIso,
        version: medCache.has(item.medicineId) ? med.version : (med.version || 1) + 1,
      };
      medCache.set(item.medicineId, updatedMed);
    }
  }

  for (const b of touchedBatchIds.values()) {
    writes.push({ store: 'batches', record: b });
    writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('batches', b.id, b) });
  }
  for (const m of medCache.values()) {
    writes.push({ store: 'medicines', record: m });
    writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('medicines', m.id, m) });
  }

  const purchase: Purchase = {
    id: generateId('pur'),
    transactionId: generateId('tx_pur'),
    purchaseInvoiceNumber: params.purchaseInvoiceNumber.trim(),
    supplierId: supplier.id,
    supplierName: supplier.name,
    dateAd: params.dateAd,
    dateBs: params.dateBs,
    items: params.items,
    subtotal,
    discountAmount,
    taxAmount,
    grandTotal,
    paidAmount,
    dueAmount,
    paymentStatus,
    notes: params.notes?.trim() || undefined,
    createdByUserId: params.user.id,
    createdByName: params.user.fullName,
    deviceId: getOrCreateDeviceId(),
    createdAt: nowIso,
    updatedAt: nowIso,
    version: 1,
  };

  const updatedSupplier: Supplier = {
    ...supplier,
    totalPurchased: roundMoney(supplier.totalPurchased + grandTotal),
    totalPaid: roundMoney(supplier.totalPaid + paidAmount),
    dueAmount: roundMoney(supplier.dueAmount + dueAmount),
    updatedAt: nowIso,
    version: (supplier.version || 1) + 1,
  };

  writes.push({ store: 'purchases', record: purchase });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('purchases', purchase.id, purchase) });
  writes.push({ store: 'suppliers', record: updatedSupplier });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('suppliers', updatedSupplier.id, updatedSupplier) });

  if (paidAmount > 0) {
    const sp: SupplierPayment = {
      id: generateId('spay'),
      supplierId: supplier.id,
      supplierName: supplier.name,
      purchaseId: purchase.id,
      amount: paidAmount,
      paymentMethod: 'cash',
      referenceNo: purchase.purchaseInvoiceNumber,
      dateAd: params.dateAd,
      dateBs: params.dateBs,
      notes: `Payment at purchase #${purchase.purchaseInvoiceNumber}`,
      createdByUserId: params.user.id,
      createdByName: params.user.fullName,
      createdAt: nowIso,
    };
    writes.push({ store: 'supplierPayments', record: sp });
    writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('supplierPayments', sp.id, sp) });
  }

  const audit = makeAuditRecord({
    entityType: 'purchase',
    entityId: purchase.id,
    action: 'CREATE_PURCHASE',
    summary: `Recorded purchase #${purchase.purchaseInvoiceNumber} from ${supplier.name} (Rs.${grandTotal})`,
    afterData: purchase,
    user: params.user,
  });
  writes.push({ store: 'auditLogs', record: audit });
  writes.push({ store: 'syncQueue', record: makeSyncQueueRecord('auditLogs', audit.id, audit) });

  await db.atomicWrite(writes);
  return purchase;
}

export async function createStockAdjustmentTransaction(params: {
  batchId: string;
  adjustmentType: StockAdjustment['adjustmentType'];
  quantityPieces: number;
  reason: string;
  user: Pick<User, 'id' | 'fullName' | 'role'>;
}): Promise<StockAdjustment> {
  const qty = Math.floor(params.quantityPieces);
  if (qty <= 0) throw new Error('Quantity must be greater than zero');
  const batch = await db.get('batches', params.batchId);
  if (!batch) throw new Error('Batch not found');
  const med = await db.get('medicines', batch.medicineId);
  if (!med) throw new Error('Medicine not found');

  const isAdd = params.adjustmentType === 'adjustment_add';
  const nextPieces = isAdd ? batch.totalPieces + qty : batch.totalPieces - qty;
  if (nextPieces < 0) throw new Error(`Cannot deduct ${qty} pcs; batch only has ${batch.totalPieces} pcs.`);

  const today = getTodayDualDate();
  const nowIso = new Date().toISOString();
  const nextStatus: MedicineBatch['status'] =
    params.adjustmentType === 'expired_return' && nextPieces === 0
      ? 'returned'
      : daysUntilDate(batch.expiryDate, today.ad) <= 0
      ? 'expired'
      : nextPieces === 0
      ? 'depleted'
      : 'active';

  const updatedBatch: MedicineBatch = {
    ...batch,
    totalPieces: nextPieces,
    status: nextStatus,
    updatedAt: nowIso,
    version: (batch.version || 1) + 1,
  };

  const adj: StockAdjustment = {
    id: generateId('adj'),
    medicineId: med.id,
    medicineName: med.name,
    batchId: batch.id,
    batchNumber: batch.batchNumber,
    adjustmentType: params.adjustmentType,
    quantityPieces: qty,
    costValue: roundMoney(qty * batch.purchasePricePiece),
    supplierId: batch.supplierId,
    supplierName: batch.supplierName,
    reason: params.reason.trim(),
    dateAd: today.ad,
    dateBs: today.bs,
    createdByUserId: params.user.id,
    createdByName: params.user.fullName,
    createdAt: nowIso,
  };

  const audit = makeAuditRecord({
    entityType: 'stock_adjustment',
    entityId: adj.id,
    action: params.adjustmentType.toUpperCase(),
    summary: `${params.adjustmentType}: ${med.name} (Batch ${batch.batchNumber}) ${isAdd ? '+' : '-'}${qty} pcs. Reason: ${params.reason}`,
    beforeData: { totalPieces: batch.totalPieces },
    afterData: { totalPieces: nextPieces, adjustment: adj },
    user: params.user,
  });

  await db.atomicWrite([
    { store: 'batches', record: updatedBatch },
    { store: 'syncQueue', record: makeSyncQueueRecord('batches', updatedBatch.id, updatedBatch) },
    { store: 'stockAdjustments', record: adj },
    { store: 'syncQueue', record: makeSyncQueueRecord('stockAdjustments', adj.id, adj) },
    { store: 'auditLogs', record: audit },
    { store: 'syncQueue', record: makeSyncQueueRecord('auditLogs', audit.id, audit) },
  ]);

  return adj;
}

export async function recordCustomerPaymentTransaction(params: {
  customerId: string;
  amount: number;
  paymentMethod: CustomerPayment['paymentMethod'];
  referenceNo?: string;
  notes?: string;
  user: Pick<User, 'id' | 'fullName' | 'role'>;
}): Promise<CustomerPayment> {
  const amt = roundMoney(params.amount);
  if (amt <= 0) throw new Error('Payment amount must be positive');
  const cust = await db.get('customers', params.customerId);
  if (!cust) throw new Error('Customer not found');

  const today = getTodayDualDate();
  const nowIso = new Date().toISOString();
  const payment: CustomerPayment = {
    id: generateId('cpay'),
    customerId: cust.id,
    customerName: cust.name,
    amount: amt,
    paymentMethod: params.paymentMethod,
    referenceNo: params.referenceNo?.trim() || undefined,
    dateAd: today.ad,
    dateBs: today.bs,
    notes: params.notes?.trim() || undefined,
    createdByUserId: params.user.id,
    createdByName: params.user.fullName,
    createdAt: nowIso,
  };
  const updatedCust: Customer = {
    ...cust,
    totalPaid: roundMoney(cust.totalPaid + amt),
    dueAmount: roundMoney(Math.max(0, cust.dueAmount - amt)),
    updatedAt: nowIso,
    version: (cust.version || 1) + 1,
  };
  const audit = makeAuditRecord({
    entityType: 'customer',
    entityId: cust.id,
    action: 'CUSTOMER_PAYMENT',
    summary: `Received Rs.${amt} from ${cust.name} (Remaining due: Rs.${updatedCust.dueAmount})`,
    afterData: payment,
    user: params.user,
  });

  await db.atomicWrite([
    { store: 'customerPayments', record: payment },
    { store: 'syncQueue', record: makeSyncQueueRecord('customerPayments', payment.id, payment) },
    { store: 'customers', record: updatedCust },
    { store: 'syncQueue', record: makeSyncQueueRecord('customers', updatedCust.id, updatedCust) },
    { store: 'auditLogs', record: audit },
    { store: 'syncQueue', record: makeSyncQueueRecord('auditLogs', audit.id, audit) },
  ]);
  return payment;
}

export async function recordSupplierPaymentTransaction(params: {
  supplierId: string;
  amount: number;
  paymentMethod: SupplierPayment['paymentMethod'];
  referenceNo?: string;
  notes?: string;
  user: Pick<User, 'id' | 'fullName' | 'role'>;
}): Promise<SupplierPayment> {
  const amt = roundMoney(params.amount);
  if (amt <= 0) throw new Error('Payment amount must be positive');
  const sup = await db.get('suppliers', params.supplierId);
  if (!sup) throw new Error('Supplier not found');

  const today = getTodayDualDate();
  const nowIso = new Date().toISOString();
  const payment: SupplierPayment = {
    id: generateId('spay'),
    supplierId: sup.id,
    supplierName: sup.name,
    amount: amt,
    paymentMethod: params.paymentMethod,
    referenceNo: params.referenceNo?.trim() || undefined,
    dateAd: today.ad,
    dateBs: today.bs,
    notes: params.notes?.trim() || undefined,
    createdByUserId: params.user.id,
    createdByName: params.user.fullName,
    createdAt: nowIso,
  };
  const updatedSup: Supplier = {
    ...sup,
    totalPaid: roundMoney(sup.totalPaid + amt),
    dueAmount: roundMoney(Math.max(0, sup.dueAmount - amt)),
    updatedAt: nowIso,
    version: (sup.version || 1) + 1,
  };
  const audit = makeAuditRecord({
    entityType: 'supplier',
    entityId: sup.id,
    action: 'SUPPLIER_PAYMENT',
    summary: `Paid Rs.${amt} to supplier ${sup.name} (Remaining due: Rs.${updatedSup.dueAmount})`,
    afterData: payment,
    user: params.user,
  });

  await db.atomicWrite([
    { store: 'supplierPayments', record: payment },
    { store: 'syncQueue', record: makeSyncQueueRecord('supplierPayments', payment.id, payment) },
    { store: 'suppliers', record: updatedSup },
    { store: 'syncQueue', record: makeSyncQueueRecord('suppliers', updatedSup.id, updatedSup) },
    { store: 'auditLogs', record: audit },
    { store: 'syncQueue', record: makeSyncQueueRecord('auditLogs', audit.id, audit) },
  ]);
  return payment;
}
