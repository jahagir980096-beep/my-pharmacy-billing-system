// Amount in words for Nepal NPR (Rupees & Paisa) in BOTH English (Nepali/South Asian lakh-crore system) and Nepali!

const EN_ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
];
const EN_TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function enBelow100(n: number): string {
  if (n < 20) return EN_ONES[n];
  return `${EN_TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + EN_ONES[n % 10] : ''}`.trim();
}

function enBelow1000(n: number): string {
  const h = Math.floor(n / 100);
  const rem = n % 100;
  return [h ? `${EN_ONES[h]} Hundred` : '', rem ? enBelow100(rem) : ''].filter(Boolean).join(' ');
}

export function numberToEnglishWords(amount: number): string {
  const abs = Math.abs(Math.round((amount + Number.EPSILON) * 100) / 100);
  const rupees = Math.floor(abs);
  const paisa = Math.round((abs - rupees) * 100);

  if (rupees === 0 && paisa === 0) return 'Rupees Zero Only';

  const parts: string[] = [];
  let rem = rupees;
  const crore = Math.floor(rem / 10000000);
  rem %= 10000000;
  const lakh = Math.floor(rem / 100000);
  rem %= 100000;
  const thousand = Math.floor(rem / 1000);
  rem %= 1000;

  if (crore) parts.push(`${enBelow100(crore)} Crore`);
  if (lakh) parts.push(`${enBelow100(lakh)} Lakh`);
  if (thousand) parts.push(`${enBelow100(thousand)} Thousand`);
  if (rem) parts.push(enBelow1000(rem));

  const rupeeStr = parts.length ? `Rupees ${parts.join(' ')}` : 'Rupees Zero';
  const paisaStr = paisa > 0 ? ` and ${enBelow100(paisa)} Paisa` : '';
  return `${rupeeStr}${paisaStr} Only`;
}

const NE_NUMS: string[] = [
  'शून्य', 'एक', 'दुई', 'तीन', 'चार', 'पाँच', 'छ', 'सात', 'आठ', 'नौ',
  'दश', 'एघार', 'बाह्र', 'तेह्र', 'चौध', 'पन्ध्र', 'सोह्र', 'सत्र', 'अठार', 'उन्नाइस',
  'बीस', 'एक्काइस', 'बाइस', 'तेइस', 'चौबीस', 'पच्चीस', 'छब्बीस', 'सत्ताइस', 'अठ्ठाइस', 'उनन्तीस',
  'तीस', 'एकतीस', 'बत्तीस', 'तेत्तीस', 'चौंतीस', 'पैंतीस', 'छत्तीस', 'सैंतीस', 'अठतीस', 'उनन्चालीस',
  'चालीस', 'एकचालीस', 'बयालीस', 'त्रियालीस', 'चवालीस', 'पैंतालीस', 'छयालीस', 'सर्चालीस', 'अठचालीस', 'उनन्चास',
  'पचास', 'एकाउन्न', 'बाउन्न', 'त्रिपन्न', 'चौवन्न', 'पचपन्न', 'छपन्न', 'सन्ताउन्न', 'अन्ठाउन्न', 'उनन्साठी',
  'साठी', 'एकसट्ठी', 'बयसट्ठी', 'त्रिसट्ठी', 'चौंसट्ठी', 'पैंसट्ठी', 'छयसट्ठी', 'सतसट्ठी', 'अठसट्ठी', 'उनन्सत्तरी',
  'सत्तरी', 'एकहत्तर', 'बहत्तर', 'त्रिहत्तर', 'चौहत्तर', 'पचहत्तर', 'छयहत्तर', 'सतहत्तर', 'अठहत्तर', 'उनासी',
  'असी', 'एकासी', 'बयासी', 'त्रियासी', 'चौरासी', 'पचासी', 'छयासी', 'सतासी', 'अठासी', 'उनान्नब्बे',
  'नब्बे', 'एकानब्बे', 'बयानब्बे', 'त्रियानब्बे', 'चौरानब्बे', 'पन्चानब्बे', 'छयानब्बे', 'सन्तानब्बे', 'अन्ठानब्बे', 'उनान्सय',
];

function neBelow1000(n: number): string {
  const h = Math.floor(n / 100);
  const rem = n % 100;
  return [h ? `${NE_NUMS[h]} सय` : '', rem ? NE_NUMS[rem] : ''].filter(Boolean).join(' ');
}

export function numberToNepaliWords(amount: number): string {
  const abs = Math.abs(Math.round((amount + Number.EPSILON) * 100) / 100);
  const rupees = Math.floor(abs);
  const paisa = Math.round((abs - rupees) * 100);

  if (rupees === 0 && paisa === 0) return 'रु. शून्य मात्र';

  const parts: string[] = [];
  let rem = rupees;
  const crore = Math.floor(rem / 10000000);
  rem %= 10000000;
  const lakh = Math.floor(rem / 100000);
  rem %= 100000;
  const thousand = Math.floor(rem / 1000);
  rem %= 1000;

  if (crore) parts.push(`${NE_NUMS[crore] || crore} करोड`);
  if (lakh) parts.push(`${NE_NUMS[lakh] || lakh} लाख`);
  if (thousand) parts.push(`${NE_NUMS[thousand] || thousand} हजार`);
  if (rem) parts.push(neBelow1000(rem));

  const rupeeStr = parts.length ? `रु. ${parts.join(' ')}` : 'रु. शून्य';
  const paisaStr = paisa > 0 ? ` र ${NE_NUMS[paisa] || paisa} पैसा` : '';
  return `${rupeeStr}${paisaStr} मात्र`;
}
