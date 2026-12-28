import provincesRaw from '../data/nepal/provinces.json';
import districtsRaw from '../data/nepal/districts.json';
import localLevelTypesRaw from '../data/nepal/local_level_type.json';
import localLevelsRaw from '../data/nepal/local_levels.json';
import type { Language, NepalAddress } from '../types';

export interface NepalProvince {
  province_id: number;
  name: string;
  nepali_name: string;
}

export interface NepalDistrict {
  district_id: number;
  name: string;
  nepali_name: string;
  province_id: number;
}

export interface NepalLocalLevelType {
  local_level_type_id: number;
  name: string;
  nepali_name: string;
}

export interface NepalLocalLevel {
  municipality_id: number;
  name: string;
  nepali_name: string;
  district_id: number;
  local_level_type_id: number;
  ward_count: number;
}

export const NEPAL_PROVINCES: NepalProvince[] = provincesRaw as NepalProvince[];
export const NEPAL_DISTRICTS: NepalDistrict[] = districtsRaw as NepalDistrict[];
export const NEPAL_LOCAL_LEVEL_TYPES: NepalLocalLevelType[] = localLevelTypesRaw as NepalLocalLevelType[];
export const NEPAL_LOCAL_LEVELS: NepalLocalLevel[] = localLevelsRaw as NepalLocalLevel[];

const typeMap = new Map<number, NepalLocalLevelType>(
  NEPAL_LOCAL_LEVEL_TYPES.map((t) => [t.local_level_type_id, t])
);

export function getProvinces(): NepalProvince[] {
  return NEPAL_PROVINCES;
}

export function getDistrictsByProvince(provinceId: number | null): NepalDistrict[] {
  if (!provinceId) return [];
  return NEPAL_DISTRICTS.filter((d) => d.province_id === provinceId).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
}

export function getLocalLevelsByDistrict(districtId: number | null): (NepalLocalLevel & {
  typeEn: string;
  typeNe: string;
})[] {
  if (!districtId) return [];
  return NEPAL_LOCAL_LEVELS.filter((l) => l.district_id === districtId)
    .map((l) => {
      const t = typeMap.get(l.local_level_type_id);
      return {
        ...l,
        typeEn: t?.name ?? '',
        typeNe: t?.nepali_name ?? '',
      };
    })
    .sort((a, b) => a.local_level_type_id - b.local_level_type_id || a.name.localeCompare(b.name));
}

export function getLocalLevelById(id: number | null): (NepalLocalLevel & {
  typeEn: string;
  typeNe: string;
}) | null {
  if (!id) return null;
  const l = NEPAL_LOCAL_LEVELS.find((x) => x.municipality_id === id);
  if (!l) return null;
  const t = typeMap.get(l.local_level_type_id);
  return {
    ...l,
    typeEn: t?.name ?? '',
    typeNe: t?.nepali_name ?? '',
  };
}

export function createEmptyNepalAddress(): NepalAddress {
  return {
    provinceId: null,
    provinceNameEn: '',
    provinceNameNe: '',
    districtId: null,
    districtNameEn: '',
    districtNameNe: '',
    localLevelId: null,
    localLevelNameEn: '',
    localLevelNameNe: '',
    localLevelTypeEn: '',
    localLevelTypeNe: '',
    wardNo: '',
    tole: '',
    streetHouseNo: '',
  };
}

export function formatNepalAddress(addr: NepalAddress | undefined, lang: Language = 'en'): string {
  if (!addr) return '';
  const parts: string[] = [];
  if (addr.streetHouseNo?.trim()) parts.push(addr.streetHouseNo.trim());
  if (addr.tole?.trim()) parts.push(addr.tole.trim());

  const rawLocalName = lang === 'ne' ? addr.localLevelNameNe || addr.localLevelNameEn : addr.localLevelNameEn;
  const localName = rawLocalName.replace(/[।|]+/g, '').trim();
  const localType = lang === 'ne' ? addr.localLevelTypeNe || addr.localLevelTypeEn : addr.localLevelTypeEn;
  if (localName) {
    const wardSuffix = addr.wardNo ? `-${addr.wardNo}` : '';
    parts.push(`${localName} ${localType}${wardSuffix}`.trim());
  }

  const distName = lang === 'ne' ? addr.districtNameNe || addr.districtNameEn : addr.districtNameEn;
  if (distName) parts.push(distName);

  const provName = lang === 'ne' ? addr.provinceNameNe || addr.provinceNameEn : addr.provinceNameEn;
  if (provName) parts.push(provName);

  return parts.join(', ');
}
