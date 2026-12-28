import { escHtml } from '../services/receiptRenderer';
import type { Language, NepalAddress } from '../types';
import {
  adToBs,
  BS_MONTHS_EN,
  BS_MONTHS_NE,
  bsToAd,
  formatAdSlash,
  formatBsDate,
  getDaysInBsMonth,
} from '../utils/bsCalendar';
import {
  formatNepalAddress,
  getDistrictsByProvince,
  getLocalLevelById,
  getLocalLevelsByDistrict,
  getProvinces,
} from '../utils/nepalAddress';
import { attachNepaliInput } from '../utils/nepaliTransliterate';

export function mountNepalAddressPicker(
  container: HTMLElement,
  initial: NepalAddress,
  lang: Language,
  onChange: (next: NepalAddress) => void
): void {
  let state: NepalAddress = { ...initial };
  const provinces = getProvinces();

  const render = () => {
    const districts = getDistrictsByProvince(state.provinceId);
    const localLevels = getLocalLevelsByDistrict(state.districtId);
    const selectedLocal = getLocalLevelById(state.localLevelId);
    const maxWards = selectedLocal?.ward_count || 35;

    container.innerHTML = `
      <div class="card-pink">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px;margin-bottom:10px;">
          <strong style="font-size:12px;color:#831843;">
            ${lang === 'ne' ? 'नेपालको आधिकारिक ठेगाना प्रणाली (अफलाइन)' : 'Official Nepal Address System (100% Offline DB)'}
          </strong>
          <span class="badge badge-pink">7 Provinces • 77 Districts • 753 Local Levels</span>
        </div>
        <div class="grid grid-3">
          <div class="field">
            <label>${lang === 'ne' ? 'प्रदेश (Province)' : 'Province'}</label>
            <select class="select" data-np="province">
              <option value="">-- ${lang === 'ne' ? 'प्रदेश छान्नुहोस्' : 'Select Province'} --</option>
              ${provinces
                .map(
                  (p) =>
                    `<option value="${p.province_id}" ${state.provinceId === p.province_id ? 'selected' : ''}>${escHtml(
                      lang === 'ne' ? `${p.nepali_name} (${p.name})` : `${p.name} (${p.nepali_name})`
                    )}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label>${lang === 'ne' ? 'जिल्ला (District)' : 'District'}</label>
            <select class="select" data-np="district" ${!state.provinceId ? 'disabled' : ''}>
              <option value="">-- ${lang === 'ne' ? 'जिल्ला छान्नुहोस्' : 'Select District'} --</option>
              ${districts
                .map(
                  (d) =>
                    `<option value="${d.district_id}" ${state.districtId === d.district_id ? 'selected' : ''}>${escHtml(
                      lang === 'ne' ? `${d.nepali_name} (${d.name})` : `${d.name} (${d.nepali_name})`
                    )}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label>${lang === 'ne' ? 'स्थानीय तह (Local Level)' : 'Local Level (Metro/Muni/Rural)'}</label>
            <select class="select" data-np="local" ${!state.districtId ? 'disabled' : ''}>
              <option value="">-- ${lang === 'ne' ? 'स्थानीय तह छान्नुहोस्' : 'Select Local Level'} --</option>
              ${localLevels
                .map((l) => {
                  const cleanNe = l.nepali_name.replace(/[।|]+/g, '').trim();
                  return `<option value="${l.municipality_id}" ${state.localLevelId === l.municipality_id ? 'selected' : ''}>${escHtml(
                    lang === 'ne'
                      ? `${cleanNe} ${l.typeNe} (${l.name} ${l.typeEn})`
                      : `${l.name} ${l.typeEn} (${cleanNe} ${l.typeNe})`
                  )}</option>`;
                })
                .join('')}
            </select>
          </div>
          <div class="field">
            <label>${lang === 'ne' ? 'वडा नम्बर (Ward No.)' : 'Ward No.'}</label>
            <select class="select" data-np="ward" ${!state.localLevelId ? 'disabled' : ''}>
              <option value="">-- Ward --</option>
              ${Array.from({ length: maxWards }, (_, i) => String(i + 1))
                .map(
                  (w) =>
                    `<option value="${w}" ${state.wardNo === w ? 'selected' : ''}>${
                      lang === 'ne' ? `वडा नं. ${w}` : `Ward ${w}`
                    }</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label>${lang === 'ne' ? 'टोल (Tole)' : 'Tole'}</label>
            <input type="text" class="input" data-np="tole" value="${escHtml(state.tole)}" placeholder="${
      lang === 'ne' ? 'जस्तै: पुतलीसडक / नयाँ बानेश्वर' : 'e.g. Putalisadak'
    }" />
          </div>
          <div class="field">
            <label>${lang === 'ne' ? 'सडक तथा घर नम्बर' : 'Street & House No.'}</label>
            <input type="text" class="input" data-np="street" value="${escHtml(state.streetHouseNo)}" placeholder="${
      lang === 'ne' ? 'सडक / घर नं.' : 'Street / House No.'
    }" />
          </div>
        </div>
        ${
          state.provinceId
            ? `<div style="margin-top:8px;padding:7px 10px;background:#fff;border:1px solid #fbcfe8;border-radius:10px;font-size:12px;">
                 <strong style="color:#be185d;">${lang === 'ne' ? 'पूरा ठेगाना:' : 'Full Address:'}</strong>
                 ${escHtml(formatNepalAddress(state, lang))}
               </div>`
            : ''
        }
      </div>`;

    container.querySelector('[data-np="province"]')?.addEventListener('change', (e) => {
      const id = Number((e.target as HTMLSelectElement).value) || null;
      const p = provinces.find((x) => x.province_id === id);
      state = {
        ...state,
        provinceId: id,
        provinceNameEn: p?.name || '',
        provinceNameNe: p?.nepali_name || '',
        districtId: null,
        districtNameEn: '',
        districtNameNe: '',
        localLevelId: null,
        localLevelNameEn: '',
        localLevelNameNe: '',
        localLevelTypeEn: '',
        localLevelTypeNe: '',
        wardNo: '',
      };
      onChange(state);
      render();
    });

    container.querySelector('[data-np="district"]')?.addEventListener('change', (e) => {
      const id = Number((e.target as HTMLSelectElement).value) || null;
      const d = districts.find((x) => x.district_id === id);
      state = {
        ...state,
        districtId: id,
        districtNameEn: d?.name || '',
        districtNameNe: d?.nepali_name || '',
        localLevelId: null,
        localLevelNameEn: '',
        localLevelNameNe: '',
        localLevelTypeEn: '',
        localLevelTypeNe: '',
        wardNo: '',
      };
      onChange(state);
      render();
    });

    container.querySelector('[data-np="local"]')?.addEventListener('change', (e) => {
      const id = Number((e.target as HTMLSelectElement).value) || null;
      const l = localLevels.find((x) => x.municipality_id === id);
      state = {
        ...state,
        localLevelId: id,
        localLevelNameEn: l?.name || '',
        localLevelNameNe: l?.nepali_name || '',
        localLevelTypeEn: l?.typeEn || '',
        localLevelTypeNe: l?.typeNe || '',
        wardNo: '',
      };
      onChange(state);
      render();
    });

    container.querySelector('[data-np="ward"]')?.addEventListener('change', (e) => {
      state = { ...state, wardNo: (e.target as HTMLSelectElement).value };
      onChange(state);
      render();
    });

    const toleInput = container.querySelector('[data-np="tole"]') as HTMLInputElement | null;
    toleInput?.addEventListener('input', (e) => {
      state = { ...state, tole: (e.target as HTMLInputElement).value };
      onChange(state);
    });
    attachNepaliInput(toleInput, {
      defaultEnabled: lang === 'ne',
      lang,
      onValueChange: (val) => {
        state = { ...state, tole: val };
        onChange(state);
      },
    });

    container.querySelector('[data-np="street"]')?.addEventListener('input', (e) => {
      state = { ...state, streetHouseNo: (e.target as HTMLInputElement).value };
      onChange(state);
    });
  };

  render();
}

export function mountDualDatePicker(
  container: HTMLElement,
  label: string,
  initialAd: string,
  lang: Language,
  onChange: (adDate: string, bsDate: string) => void
): void {
  let adVal = initialAd;
  const months = lang === 'ne' ? BS_MONTHS_NE : BS_MONTHS_EN;

  const render = () => {
    const bs = adToBs(adVal);
    const maxDay = getDaysInBsMonth(bs.year, bs.month);
    container.innerHTML = `
      <div class="field">
        <label>${escHtml(label)}</label>
        <div class="grid grid-2">
          <div class="card-pink" style="padding:8px 10px;">
            <div style="display:flex;justify-content:space-between;font-size:11px;font-weight:700;color:#be185d;margin-bottom:5px;">
              <span>${lang === 'ne' ? 'वि.सं. (BS)' : 'Bikram Sambat (BS)'}</span>
              <span class="mono tabular-nums">${escHtml(formatBsDate(bs, lang))} BS</span>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1.2fr 0.8fr;gap:5px;">
              <select class="select" data-bs="y" style="padding:5px 6px;">
                ${Array.from({ length: 100 }, (_, i) => 2000 + i)
                  .map((y) => `<option value="${y}" ${bs.year === y ? 'selected' : ''}>${y}</option>`)
                  .join('')}
              </select>
              <select class="select" data-bs="m" style="padding:5px 6px;">
                ${months
                  .map((mn, i) => `<option value="${i + 1}" ${bs.month === i + 1 ? 'selected' : ''}>${i + 1}. ${mn}</option>`)
                  .join('')}
              </select>
              <select class="select" data-bs="d" style="padding:5px 6px;">
                ${Array.from({ length: maxDay }, (_, i) => i + 1)
                  .map((d) => `<option value="${d}" ${bs.day === d ? 'selected' : ''}>${d}</option>`)
                  .join('')}
              </select>
            </div>
          </div>
          <div class="card" style="padding:8px 10px;">
            <div style="display:flex;justify-content:space-between;font-size:11px;font-weight:700;color:#64748b;margin-bottom:5px;">
              <span>${lang === 'ne' ? 'ई.सं. (AD)' : 'Gregorian (AD)'}</span>
              <span class="mono tabular-nums">${escHtml(formatAdSlash(adVal))} AD</span>
            </div>
            <input type="date" class="input" data-ad value="${escHtml(adVal)}" style="padding:5px 8px;" />
          </div>
        </div>
      </div>`;

    const applyBs = () => {
      const y = Number((container.querySelector('[data-bs="y"]') as HTMLSelectElement).value);
      const m = Number((container.querySelector('[data-bs="m"]') as HTMLSelectElement).value);
      const d = Number((container.querySelector('[data-bs="d"]') as HTMLSelectElement).value);
      const safeDay = Math.min(d, getDaysInBsMonth(y, m));
      adVal = bsToAd(y, m, safeDay);
      onChange(adVal, formatBsDate({ year: y, month: m, day: safeDay }, 'en'));
      render();
    };
    container.querySelector('[data-bs="y"]')?.addEventListener('change', applyBs);
    container.querySelector('[data-bs="m"]')?.addEventListener('change', applyBs);
    container.querySelector('[data-bs="d"]')?.addEventListener('change', applyBs);
    container.querySelector('[data-ad]')?.addEventListener('change', (e) => {
      const v = (e.target as HTMLInputElement).value;
      if (!v) return;
      adVal = v;
      onChange(adVal, formatBsDate(adToBs(adVal), 'en'));
      render();
    });
  };

  render();
}
