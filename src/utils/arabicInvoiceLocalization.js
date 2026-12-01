const FABRIC_AR = {
  cotton: "قطن",
  "پنبه": "قطن",
  silk: "حرير",
  "ابریشم": "حرير",
  wool: "صوف",
  "پشم": "صوف",
  linen: "كتان",
  "کتان": "كتان",
  polyester: "بوليستر",
  "پلی‌استر": "بوليستر",
  "پلی استر": "بوليستر",
  viscose: "فيسكوز",
  "ویسکوز": "فيسكوز",
  chiffon: "شيفون",
  "شیفون": "شيفون",
  crepe: "كريب",
  "کرپ": "كريب",
  satin: "ساتان",
  "ساتن": "ساتان",
  velvet: "مخمل",
  "مخمل": "مخمل",
  lace: "دانتيل",
  "دانتل": "دانتيل",
  denim: "جينز",
  "جین": "جينز",
  jersey: "جيرسي",
  "جرسی": "جيرسي",
  organza: "أورجانزا",
  "ارگانزا": "أورجانزا",
  tulle: "تول",
  "تول": "تول",
  kashmir: "كشمير",
  cashmere: "كشمير",
  "کشمیر": "كشمير",
  brocade: "بروكار",
  "بروکاد": "بروكار",
  charmeuse: "شارموز",
  "شارمز": "شارموز",
  georgette: "جورجيت",
  "ژرژت": "جورجيت",
  muslin: "موسلين",
  "موسلین": "موسلين",
  rayon: "رايون",
  "ریون": "رايون",
  nylon: "نايلون",
  "نایلون": "نايلون",
  acrylic: "أكريليك",
  "اکریلیک": "أكريليك",
  bamboo: "بامبو",
  "بامبو": "بامبو",
  modal: "مودال",
  "مدال": "مودال",
  suede: "شامواه",
  "جیر": "شامواه",
  felt: "لباد",
  "نمد": "لباد",
  net: "شبك",
  "تور": "شبك",
  terry: "تيري",
  "حوله‌ای": "تيري",
  fleece: "فليس",
  "کرکی": "فليس",
  fabric: "قماش",
  "پارچه": "قماش",
};

const PATTERN_AR = {
  plain: "سادة",
  "ساده": "سادة",
  floral: "زهري",
  "گلدار": "زهري",
  striped: "مخطط",
  "راه‌راه": "مخطط",
  checkered: "كاروهات",
  "شطرنجی": "كاروهات",
  "polka dot": "منقط",
  "خال‌خالی": "منقط",
  geometric: "هندسي",
  "هندسی": "هندسي",
  embroidered: "مطرز",
  "گلدوزی": "مطرز",
  printed: "مطبوع",
  "چاپی": "مطبوع",
  jacquard: "جاكار",
  "ژاکارد": "جاكار",
  paisley: "بيسلي",
  "بته‌جقه": "بيسلي",
  plaid: "كاروه",
  "چهارخانه": "كاروه",
  herringbone: "عظم السمكة",
  "جناغی": "عظم السمكة",
  damask: "دمشقي",
  "دمشقی": "دمشقي",
  "animal print": "طبعة حيوانية",
  "طرح حیوانی": "طبعة حيوانية",
  abstract: "تجريدي",
  "انتزاعی": "تجريدي",
  "tie-dye": "تايداي",
  "تای‌دای": "تايداي",
  camouflage: "تمويه",
  "استتاری": "تمويه",
  sequined: "مطرز بالترتر",
  "پولک‌دوزی": "مطرز بالترتر",
  textured: "محبب",
  "بافت‌دار": "محبب",
};

const COLOR_AR = {
  white: "أبيض",
  "سفید": "أبيض",
  black: "أسود",
  "مشکی": "أسود",
  "سیاه": "أسود",
  beige: "بيج",
  "بژ": "بيج",
  cream: "كريمي",
  "کرم": "كريمي",
  red: "أحمر",
  "قرمز": "أحمر",
  maroon: "عنابي",
  "زرشکی": "عنابي",
  blue: "أزرق",
  "آبی": "أزرق",
  navy: "كحلي",
  "سرمه‌ای": "كحلي",
  green: "أخضر",
  "سبز": "أخضر",
  olive: "زيتي",
  "زیتونی": "زيتي",
  yellow: "أصفر",
  "زرد": "أصفر",
  mustard: "خردلي",
  "خردلی": "خردلي",
  silver: "فضي",
  "نقره‌ای": "فضي",
  pink: "وردي",
  "صورتی": "وردي",
  purple: "بنفسجي",
  "بنفش": "بنفسجي",
  brown: "بني",
  "قهوه‌ای": "بني",
  grey: "رمادي",
  gray: "رمادي",
  "خاکستری": "رمادي",
  multi: "متعدد الألوان",
  "multi color": "متعدد الألوان",
  "چندرنگ": "متعدد الألوان",
  orange: "برتقالي",
  "نارنجی": "برتقالي",
  gold: "ذهبي",
  golden: "ذهبي",
  "طلایی": "ذهبي",
  turquoise: "فيروزي",
  "فیروزه‌ای": "فيروزي",
  teal: "أزرق مخضر",
  "سبزآبی": "أزرق مخضر",
  "sky blue": "أزرق سماوي",
  "آبی آسمانی": "أزرق سماوي",
  "baby pink": "وردي فاتح",
  "صورتی روشن": "وردي فاتح",
  lavender: "لافندر",
  "یاسی": "لافندر",
  magenta: "أرجواني",
  "سرخابی": "أرجواني",
  coral: "مرجاني",
  "مرجاني": "مرجاني",
  ivory: "عاجي",
  "استخوانی": "عاجي",
  burgundy: "نبيذي داكن",
  "بوردو": "نبيذي داكن",
  bronze: "برونزي",
  "برنزی": "برونزي",
  khaki: "كاكي",
  "خاکی": "كاكي",
  peach: "خوخي",
  "هلویی": "خوخي",
  mint: "نعناعي",
  "نعنایی": "نعناعي",
};

const EXTRA_TERMS_AR = {
  italian: "إيطالي",
  italy: "إيطاليا",
  "ایتالیایی": "إيطالي",
  japanese: "ياباني",
  japan: "اليابان",
  "ژاپنی": "ياباني",
  korean: "كوري",
  korea: "كوريا",
  "south korea": "كوريا الجنوبية",
  "کره‌ای": "كوري",
  turkish: "تركي",
  turkey: "تركيا",
  "ترک": "تركي",
  indian: "هندي",
  india: "الهند",
  "هندی": "هندي",
  chinese: "صيني",
  china: "الصين",
  "چینی": "صيني",
  kuwait: "الكويت",
  kuwaiti: "كويتي",
  "کویتی": "كويتي",
  saudi: "سعودي",
  "saudi arabia": "السعودية",
  uae: "الإمارات",
  bahrain: "البحرين",
  qatar: "قطر",
  oman: "عمان",
  royal: "ملكي",
  luxury: "فاخر",
  premium: "فاخر",
  natural: "طبيعي",
  pure: "طبيعي",
  classic: "كلاسيكي",
  soft: "ناعم",
  wholesale: "جملة",
  roll: "طاقة",
  "طاقه": "طاقة",
  meter: "متر",
  meters: "أمتار",
  item: "قماش",
  elastane: "إيلاستين",
  spandex: "سباندكس",
};

const PAYMENT_METHOD_AR = {
  cash: "نقدي",
  "نقدی": "نقدي",
  "k-net": "كي نت",
  knet: "كي نت",
  "k net": "كي نت",
  "کی‌نت": "كي نت",
  "کی نت": "كي نت",
  visa: "فيزا",
  master: "ماستر",
  mastercard: "ماستركارد",
  "visa/master": "فيزا / ماستر",
  "visa / master": "فيزا / ماستر",
  "visa/mastercard": "فيزا / ماستر",
  "ویزا/مستر": "فيزا / ماستر",
  card: "بطاقة",
  "credit card": "بطاقة ائتمان",
  link: "رابط دفع",
  "payment link": "رابط دفع",
  "لینک": "رابط دفع",
  "bank transfer": "تحويل بنكي",
  transfer: "تحويل",
};

const FULL_WORD_AR = {
  ...FABRIC_AR,
  ...PATTERN_AR,
  ...COLOR_AR,
  ...EXTRA_TERMS_AR,
};

// Multi-word entries sorted longest first for clean phrase replacement
const MULTI_WORD_ENTRIES = Object.entries(FULL_WORD_AR)
  .filter(([key]) => key.includes(" ") || key.includes("-"))
  .sort((a, b) => b[0].length - a[0].length);

const HAS_ARABIC_RE = /[\u0600-\u06FF]/;
const HAS_PERSIAN_SPECIFIC_RE = /[\u067E\u0686\u0698\u06AF\u06A9\u06CC]/;
const HAS_LATIN_RE = /[A-Za-z]/;

const normalizeKey = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

export const toArabicFabricType = (value) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "قماش";
  const key = normalizeKey(raw);
  if (FABRIC_AR[key]) return FABRIC_AR[key];
  if (HAS_ARABIC_RE.test(raw) && !HAS_LATIN_RE.test(raw) && !HAS_PERSIAN_SPECIFIC_RE.test(raw)) {
    return raw;
  }
  return translatePhraseToArabic(raw);
};

export const toArabicColor = (value) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const key = normalizeKey(raw);
  if (COLOR_AR[key]) return COLOR_AR[key];
  if (HAS_ARABIC_RE.test(raw) && !HAS_LATIN_RE.test(raw) && !HAS_PERSIAN_SPECIFIC_RE.test(raw)) {
    return raw;
  }
  return translatePhraseToArabic(raw);
};

export const toArabicPattern = (value) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const key = normalizeKey(raw);
  if (PATTERN_AR[key]) return PATTERN_AR[key];
  if (HAS_ARABIC_RE.test(raw) && !HAS_LATIN_RE.test(raw) && !HAS_PERSIAN_SPECIFIC_RE.test(raw)) {
    return raw;
  }
  return translatePhraseToArabic(raw);
};

export const toArabicPaymentMethod = (method) => {
  const raw = String(method ?? "").trim();
  if (!raw) return "نقدي";
  const key = normalizeKey(raw);
  if (PAYMENT_METHOD_AR[key]) return PAYMENT_METHOD_AR[key];
  if (HAS_ARABIC_RE.test(raw) && !HAS_LATIN_RE.test(raw) && !HAS_PERSIAN_SPECIFIC_RE.test(raw)) {
    return raw;
  }
  return raw;
};

export const translatePhraseToArabic = (phrase) => {
  const raw = String(phrase ?? "").trim();
  if (!raw) return "";

  const directKey = normalizeKey(raw);
  if (FULL_WORD_AR[directKey]) return FULL_WORD_AR[directKey];

  let text = raw;
  // 1) Replace multi-word phrases first (case-insensitive)
  for (const [k, arVal] of MULTI_WORD_ENTRIES) {
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|[\\s/,-])${escaped}(?=$|[\\s/,-])`, "gi");
    text = text.replace(re, `$1${arVal}`);
  }

  // 2) Replace individual tokens
  const tokens = text.split(/(\s+|[/(),-]+)/);
  const translated = tokens.map((tok) => {
    const clean = normalizeKey(tok);
    if (!clean) return tok;
    return FULL_WORD_AR[clean] || tok;
  });

  // Deduplicate adjacent identical Arabic words (e.g. "قماش قماش" -> "قماش")
  const joined = translated.join("").replace(/\s+/g, " ").trim();
  const words = joined.split(" ");
  const deduped = [];
  for (const w of words) {
    if (deduped.length === 0 || deduped[deduped.length - 1] !== w) {
      deduped.push(w);
    }
  }
  return deduped.join(" ").trim();
};

/**
 * Builds an automatic Arabic item name for Kuwait MOCI-compliant invoices.
 * Priority: explicit item_name_ar -> translated item_name -> composed [fabric, pattern, color] in Arabic.
 */
export const buildAutoArabicItemName = ({
  item_name_ar,
  item_name,
  fabric_type,
  pattern,
  color,
} = {}) => {
  const explicitAr = String(item_name_ar ?? "").trim();
  if (explicitAr && HAS_ARABIC_RE.test(explicitAr)) {
    return explicitAr;
  }

  const rawName = String(item_name ?? "").trim();
  if (rawName) {
    // If already pure Arabic (not Persian-specific letters or Latin), keep verbatim
    if (
      HAS_ARABIC_RE.test(rawName) &&
      !HAS_LATIN_RE.test(rawName) &&
      !HAS_PERSIAN_SPECIFIC_RE.test(rawName)
    ) {
      return rawName;
    }
    const translated = translatePhraseToArabic(rawName);
    if (translated && HAS_ARABIC_RE.test(translated)) {
      return translated;
    }
  }

  const parts = [
    fabric_type ? toArabicFabricType(fabric_type) : "",
    pattern ? toArabicPattern(pattern) : "",
    color ? toArabicColor(color) : "",
  ].filter(Boolean);

  if (parts.length > 0) {
    return `قماش ${parts.join(" ")}`.replace(/^قماش قماش\b/, "قماش").trim();
  }

  return rawName ? `قماش ${rawName}` : "قماش";
};

/**
 * Resolves the final Kuwait MOCI Arabic display name for an invoice / credit-note line item.
 * Includes the Arabic color when present and not already part of the name.
 */
export const resolveArabicInvoiceItemName = (item = {}) => {
  const inv = item.inventoryItem || item.inventory_item || {};
  const baseName = buildAutoArabicItemName({
    item_name_ar: item.item_name_ar || inv.item_name_ar,
    item_name: item.item_name || inv.item_name,
    fabric_type: item.fabric_type || inv.fabric_type,
    pattern: item.pattern || inv.pattern,
    color: item.color || inv.color,
  });

  const colorRaw = item.color || inv.color;
  if (colorRaw) {
    const colorAr = toArabicColor(colorRaw);
    if (colorAr && !baseName.includes(colorAr)) {
      return `${baseName} (${colorAr})`;
    }
  }

  return baseName;
};
