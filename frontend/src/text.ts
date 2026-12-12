// On-device text helpers for voice mode and the form draft. Nothing here leaves the phone.

// Telugu (U+0C00) and Devanagari (U+0900) share the same layout inherited from ISCII,
// so one table keyed by the offset inside the block transliterates both.
const CONSONANTS: Record<number, string> = {
  0x15: "k", 0x16: "kh", 0x17: "g", 0x18: "gh", 0x19: "n", 0x1a: "ch", 0x1b: "chh", 0x1c: "j", 0x1d: "jh", 0x1e: "n",
  0x1f: "t", 0x20: "th", 0x21: "d", 0x22: "dh", 0x23: "n", 0x24: "t", 0x25: "th", 0x26: "d", 0x27: "dh", 0x28: "n",
  0x29: "n", 0x2a: "p", 0x2b: "ph", 0x2c: "b", 0x2d: "bh", 0x2e: "m", 0x2f: "y", 0x30: "r", 0x31: "r", 0x32: "l",
  0x33: "l", 0x34: "l", 0x35: "v", 0x36: "sh", 0x37: "sh", 0x38: "s", 0x39: "h",
  // Devanagari nukta letters
  0x58: "q", 0x59: "kh", 0x5a: "gh", 0x5b: "z", 0x5c: "r", 0x5d: "rh", 0x5e: "f", 0x5f: "y",
};
const VOWELS: Record<number, string> = {
  0x05: "a", 0x06: "a", 0x07: "i", 0x08: "i", 0x09: "u", 0x0a: "u", 0x0b: "ri", 0x0c: "lu",
  0x0e: "e", 0x0f: "e", 0x10: "ai", 0x12: "o", 0x13: "o", 0x14: "au",
};
const SIGNS: Record<number, string> = {
  0x3e: "a", 0x3f: "i", 0x40: "i", 0x41: "u", 0x42: "u", 0x43: "ri", 0x44: "ri",
  0x46: "e", 0x47: "e", 0x48: "ai", 0x4a: "o", 0x4b: "o", 0x4c: "au",
};
const VIRAMA = 0x4d;

function blockOf(code: number): number | null {
  if (code >= 0x0900 && code <= 0x097f) return 0x0900;
  if (code >= 0x0c00 && code <= 0x0c7f) return 0x0c00;
  return null;
}

/** "లక్ష్మి దేవి" -> "Lakshmi Devi", "रमेश कुमार" -> "Ramesh Kumar". For names and places only. */
// ponytail: simple phonetic rules (no Hindi medial schwa deletion); the UI asks users to check spelling.
export function transliterate(text: string): string {
  let out = "";
  let pendingA = false; // a consonant was written and its inherent "a" is not yet decided
  let devanagari = false;
  const flush = () => {
    if (pendingA) out += "a";
    pendingA = false;
  };
  for (const ch of text.normalize("NFC")) {
    const code = ch.codePointAt(0)!;
    const block = blockOf(code);
    if (block === null) {
      // End of a word: Hindi drops the final inherent vowel (राम -> Ram); Telugu keeps it.
      if (pendingA && !devanagari) out += "a";
      pendingA = false;
      out += ch;
      continue;
    }
    devanagari = block === 0x0900;
    const off = code - block;
    if (CONSONANTS[off] !== undefined) {
      flush();
      out += CONSONANTS[off];
      pendingA = true;
    } else if (SIGNS[off] !== undefined) {
      pendingA = false;
      out += SIGNS[off];
    } else if (off === VIRAMA) {
      pendingA = false;
    } else if (VOWELS[off] !== undefined) {
      flush();
      out += VOWELS[off];
    } else if (off === 0x02 || off === 0x01) {
      flush();
      out += "n"; // anusvara / candrabindu; fixed to "m" before p, b, m below
    } else if (off === 0x03) {
      flush();
      out += "h";
    } else if (off >= 0x66 && off <= 0x6f) {
      flush();
      out += String(off - 0x66);
    } else if (off === 0x64 || off === 0x65) {
      flush();
      out += ".";
    }
    // nukta and other marks are dropped
  }
  if (pendingA && !devanagari) out += "a";
  return out
    .replace(/n(?=[pbm])/g, "m")
    .replace(/\bshr/g, "sr") // శ్రీనివాస్ -> Srinivas, the usual English spelling
    .replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1));
}

/** Telugu and Devanagari digits to ASCII, then keep digits only. */
export function digitsOnly(text: string): string {
  return text
    .replace(/[०-९౦-౯]/g, (d) => {
      const code = d.codePointAt(0)!;
      return String(code - (code >= 0x0c00 ? 0x0c66 : 0x0966));
    })
    .replace(/\D/g, "");
}

const YES = ["yes", "yeah", "yep", "yup", "sure", "ok", "okay", "correct", "right", "haan", "ha", "avunu", "sare",
  "అవును", "అవునండి", "ఔను", "సరే", "సరేనండి", "హా", "హాం", "అవ్వు", "हाँ", "हां", "हा", "जी", "ठीक", "सही", "बिल्कुल"];
const NO = ["no", "nope", "wrong", "not", "nahi", "nahin", "kaadu", "kadu", "vaddu", "ledu",
  "కాదు", "కాదండి", "వద్దు", "లేదు", "తప్పు", "नहीं", "नही", "ना", "गलत", "मत"];

/** Classify a short spoken reply. "no" wins over "yes" ("haan nahi" means no). */
export function classifyYesNo(text: string): "yes" | "no" | null {
  const words = text.toLowerCase().normalize("NFC").split(/[\s,.!?।]+/).filter(Boolean);
  const match = (list: string[]) => words.some((w) => list.some((x) => w === x || (x.length >= 3 && w.startsWith(x))));
  if (match(NO)) return "no";
  if (match(YES)) return "yes";
  return null;
}

// --- Eligibility finder: short spoken answers ---------------------------------------------

const words = (text: string) => text.toLowerCase().normalize("NFC").split(/[\s,.!?।'"]+/).filter(Boolean);
/** Whole-word match, or a prefix match for words of 3+ letters (Telugu and Hindi add suffixes). */
const hasWord = (text: string, list: string[]) =>
  words(text).some((w) => list.some((x) => w === x || (x.length >= 3 && w.startsWith(x))));

const SKIP = ["skip", "know", "unsure", "pata", "maloom", "malum", "maalum", "teliyadu", "teledu", "teliyad",
  "पता", "मालूम", "తెలియదు", "తెలీదు", "తెలియద"];
/** "I don't know" / "skip". Checked before yes or no, because "पता नहीं" contains "नहीं". */
export function isSkip(text: string): boolean {
  return hasWord(text, SKIP);
}

const TENS: [number, string[]][] = [
  [20, ["twenty", "bees", "बीस", "ఇరవై"]], [30, ["thirty", "tees", "तीस", "ముప్పై"]],
  [40, ["forty", "chalis", "चालीस", "నలభై"]], [50, ["fifty", "pachas", "पचास", "యాభై"]],
  [60, ["sixty", "saath", "साठ", "aravai", "అరవై"]], [70, ["seventy", "sattar", "सत्तर", "debbai", "డెబ్బై"]],
  [80, ["eighty", "assi", "अस्सी", "enabhai", "ఎనభై"]], [90, ["ninety", "nabbe", "नब्बे", "tombhai", "తొంభై"]],
];
/** Age from "67", "నా వయస్సు ౬౫" or a tens word like "అరవై". null when unclear or not a plausible age. */
// ponytail: tens words only; speech recognisers usually write ages as digits anyway.
export function parseAge(text: string): number | null {
  const d = digitsOnly(text);
  if (d) {
    const n = Number(d);
    return n >= 1 && n <= 120 ? n : null;
  }
  return TENS.find(([, list]) => hasWord(text, list))?.[0] ?? null;
}

const FEMALE = ["woman", "women", "female", "lady", "girl", "mahila", "aurat", "stree", "aada",
  "महिला", "औरत", "स्त्री", "लड़की", "మహిళ", "ఆడ", "ఆడది", "స్త్రీ", "అమ్మాయి"];
const MALE = ["man", "men", "male", "boy", "purush", "aadmi", "maga",
  "पुरुष", "आदमी", "लड़का", "మగ", "మగవాడు", "పురుషుడు", "అబ్బాయి"];
export function parseGender(text: string): "female" | "male" | null {
  if (hasWord(text, FEMALE)) return "female"; // first, so "woman" never reads as "man"
  if (hasWord(text, MALE)) return "male";
  return null;
}

const OCCUPATIONS: ["student" | "farmer" | "homemaker" | "worker", string[]][] = [
  ["student", ["student", "studying", "study", "college", "school", "vidyarthi", "chhatra", "chaduv",
    "छात्र", "छात्रा", "विद्यार्थी", "पढ़ाई", "पढ़ता", "पढ़ती", "విద్యార్థి", "విద్యార్థిని", "చదువు", "కాలేజీ", "స్కూల్"]],
  ["farmer", ["farmer", "farming", "farm", "agriculture", "kisan", "kisaan", "raitu", "rythu", "raithu",
    "किसान", "खेती", "రైతు", "వ్యవసాయం", "కిసాన్"]],
  ["homemaker", ["homemaker", "housewife", "gruhini", "grihini", "गृहिणी", "గృహిణి"]],
  ["worker", ["worker", "labour", "labor", "labourer", "daily", "coolie", "kooli", "mazdoor", "job",
    "मजदूर", "मज़दूर", "नौकरी", "కూలీ", "ఉద్యోగం"]],
];
export function parseOccupation(text: string): "student" | "farmer" | "homemaker" | "worker" | null {
  return OCCUPATIONS.find(([, list]) => hasWord(text, list))?.[0] ?? null;
}

/** "2026-12-12" -> "12 Dec 2026" in the user's language. */
export function formatDate(iso: string, lang: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(`${lang}-IN`, { day: "numeric", month: "short", year: "numeric" });
}
