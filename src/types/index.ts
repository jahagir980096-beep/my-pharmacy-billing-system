export type Language = 'ne' | 'en';

export type UserRole = 'owner' | 'admin' | 'cashier' | 'staff';

export interface UserPermissions {
  posBilling: boolean;
  manageMedicines: boolean;
  deleteMedicines: boolean;
  managePurchases: boolean;
  manageSuppliers: boolean;
  editBills: boolean;
  cancelOrReturnBills: boolean;
  viewReports: boolean;
  stockAdjustments: boolean;
  manageSettings: boolean;
  manageUsers: boolean;
  backupRestore: boolean;
  syncDevices: boolean;
}

export interface User {
  id: string;
  username: string;
  fullName: string;
  phone?: string;
  role: UserRole;
  passwordHash: string;
  passwordSalt: string;
  pinHash?: string;
  pinSalt?: string;
  active: boolean;
  permissions: UserPermissions;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface LoginHistory {
  id: string;
  userId: string;
  username: string;
  fullName: string;
  role: UserRole;
  method: 'password' | 'pin';
  status: 'success' | 'failed';
  deviceName: string;
  timestamp: string;
  dateBs: string;
}

export interface NepalAddress {
  provinceId: number | null;
  provinceNameEn: string;
  provinceNameNe: string;
  districtId: number | null;
  districtNameEn: string;
  districtNameNe: string;
  localLevelId: number | null;
  localLevelNameEn: string;
  localLevelNameNe: string;
  localLevelTypeEn: string;
  localLevelTypeNe: string;
  wardNo: string;
  tole: string;
  streetHouseNo: string;
}

export type BillPrintLanguage = 'both' | 'ne' | 'en';

export interface PrinterSettings {
  receiptFormat: 'billpad' | 'thermal';
  paperWidth: '58mm' | '80mm';
  fontSize: 'small' | 'normal' | 'large';
  marginMm: number;
  autoPrint: boolean;
  connectionType: 'browser' | 'bluetooth' | 'usb' | 'lan';
  lanIp: string;
  lanPort: number;
  bluetoothDeviceName: string;
  printLanguage: BillPrintLanguage;
  showLogo: boolean;
  showBatchExpiry: boolean;
}

export interface ShopSettings {
  id: string; // 'default'
  pharmacyName: string;
  pharmacyNameNe: string;
  ownerName: string;
  logoDataUrl: string;
  panNumber: string;
  vatRegistered: boolean;
  vatNumber: string;
  defaultVatRate: number; // configurable (e.g., 13 for VAT-registered Nepal businesses, 0 if PAN-only)
  registrationNumber: string;
  licenseNumber: string;
  phone: string;
  email: string;
  address: NepalAddress;
  openingDateAd: string;
  openingDateBs: string;
  currency: 'NPR';
  currencySymbol: 'रु.' | 'Rs.';
  receiptHeaderEn: string;
  receiptHeaderNe: string;
  receiptFooterEn: string;
  receiptFooterNe: string;
  invoicePrefix: string;
  creditNotePrefix: string;
  nearExpiryAlertDays: number;
  language: Language;
  printer: PrinterSettings;
  setupCompleted: boolean;
  licensePlan?: 'free_trial' | '1_month' | '1_year' | 'unlimited';
  licenseActivatedAt?: string;
  licenseExpiresAt?: string | null;
  licenseDeviceCode?: string;
  licenseKey?: string;
  priceCodeCipher?: string; // 10 unique letters mapping digits 1234567890 (default: ABCDEFGHIJ)
  showPriceCodeOnLabel?: boolean;
  updatedAt: string;
  version: number;
}

export interface Medicine {
  id: string;
  name: string;
  nameNe?: string;
  genericName: string;
  brandName: string;
  companyName: string;
  category: string;
  medicineType: string;
  strength: string;
  barcode: string;
  boxBarcode?: string;
  stripBarcode?: string;
  minStockPieces: number;
  rackNumber: string;
  supplierId: string;
  supplierName: string;
  prescriptionRequired: boolean;
  vatApplicable: boolean;
  // Unit conversion config (per medicine)
  hasBox: boolean;
  hasStrip: boolean;
  baseUnitName: string; // e.g., Tablet, Capsule, Piece, Bottle, Vial, Tube
  stripsPerBox: number; // used when hasBox && hasStrip
  piecesPerStrip: number; // used when hasStrip
  piecesPerBox: number; // auto = stripsPerBox * piecesPerStrip when hasStrip, else manual
  // Separate selling prices per unit
  boxPrice: number;
  stripPrice: number;
  piecePrice: number;
  mrp: number;
  purchasePriceBox: number;
  purchasePricePiece: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface MedicineBatch {
  id: string;
  medicineId: string;
  batchNumber: string;
  mfgDate: string; // YYYY-MM-DD (AD)
  expiryDate: string; // YYYY-MM-DD (AD)
  purchasePricePiece: number;
  sellingPricePiece: number;
  mrp: number;
  totalPieces: number;
  initialPieces: number;
  rackNumber: string;
  supplierId: string;
  supplierName: string;
  status: 'active' | 'expired' | 'returned' | 'depleted';
  createdAt: string;
  updatedAt: string;
  version: number;
}

export type SaleUnitMode = 'box' | 'strip' | 'piece' | 'mixed';

export interface InvoiceItem {
  lineId: string;
  medicineId: string;
  batchId: string;
  medicineName: string;
  medicineNameNe?: string;
  genericName: string;
  batchNumber: string;
  expiryDate: string;
  baseUnitName: string;
  hasBox: boolean;
  hasStrip: boolean;
  stripsPerBox: number;
  piecesPerStrip: number;
  piecesPerBox: number;
  unitMode: SaleUnitMode;
  boxQty: number;
  stripQty: number;
  pieceQty: number;
  totalPieces: number;
  unitSummary: string;
  boxPrice: number;
  stripPrice: number;
  piecePrice: number;
  displayRate: number;
  grossAmount: number;
  discountPercent: number;
  discountAmount: number;
  vatApplicable: boolean;
  taxableAmount: number;
  vatAmount: number;
  lineTotal: number;
  purchaseCostPiece: number;
  purchaseCostTotal: number;
  returnedPieces?: number;
}

export type PaymentMethod = 'cash' | 'card' | 'qr' | 'credit' | 'partial';

export interface PaymentBreakdown {
  cash: number;
  card: number;
  qr: number;
}

export interface Invoice {
  id: string;
  transactionId: string; // UUID v4 - prevents duplicate sync/save
  invoiceNumber: string; // Unique sequential
  fiscalYear: string; // e.g., 2083/84
  invoiceType: 'SALE' | 'CREDIT_NOTE' | 'CORRECTED';
  originalInvoiceId?: string;
  originalInvoiceNumber?: string;
  dateAd: string; // YYYY-MM-DD
  dateBs: string; // YYYY/MM/DD
  timeStr: string;
  customerId?: string;
  customerName: string;
  customerPhone: string;
  doctorName?: string;
  prescriptionNumber?: string;
  items: InvoiceItem[];
  subtotal: number;
  billDiscountPercent: number;
  billDiscountAmount: number;
  totalDiscount: number;
  taxableAmount: number;
  nonTaxableAmount: number;
  vatRate: number;
  vatAmount: number;
  grandTotal: number;
  paidAmount: number;
  changeAmount: number;
  dueAmount: number;
  paymentMethod: PaymentMethod;
  paymentBreakdown: PaymentBreakdown;
  status: 'completed' | 'cancelled' | 'returned' | 'partial_return' | 'edited';
  printCount: number;
  notes?: string;
  createdByUserId: string;
  createdByName: string;
  deviceId: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  address?: string;
  panNumber?: string;
  totalPurchased: number;
  totalPaid: number;
  dueAmount: number;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface CustomerPayment {
  id: string;
  customerId: string;
  customerName: string;
  invoiceId?: string;
  invoiceNumber?: string;
  amount: number;
  paymentMethod: 'cash' | 'card' | 'qr';
  referenceNo?: string;
  dateAd: string;
  dateBs: string;
  notes?: string;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface Supplier {
  id: string;
  name: string;
  contactPerson: string;
  phone: string;
  email?: string;
  panVatNumber?: string;
  address?: string;
  openingBalance: number;
  totalPurchased: number;
  totalPaid: number;
  dueAmount: number;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface SupplierPayment {
  id: string;
  supplierId: string;
  supplierName: string;
  purchaseId?: string;
  amount: number;
  paymentMethod: 'cash' | 'bank' | 'cheque' | 'qr';
  referenceNo?: string;
  dateAd: string;
  dateBs: string;
  notes?: string;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface PurchaseItem {
  lineId: string;
  medicineId: string;
  medicineName: string;
  medicineNameNe?: string;
  batchNumber: string;
  mfgDate: string;
  expiryDate: string;
  boxQty: number;
  stripQty: number;
  pieceQty: number;
  totalPieces: number;
  purchasePricePerPiece: number;
  purchasePricePerBox: number;
  sellingPricePiece: number;
  mrp: number;
  discountAmount: number;
  taxAmount: number;
  lineTotal: number;
  rackNumber: string;
}

export interface Purchase {
  id: string;
  transactionId: string;
  purchaseInvoiceNumber: string;
  supplierId: string;
  supplierName: string;
  dateAd: string;
  dateBs: string;
  items: PurchaseItem[];
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  grandTotal: number;
  paidAmount: number;
  dueAmount: number;
  paymentStatus: 'paid' | 'partial' | 'credit';
  notes?: string;
  createdByUserId: string;
  createdByName: string;
  deviceId: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface StockAdjustment {
  id: string;
  medicineId: string;
  medicineName: string;
  batchId: string;
  batchNumber: string;
  adjustmentType: 'adjustment_add' | 'adjustment_sub' | 'damaged' | 'expired_return';
  quantityPieces: number;
  costValue: number;
  supplierId?: string;
  supplierName?: string;
  reason: string;
  dateAd: string;
  dateBs: string;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  entityType:
    | 'invoice'
    | 'medicine'
    | 'batch'
    | 'purchase'
    | 'supplier'
    | 'customer'
    | 'stock_adjustment'
    | 'settings'
    | 'user'
    | 'backup'
    | 'sync';
  entityId: string;
  action: string;
  summary: string;
  beforeData?: string;
  afterData?: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  deviceId: string;
  dateAd: string;
  dateBs: string;
  createdAt: string;
}

export interface CalculatorHistoryItem {
  id: string;
  expression: string;
  result: string;
  mode: 'standard' | 'discount' | 'vat';
  note?: string;
  createdAt: string;
}

export interface SyncDevice {
  id: string;
  deviceId: string;
  deviceName: string;
  role: 'server' | 'client';
  ipAddress: string;
  serverUrl: string;
  pairingCode?: string;
  lastSyncAt?: string;
  status: 'connected' | 'offline' | 'paired';
  pairedAt: string;
}

export interface SyncHistoryItem {
  id: string;
  direction: 'push' | 'pull' | 'bidirectional';
  deviceId: string;
  serverUrl: string;
  pushedCount: number;
  pulledCount: number;
  conflictCount: number;
  duplicateSkipped: number;
  status: 'success' | 'error' | 'partial';
  message: string;
  timestamp: string;
}

export interface SyncConflict {
  id: string;
  entityType: string;
  entityId: string;
  localData: string;
  remoteData: string;
  detectedAt: string;
  resolved: boolean;
  resolution?: 'keep_local' | 'keep_remote';
}

export interface SyncQueueItem {
  id: string;
  entityType: string;
  entityId: string;
  operation: 'upsert';
  payload: string;
  createdAt: string;
  synced: number; // 0 = pending, 1 = synced
}

export interface BackupSnapshot {
  id: string;
  label: string;
  reason: 'manual' | 'pre_restore';
  createdAt: string;
  dateBs: string;
  sizeBytes: number;
  dataJson: string;
}

export interface DeviceLicenseRecord {
  id: string; // 'default'
  deviceCode: string; // e.g. MP-8A4F-29C1
  trialStartedAt: string; // ISO
  trialExpiresAt: string; // ISO (+30 days)
  maxSeenTimestamp: number; // ms epoch for anti-clock tamper check
  activeLicenseKey?: string;
  activePlan?: 'free_trial' | '1_month' | '1_year' | 'unlimited';
  activeExpiresAt?: string | null; // ISO or null for unlimited
  activatedAt?: string;
  licensedTo?: string;
}

