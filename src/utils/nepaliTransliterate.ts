// 100% Offline Romanized English -> Nepali (Devanagari Unicode) Transliteration Engine
// Designed for Nepal Pharmacy names, addresses, customer/doctor names, and receipt headers/footers.

const COMMON_NEPALI_WORDS: Record<string, string> = {
  // Pharmacy, Medical & Business terms
  pharmacy: 'फार्मेसी',
  pharmacies: 'फार्मेसी',
  pharma: 'फार्मा',
  pharmaceutical: 'फार्मास्युटिकल',
  pharmaceuticals: 'फार्मास्युटिकल्स',
  medical: 'मेडिकल',
  medico: 'मेडिको',
  medicos: 'मेडिकोज',
  medicine: 'मेडिसिन',
  medicines: 'मेडिसिन्स',
  hall: 'हल',
  store: 'स्टोर',
  stores: 'स्टोर्स',
  shop: 'सप',
  clinic: 'क्लिनिक',
  polyclinic: 'पोलिक्लिनिक',
  hospital: 'हस्पिटल',
  care: 'केयर',
  health: 'हेल्थ',
  healthcare: 'हेल्थकेयर',
  life: 'लाइफ',
  lifeline: 'लाइफलाइन',
  line: 'लाइन',
  plus: 'प्लस',
  point: 'पोइन्ट',
  center: 'सेन्टर',
  centre: 'सेन्टर',
  house: 'हाउस',
  home: 'होम',
  drug: 'ड्रग',
  drugs: 'ड्रग्स',
  dental: 'डेन्टल',
  eye: 'आँखा',
  lab: 'ल्याब',
  diagnostic: 'डायग्नोस्टिक',
  diagnostics: 'डायग्नोस्टिक्स',
  pathology: 'प्याथोलोजी',
  surgical: 'सर्जिकल',
  ayurvedic: 'आयुर्वेदिक',
  ayurveda: 'आयुर्वेद',
  ayurved: 'आयुर्वेद',
  dispensary: 'डिस्पेन्सरी',
  distributors: 'डिस्ट्रिब्युटर्स',
  distributor: 'डिस्ट्रिब्युटर',
  traders: 'ट्रेडर्स',
  suppliers: 'सप्लायर्स',
  supplier: 'सप्लायर',
  enterprises: 'इन्टरप्राइजेज',
  enterprise: 'इन्टरप्राइज',
  pvt: 'प्रा.',
  private: 'प्रा.',
  ltd: 'लि.',
  limited: 'लि.',
  dr: 'डा.',
  doctor: 'डाक्टर',
  new: 'न्यु',
  city: 'सिटी',
  modern: 'मोडर्न',
  national: 'नेसनल',
  international: 'इन्टरनेसनल',
  universal: 'युनिभर्सल',
  united: 'युनाइटेड',
  super: 'सुपर',
  smart: 'स्मार्ट',
  family: 'फ्यामिली',
  peoples: 'पिपुल्स',
  public: 'पब्लिक',
  community: 'कम्युनिटी',
  global: 'ग्लोबल',
  alpine: 'अल्पाइन',
  everest: 'एभरेस्ट',
  star: 'स्टार',
  sun: 'सन',
  sunrise: 'सनराइज',
  golden: 'गोल्डेन',
  green: 'ग्रिन',
  royal: 'रोयल',
  valley: 'भ्याली',
  metro: 'मेट्रो',
  prime: 'प्राइम',
  well: 'वेल',
  wellness: 'वेलनेस',
  trust: 'ट्रस्ट',
  service: 'सर्भिस',
  services: 'सर्भिसेज',
  and: 'एण्ड',
  the: 'द',
  for: 'फर',
  bill: 'बिल',
  thank: 'धन्यवाद',
  thanks: 'धन्यवाद',

  // Common Nepal Medicines & Dosage Units
  paracetamol: 'पारासिटामोल',
  acetaminophen: 'एसिटामिनोफेन',
  cetamol: 'सिटामोल',
  niko: 'निको',
  flexon: 'फ्लेक्सन',
  sinex: 'साइनेक्स',
  decolgen: 'डिकोल्जेन',
  amoxicillin: 'एमोक्सिसिलिन',
  amox: 'एमोक्स',
  azithromycin: 'एजिथ्रोमाइसिन',
  cefixime: 'सेफिक्जाइम',
  ceftriaxone: 'सेफ्ट्रियाक्सोन',
  ciprofloxacin: 'सिप्रोफ्लोक्सासिन',
  metronidazole: 'मेट्रोनिडाजोल',
  albendazole: 'अल्बेन्डाजोल',
  pantoprazole: 'प्यान्टोप्राजोल',
  pantop: 'प्यान्टोप',
  omeprazole: 'ओमेप्राजोल',
  esomeprazole: 'इसोमेप्राजोल',
  rabeprazole: 'राबेप्राजोल',
  ranitidine: 'रेनिटिडिन',
  domperidone: 'डोम्पेरिडोन',
  ondansetron: 'ओन्डान्सेट्रोन',
  antacid: 'एन्टासिड',
  digene: 'डाइजिन',
  metformin: 'मेटफर्मिन',
  glimepiride: 'ग्लिमेपिराइड',
  amlodipine: 'एम्लोडिपिन',
  losartan: 'लोसार्टान',
  telmisartan: 'टेल्मिसार्टान',
  atenolol: 'एटेनोलोल',
  atorvastatin: 'एटोर्भास्टाटिन',
  rosuvastatin: 'रोसुभास्टाटिन',
  aspirin: 'एस्पिरिन',
  ibuprofen: 'आइबुप्रोफेन',
  diclofenac: 'डाइक्लोफेनाक',
  nimesulide: 'निमेसुलाइड',
  aceclofenac: 'एसिक्लोफेनाक',
  mefenamic: 'मेफेनामिक',
  tramadol: 'ट्रामाडोल',
  cetirizine: 'सेटिरिजिन',
  levocetirizine: 'लिभोसेटिरिजिन',
  chlorpheniramine: 'क्लोरफेनिरामाइन',
  montelukast: 'मोन्टेलुकास्ट',
  salbutamol: 'साल्बुटामोल',
  levosalbutamol: 'लिभोसाल्बुटामोल',
  ambroxol: 'एम्ब्रोक्सोल',
  dextromethorphan: 'डेक्स्ट्रोमेथोर्फान',
  prednisolone: 'प्रेडनिसोलोन',
  dexamethasone: 'डेक्सामेथासोन',
  ors: 'ओआरएस',
  jeevanjal: 'जीवनजल',
  jivanjal: 'जीवनजल',
  saline: 'सलाइन',
  dextrose: 'डेक्सट्रोज',
  vitamin: 'भिटामिन',
  multivitamin: 'मल्टिभिटामिन',
  calcium: 'क्याल्सियम',
  zinc: 'जिङ्क',
  iron: 'आइरन',
  folic: 'फोलिक',
  acid: 'एसिड',
  bcomplex: 'बिकम्प्लेक्स',
  complex: 'कम्प्लेक्स',
  omega: 'ओमेगा',
  protein: 'प्रोटिन',
  betadine: 'बिटाडिन',
  povidone: 'पोभिडोन',
  iodine: 'आयोडिन',
  cotton: 'कपास',
  bandage: 'ब्यान्डेज',
  syringe: 'सिरिन्ज',
  mask: 'मास्क',
  glove: 'ग्लोभ',
  gloves: 'ग्लोभ्स',
  sanitizer: 'स्यानिटाइजर',
  thermometer: 'थर्मोमिटर',
  tablet: 'ट्याब्लेट',
  tablets: 'ट्याब्लेट',
  tab: 'ट्याब',
  tabs: 'ट्याब',
  capsule: 'क्याप्सुल',
  capsules: 'क्याप्सुल',
  cap: 'क्याप',
  caps: 'क्याप',
  syrup: 'सिरप',
  syp: 'सिरप',
  suspension: 'सस्पेन्सन',
  susp: 'सस्पेन्सन',
  solution: 'सोलुसन',
  injection: 'इन्जेक्सन',
  inj: 'इन्जेक्सन',
  drop: 'ड्रप',
  drops: 'ड्रप्स',
  cream: 'क्रिम',
  ointment: 'ओइन्टमेन्ट',
  oint: 'ओइन्टमेन्ट',
  gel: 'जेल',
  lotion: 'लोसन',
  inhaler: 'इनहेलर',
  spray: 'स्प्रे',
  powder: 'पाउडर',
  sachet: 'स्यासेट',
  soap: 'साबुन',
  oil: 'तेल',
  balm: 'बाम',
  bottle: 'बोतल',
  strip: 'पत्ता',
  box: 'बक्स',
  piece: 'पिस',
  forte: 'फोर्ट',
  kid: 'किड',
  kids: 'किड्स',
  junior: 'जुनियर',
  baby: 'बेबी',
  extra: 'एक्स्ट्रा',
  rapid: 'र्‍यापिड',
  cold: 'कोल्ड',
  cough: 'कफ',
  flu: 'फ्लु',
  pain: 'पेन',
  relief: 'रिलिफ',
  mg: 'एमजी',
  ml: 'एमएल',
  mcg: 'एमसीजी',
  gm: 'ग्राम',
  g: 'ग्राम',
  kg: 'केजी',
  iu: 'आइयु',
  ds: 'डीएस',
  sr: 'एसआर',
  xr: 'एक्सआर',
  er: 'ईआर',
  cr: 'सीआर',
  dt: 'डीटी',
  iv: 'आइभी',
  im: 'आइएम',
  od: 'ओडी',
  bd: 'बीडी',
  tds: 'टीडीएस',

  // Nepali Pharmacy & Greeting words
  aushadhi: 'औषधि',
  ausadhi: 'औषधि',
  aushadhalaya: 'औषधालय',
  ausadhalaya: 'औषधालय',
  pasal: 'पसल',
  sewa: 'सेवा',
  seva: 'सेवा',
  kendra: 'केन्द्र',
  swasthya: 'स्वास्थ्य',
  swastha: 'स्वस्थ',
  upachar: 'उपचार',
  chikitsa: 'चिकित्सा',
  chikitsalaya: 'चिकित्सालय',
  sanjivani: 'सञ्जीवनी',
  sanjeevani: 'सञ्जीवनी',
  jivan: 'जीवन',
  jeevan: 'जीवन',
  jiwan: 'जीवन',
  arogya: 'आरोग्य',
  niramaya: 'निरामय',
  swagat: 'स्वागत',
  dhanyabad: 'धन्यवाद',
  dhanyawad: 'धन्यवाद',
  namaste: 'नमस्ते',
  namaskar: 'नमस्कार',
  kripaya: 'कृपया',
  kripya: 'कृपया',
  punah: 'पुनः',
  puna: 'पुनः',
  bhet: 'भेट',
  mero: 'मेरो',
  hamro: 'हाम्रो',
  tapai: 'तपाईँ',
  tapaiko: 'तपाईँको',
  subha: 'शुभ',
  shubha: 'शुभ',
  kamana: 'कामना',
  labh: 'लाभ',
  yaha: 'यहाँ',
  yahan: 'यहाँ',
  sabai: 'सबै',
  prakar: 'प्रकार',
  prakarka: 'प्रकारका',
  gunastariya: 'गुणस्तरीय',
  painchha: 'पाइन्छ',
  paucha: 'पाइन्छ',
  sasto: 'सस्तो',
  ramro: 'राम्रो',
  bharosa: 'भरोसा',
  biswas: 'विश्वास',
  bishwas: 'विश्वास',

  // Nepal Geography & Cities
  nepal: 'नेपाल',
  nepali: 'नेपाली',
  himal: 'हिमाल',
  himalayan: 'हिमालयन',
  sagarmatha: 'सगरमाथा',
  annapurna: 'अन्नपूर्ण',
  machhapuchhre: 'माछापुच्छ्रे',
  dhaulagiri: 'धौलागिरि',
  kanchanjunga: 'कञ्चनजङ्घा',
  lumbini: 'लुम्बिनी',
  bagmati: 'बागमती',
  gandaki: 'गण्डकी',
  koshi: 'कोशी',
  madhesh: 'मधेश',
  madesh: 'मधेश',
  karnali: 'कर्णाली',
  sudurpashchim: 'सुदूरपश्चिम',
  pradesh: 'प्रदेश',
  kathmandu: 'काठमाडौँ',
  lalitpur: 'ललितपुर',
  bhaktapur: 'भक्तपुर',
  pokhara: 'पोखरा',
  biratnagar: 'विराटनगर',
  birgunj: 'वीरगञ्ज',
  birganj: 'वीरगञ्ज',
  butwal: 'बुटवल',
  dharan: 'धरान',
  janakpur: 'जनकपुर',
  nepalgunj: 'नेपालगञ्ज',
  nepalganj: 'नेपालगञ्ज',
  itahari: 'इटहरी',
  hetauda: 'हेटौँडा',
  dhangadhi: 'धनगढी',
  bharatpur: 'भरतपुर',
  chitwan: 'चितवन',
  damak: 'दमक',
  birtamode: 'बिर्तामोड',
  birtamod: 'बिर्तामोड',
  jhapa: 'झापा',
  morang: 'मोरङ',
  sunsari: 'सुनसरी',
  kaski: 'कास्की',
  rupandehi: 'रुपन्देही',
  parsa: 'पर्सा',
  bara: 'बारा',
  rautahat: 'रौतहट',
  sarlahi: 'सर्लाही',
  dhanusha: 'धनुषा',
  mahottari: 'महोत्तरी',
  siraha: 'सिराहा',
  saptari: 'सप्तरी',
  banke: 'बाँके',
  bardiya: 'बर्दिया',
  kailali: 'कैलाली',
  kanchanpur: 'कञ्चनपुर',
  dang: 'दाङ',
  surkhet: 'सुर्खेत',
  palpa: 'पाल्पा',
  syangja: 'स्याङ्जा',
  tanahun: 'तनहुँ',
  kavre: 'काभ्रे',
  makwanpur: 'मकवानपुर',
  putalisadak: 'पुतलीसडक',
  baneshwor: 'बानेश्वर',
  baneswor: 'बानेश्वर',
  kalanki: 'कलङ्की',
  chabahil: 'चाबहिल',
  koteshwor: 'कोटेश्वर',
  koteswor: 'कोटेश्वर',
  gongabu: 'गोङ्गबु',
  balaju: 'बालाजु',
  maharajgunj: 'महाराजगञ्ज',
  lazimpat: 'लाजिम्पाट',
  thamel: 'ठमेल',
  boudha: 'बौद्ध',
  jorpati: 'जोरपाटी',
  bazar: 'बजार',
  bazaar: 'बजार',
  chowk: 'चोक',
  chok: 'चोक',
  marg: 'मार्ग',
  marga: 'मार्ग',
  sadak: 'सडक',
  road: 'रोड',
  tole: 'टोल',
  tol: 'टोल',
  ward: 'वडा',
  nagar: 'नगर',
  gaun: 'गाउँ',

  // Common Auspicious Prefixes & Nepali Names
  shree: 'श्री',
  shri: 'श्री',
  sri: 'श्री',
  om: 'ॐ',
  krishna: 'कृष्ण',
  ram: 'राम',
  sita: 'सीता',
  shiva: 'शिव',
  shib: 'शिव',
  ganesh: 'गणेश',
  laxmi: 'लक्ष्मी',
  lakshmi: 'लक्ष्मी',
  saraswati: 'सरस्वती',
  saraswoti: 'सरस्वती',
  durga: 'दुर्गा',
  bishnu: 'विष्णु',
  vishnu: 'विष्णु',
  narayan: 'नारायण',
  pashupati: 'पशुपति',
  manakamana: 'मनकामना',
  gautam: 'गौतम',
  buddha: 'बुद्ध',
  kalika: 'कालिका',
  bhagawati: 'भगवती',
  bhawani: 'भवानी',
  mahadev: 'महादेव',
  hanuman: 'हनुमान',
  sai: 'साई',
  baba: 'बाबा',
  devi: 'देवी',
  maya: 'माया',
  hari: 'हरि',
  shyam: 'श्याम',
  gita: 'गीता',
  rita: 'रीता',
  sunita: 'सुनीता',
  anita: 'अनिता',
  kabita: 'कविता',
  kavita: 'कविता',
  sabita: 'सविता',
  smita: 'स्मिता',
  puja: 'पूजा',
  pooja: 'पूजा',
  aarati: 'आरती',
  arati: 'आरती',
  prakash: 'प्रकाश',
  prasad: 'प्रसाद',
  bahadur: 'बहादुर',
  kumar: 'कुमार',
  kumari: 'कुमारी',
  raj: 'राज',
  rajesh: 'राजेश',
  ramesh: 'रमेश',
  suresh: 'सुरेश',
  mahesh: 'महेश',
  naresh: 'नरेश',
  dinesh: 'दिनेश',
  ganeshwor: 'गणेश्वर',
  bikash: 'विकास',
  vikash: 'विकास',
  bikas: 'विकास',
  dipak: 'दीपक',
  deepak: 'दीपक',
  sagar: 'सागर',
  kiran: 'किरण',
  arjun: 'अर्जुन',
  keshav: 'केशव',
  madhav: 'माधव',
  gopal: 'गोपाल',
  mohan: 'मोहन',
  roshan: 'रोशन',
  suman: 'सुमन',
  suraj: 'सूरज',
  santosh: 'सन्तोष',
  manoj: 'मनोज',
  binod: 'विनोद',
  vinod: 'विनोद',
  pramod: 'प्रमोद',
  anil: 'अनिल',
  sunil: 'सुनिल',
  kamal: 'कमल',
  bimal: 'विमल',
  nirmal: 'निर्मल',
  sharma: 'शर्मा',
  thapa: 'थापा',
  gurung: 'गुरुङ',
  magar: 'मगर',
  tamang: 'तामाङ',
  rai: 'राई',
  limbu: 'लिम्बु',
  shrestha: 'श्रेष्ठ',
  adhikari: 'अधिकारी',
  karki: 'कार्की',
  bhandari: 'भण्डारी',
  poudel: 'पौडेल',
  paudel: 'पौडेल',
  khatri: 'खत्री',
  basnet: 'बस्नेत',
  bista: 'बिष्ट',
  kc: 'के.सी.',
  yadav: 'यादव',
  shah: 'शाह',
  sah: 'साह',
  chaudhary: 'चौधरी',
  mahato: 'महतो',
  gupta: 'गुप्ता',
  jha: 'झा',
  mishra: 'मिश्रा',
  tiwari: 'तिवारी',
  pandey: 'पाण्डे',
  joshi: 'जोशी',
  bhatta: 'भट्ट',
  bhattarai: 'भट्टराई',
  koirala: 'कोइराला',
  dahal: 'दाहाल',
  neupane: 'न्यौपाने',
  regmi: 'रेग्मी',
  acharya: 'आचार्य',
  subedi: 'सुवेदी',
  ghimire: 'घिमिरे',
  khanal: 'खनाल',
  ansari: 'अन्सारी',
  khan: 'खान',
  sheikh: 'शेख',
  alam: 'आलम',
  jahagir: 'जहागीर',
  ali: 'अली',
  miya: 'मियाँ',
  hussain: 'हुसेन',
};

const INDEP_VOWELS: Array<[string, string]> = [
  ['rri', 'ऋ'],
  ['aa', 'आ'],
  ['ai', 'ऐ'],
  ['au', 'औ'],
  ['ou', 'औ'],
  ['ee', 'ई'],
  ['ii', 'ई'],
  ['oo', 'ऊ'],
  ['uu', 'ऊ'],
  ['A', 'आ'],
  ['I', 'ई'],
  ['U', 'ऊ'],
  ['a', 'अ'],
  ['i', 'इ'],
  ['u', 'उ'],
  ['e', 'ए'],
  ['o', 'ओ'],
];

const MATRAS: Array<[string, string]> = [
  ['rri', 'ृ'],
  ['aa', 'ा'],
  ['ai', 'ै'],
  ['au', 'ौ'],
  ['ou', 'ौ'],
  ['ee', 'ी'],
  ['ii', 'ी'],
  ['oo', 'ू'],
  ['uu', 'ू'],
  ['A', 'ा'],
  ['I', 'ी'],
  ['U', 'ू'],
  ['a', ''],
  ['i', 'ि'],
  ['u', 'ु'],
  ['e', 'े'],
  ['o', 'ो'],
];

const CONSONANTS: Array<[string, string]> = [
  ['chhy', 'क्ष'],
  ['ksh', 'क्ष'],
  ['chh', 'छ'],
  ['shr', 'श्र'],
  ['kh', 'ख'],
  ['gh', 'घ'],
  ['ng', 'ङ'],
  ['ch', 'च'],
  ['jh', 'झ'],
  ['yn', 'ञ'],
  ['Th', 'ठ'],
  ['Dh', 'ढ'],
  ['th', 'थ'],
  ['dh', 'ध'],
  ['ph', 'फ'],
  ['bh', 'भ'],
  ['Sh', 'ष'],
  ['sh', 'श'],
  ['tr', 'त्र'],
  ['gy', 'ज्ञ'],
  ['jn', 'ज्ञ'],
  ['T', 'ट'],
  ['D', 'ड'],
  ['N', 'ण'],
  ['S', 'ष'],
  ['k', 'क'],
  ['q', 'क'],
  ['g', 'ग'],
  ['j', 'ज'],
  ['z', 'ज'],
  ['t', 'त'],
  ['d', 'द'],
  ['n', 'न'],
  ['p', 'प'],
  ['f', 'फ'],
  ['b', 'ब'],
  ['m', 'म'],
  ['y', 'य'],
  ['r', 'र'],
  ['l', 'ल'],
  ['w', 'व'],
  ['v', 'व'],
  ['s', 'स'],
  ['h', 'ह'],
  ['x', 'क्स'],
];

function matchPrefix(str: string, pos: number, table: Array<[string, string]>): [string, string] | null {
  for (const [key, val] of table) {
    if (str.startsWith(key, pos)) return [key, val];
  }
  return null;
}

function matchConsonant(str: string, pos: number): [string, string] | null {
  const direct = matchPrefix(str, pos, CONSONANTS);
  if (direct) return direct;
  // Smart 'c' handling for English loanwords in Nepali names (ce/ci -> स, ca/co/cu/cl/cr -> क)
  if (str[pos] === 'c' || str[pos] === 'C') {
    const next = (str[pos + 1] || '').toLowerCase();
    return [str[pos], next === 'e' || next === 'i' || next === 'y' ? 'स' : 'क'];
  }
  // Fallback for uppercase Latin letters that aren't special retroflex/vowel markers (T, D, N, S, A, I, U, M)
  const ch = str[pos];
  if (ch >= 'A' && ch <= 'Z') {
    const lower = ch.toLowerCase();
    const nextLower = (str[pos + 1] || '').toLowerCase();
    const two = lower + nextLower;
    for (const [key, val] of CONSONANTS) {
      if (key.length === 2 && key === two) return [str.slice(pos, pos + 2), val];
    }
    for (const [key, val] of CONSONANTS) {
      if (key.length === 1 && key === lower) return [ch, val];
    }
  }
  return null;
}

function matchVowel(str: string, pos: number, table: Array<[string, string]>): [string, string] | null {
  const direct = matchPrefix(str, pos, table);
  if (direct) return direct;
  const ch = str[pos];
  if (ch >= 'A' && ch <= 'Z') {
    const lowerSlice = str.slice(pos, pos + 3).toLowerCase();
    for (const [key, val] of table) {
      if (key === key.toLowerCase() && lowerSlice.startsWith(key)) {
        return [str.slice(pos, pos + key.length), val];
      }
    }
  }
  return null;
}

export function transliterateWordToNepali(rawWord: string): string {
  if (!rawWord) return rawWord;
  // If already contains no ASCII letters, return as-is (preserves existing Devanagari, numbers, symbols)
  if (!/[A-Za-z]/.test(rawWord)) return rawWord;

  // Separate leading & trailing punctuation so dictionary lookup works cleanly
  const leadMatch = rawWord.match(/^([^A-Za-z]*)(.*?)([^A-Za-z]*)$/);
  if (!leadMatch) return rawWord;
  const [, lead, core, trail] = leadMatch;
  if (!core) return rawWord;

  // Preserve abbreviations or tokens with mixed Devanagari + Latin by converting Latin spans only
  if (/[^\x00-\x7F]/.test(core)) {
    return lead + core.replace(/[A-Za-z]+/g, (seg) => transliterateWordToNepali(seg)) + trail;
  }

  const lowerCore = core.toLowerCase();
  if (COMMON_NEPALI_WORDS[lowerCore]) {
    return lead + COMMON_NEPALI_WORDS[lowerCore] + trail;
  }

  // Normalize all-caps English words (e.g. "PARACETAMOL", "AMOXICILLIN") so M/N/T/D/S aren't treated as diacritic/retroflex markers
  const work = /^[A-Z]{2,}$/.test(core) ? lowerCore : core;

  let out = '';
  let i = 0;
  const len = work.length;

  while (i < len) {
    const ch = work[i];

    // Special diacritic markers
    if (ch === 'M') {
      out += 'ं';
      i++;
      continue;
    }
    if (ch === '*' || ch === '^') {
      out += 'ँ';
      i++;
      continue;
    }
    if (ch === '\\') {
      out += '्';
      i++;
      continue;
    }

    // Try consonant
    const cons = matchConsonant(work, i);
    if (cons) {
      const [cKey, cVal] = cons;
      i += cKey.length;

      // Explicit halanta right after consonant
      if (work[i] === '\\') {
        out += cVal + '्';
        i++;
        continue;
      }

      // Check for dependent vowel (matra)
      const matra = matchVowel(work, i, MATRAS);
      if (matra) {
        const [mKey, mVal] = matra;
        out += cVal + mVal;
        i += mKey.length;
      } else if (i < len && matchConsonant(work, i)) {
        // Consonant cluster -> join with halanta (e.g., pr -> प्र, st -> स्त, kr -> क्र)
        out += cVal + '्';
      } else {
        // Word-final consonant -> no halanta in Nepali
        out += cVal;
      }
      continue;
    }

    // Try independent vowel
    const vow = matchVowel(work, i, INDEP_VOWELS);
    if (vow) {
      const [vKey, vVal] = vow;
      out += vVal;
      i += vKey.length;
      continue;
    }

    // Any other char (digit, hyphen, etc.)
    out += ch;
    i++;
  }

  return lead + out + trail;
}

/**
 * Converts a full Romanized Nepali sentence or phrase into Devanagari Unicode.
 * Preserves whitespace, punctuation, numbers, and any already-written Devanagari text.
 */
export function romanizedToNepali(text: string): string {
  if (!text) return '';
  return text.replace(/[^\s]+/g, (token) => transliterateWordToNepali(token));
}

export interface NepaliInputOptions {
  /** Start with Romanized -> Nepali enabled (default true for Nepali fields) */
  defaultEnabled?: boolean;
  /** Optional label badge host element; if omitted, auto-inserted inside parent .field or next to input */
  lang?: 'ne' | 'en';
  /** Callback fired whenever transliteration modifies the input value */
  onValueChange?: (value: string) => void;
}

/**
 * Attaches live Romanized-English -> Nepali Unicode typing to any <input> or <textarea>.
 * - Mobile-safe & Desktop-safe: converts completed words on Space / Enter / Blur so Android/iOS keyboards never glitch!
 * - Shows an instant live Nepali preview chip as you type the current word, with 1-tap apply & ON/OFF toggle.
 */
export function attachNepaliInput(
  el: HTMLInputElement | HTMLTextAreaElement | null,
  options: NepaliInputOptions = {}
): {
  convertNow: () => string;
  setEnabled: (on: boolean) => void;
  isEnabled: () => boolean;
} {
  const noop = {
    convertNow: () => el?.value || '',
    setEnabled: () => {},
    isEnabled: () => false,
  };
  if (!el) return noop;
  if (el.dataset.neTranslitAttached === '1') return noop;
  el.dataset.neTranslitAttached = '1';

  let enabled = options.defaultEnabled !== false;
  const isNe = options.lang === 'ne';

  // Create compact helper bar right under the input
  const bar = document.createElement('div');
  bar.className = 'ne-typing-bar';
  bar.innerHTML = `
    <button type="button" class="ne-toggle-pill ${enabled ? 'on' : ''}" data-ne-toggle title="Toggle Romanized Nepali typing">
      ${enabled ? 'अ नेपाली ON' : 'A Eng'}
    </button>
    <button type="button" class="ne-preview-chip" data-ne-apply style="display:none;"></button>
  `;
  el.insertAdjacentElement('afterend', bar);

  const toggleBtn = bar.querySelector('[data-ne-toggle]') as HTMLButtonElement;
  const previewBtn = bar.querySelector('[data-ne-apply]') as HTMLButtonElement;

  const updateToggleUi = () => {
    toggleBtn.classList.toggle('on', enabled);
    toggleBtn.textContent = enabled ? 'अ नेपाली ON' : 'A Eng';
    if (!enabled) {
      previewBtn.style.display = 'none';
    } else {
      updatePreview();
    }
  };

  const updatePreview = () => {
    if (!enabled) {
      previewBtn.style.display = 'none';
      return;
    }
    const val = el.value;
    if (/[A-Za-z]/.test(val)) {
      const converted = romanizedToNepali(val);
      previewBtn.textContent = `→ ${converted} ✓`;
      previewBtn.title = isNe ? 'नेपालीमा बदल्न थिच्नुहोस्' : 'Tap to apply Nepali text';
      previewBtn.style.display = 'inline-flex';
    } else {
      previewBtn.style.display = 'none';
    }
  };

  const convertValue = (onlyCompletedWords: boolean): string => {
    if (!enabled) return el.value;
    const raw = el.value;
    if (!/[A-Za-z]/.test(raw)) {
      updatePreview();
      return raw;
    }

    let nextVal = raw;
    if (onlyCompletedWords) {
      // Convert all tokens that are followed by whitespace, keeping an in-progress trailing token intact
      nextVal = raw.replace(/([^\s]+)([ \t\n]+)/g, (_m, word: string, ws: string) => {
        return `${transliterateWordToNepali(word)}${ws}`;
      });
    } else {
      nextVal = romanizedToNepali(raw);
    }

    if (nextVal !== raw) {
      const prevEnd = el.selectionEnd ?? raw.length;
      const diff = nextVal.length - raw.length;
      el.value = nextVal;
      try {
        const nextPos = Math.max(0, Math.min(nextVal.length, prevEnd + diff));
        el.setSelectionRange(nextPos, nextPos);
      } catch {
        // ignore selection errors on non-selectable input types
      }
      options.onValueChange?.(nextVal);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    updatePreview();
    return el.value;
  };

  toggleBtn.addEventListener('click', () => {
    enabled = !enabled;
    updateToggleUi();
    if (enabled && /[A-Za-z]/.test(el.value)) {
      convertValue(false);
    }
    el.focus();
  });

  previewBtn.addEventListener('click', () => {
    convertValue(false);
    el.focus();
  });

  el.addEventListener('input', () => {
    if (!enabled) return;
    // When user types a space or newline on mobile or desktop, immediately convert completed English words
    if (/[ \t\n]$/.test(el.value)) {
      convertValue(true);
    } else {
      updatePreview();
    }
  });

  el.addEventListener('keydown', (e) => {
    if (!enabled) return;
    if (e.key === 'Enter' && el.tagName === 'INPUT') {
      convertValue(false);
    }
  });

  el.addEventListener('blur', () => {
    if (!enabled) return;
    // Convert any remaining trailing word when user moves to next field
    setTimeout(() => {
      if (document.activeElement !== toggleBtn) {
        convertValue(false);
      }
    }, 60);
  });

  updatePreview();

  return {
    convertNow: () => convertValue(false),
    setEnabled: (on: boolean) => {
      enabled = on;
      updateToggleUi();
    },
    isEnabled: () => enabled,
  };
}
