// On-device text helpers for voice mode and the form draft. Nothing here leaves the phone.

// Devanagari, Tamil, Telugu, Kannada and Malayalam share the layout inherited from ISCII,
// so one table keyed by the offset inside the block transliterates all of them.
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

const BLOCKS = [0x0900, 0x0b80, 0x0c00, 0x0c80, 0x0d00];
function blockOf(code: number): number | null {
  return BLOCKS.find((b) => code >= b && code < b + 0x80) ?? null;
}
// Malayalam chillus: a consonant with no vowel (ൻ is ന്).
const CHILLU: Record<string, string> = { "ൺ": "ണ്", "ൻ": "ന്", "ർ": "ര്", "ൽ": "ല്", "ൾ": "ള്", "ൿ": "ക്" };
const unchillu = (t: string) => t.replace(/[ൺൻർൽൾൿ]/g, (c) => CHILLU[c]);

/** "లక్ష్మి దేవి" -> "Lakshmi Devi", "रमेश कुमार" -> "Ramesh Kumar", "முருகன்" -> "Murukan". For names and places only. */
// ponytail: simple phonetic rules (no Hindi medial schwa deletion); the UI asks users to check spelling.
export function transliterate(text: string): string {
  let out = "";
  let pendingA = false; // a consonant was written and its inherent "a" is not yet decided
  let devanagari = false;
  const flush = () => {
    if (pendingA) out += "a";
    pendingA = false;
  };
  for (const ch of unchillu(text.normalize("NFC").replace(/[\u200c\u200d]/g, ""))) {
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

/** Indian-script digits (Devanagari, Tamil, Telugu, Kannada, Malayalam) to ASCII, then keep digits only. */
export function digitsOnly(text: string): string {
  return text
    .replace(/[०-९௦-௯౦-౯೦-೯൦-൯]/g, (d) => {
      const code = d.codePointAt(0)!;
      return String(code - blockOf(code)! - 0x66);
    })
    .replace(/\D/g, "");
}

const YES = ["yes", "yeah", "yep", "yup", "sure", "ok", "okay", "correct", "right", "haan", "ha", "avunu", "sare",
  "అవును", "అవునండి", "ఔను", "సరే", "సరేనండి", "హా", "హాం", "అవ్వు", "हाँ", "हां", "हा", "जी", "ठीक", "सही", "बिल्कुल",
  "ஆமா", "ஆம்", "சரி", "ಹೌದು", "ಹೂಂ", "ಸರಿ", "हो", "होय", "അതെ", "ശരി", "ഉവ്വ്",
  // "there is" / "I am" are how people often say yes to "Are you pregnant?" or "Is your income low?"
  "ఉంది", "ఉన్నాను", "ఉన్నారు", "இருக்கு", "இருக்கேன்", "ಇದೆ", "ಹೌದ", "ഉണ്ട്"];
const NO = ["no", "nope", "wrong", "not", "nahi", "nahin", "kaadu", "kadu", "vaddu", "ledu",
  "కాదు", "కాదండి", "వద్దు", "లేదు", "లేద", "లేను", "తప్పు", "नहीं", "नही", "ना", "गलत", "मत",
  "illa", "இல்லை", "இல்ல", "வேண்டாம்", "தப்பு", "ಇಲ್ಲ", "ಬೇಡ", "ತಪ್ಪು", "नाही", "नको", "चूक", "ഇല്ല", "വേണ്ട", "തെറ്റ്", "അല്ല"];

/** Classify a short spoken reply. "no" wins over "yes" ("haan nahi" means no). */
export function classifyYesNo(text: string): "yes" | "no" | null {
  if (hasWord(text, NO)) return "no";
  if (hasWord(text, YES)) return "yes";
  return null;
}

// --- Eligibility finder: short spoken answers ---------------------------------------------

const norm = (t: string) => unchillu(t.toLowerCase().normalize("NFC").replace(/[\u200c\u200d]/g, ""));
// A final virama is dropped so a word works as a stem: மகள் matches மகளுக்கு.
const stem = (t: string) => norm(t).replace(/[\u094d\u0bcd\u0c4d\u0ccd\u0d4d]$/, "");
const words = (text: string) => norm(text).split(/[\s,.!?।'"]+/).filter(Boolean);
/** Whole-word match, or a prefix match for words of 3+ letters (Indian languages add suffixes). */
function hasWord(text: string, list: string[]): boolean {
  return words(text).some((w) => list.some((x) => {
    const k = stem(x);
    return stem(w) === k || (k.length >= 3 && w.startsWith(k));
  }));
}

const SKIP = ["skip", "know", "unsure", "pata", "maloom", "malum", "maalum", "teliyadu", "teledu", "teliyad",
  "पता", "मालूम", "తెలియదు", "తెలీదు", "తెలియద", "தெரியாது", "தெரியல", "ಗೊತ್ತಿಲ್ಲ", "माहीत", "माहिती", "അറിയില്ല", "അറിയ"];
/** "I don't know" / "skip". Checked before yes or no, because "पता नहीं" contains "नहीं". */
export function isSkip(text: string): boolean {
  return hasWord(text, SKIP);
}

const TENS: [number, string[]][] = [
  [20, ["twenty", "bees", "बीस", "ఇరవై", "இருபது", "ಇಪ್ಪತ್ತು", "वीस", "ഇരുപത്"]], [30, ["thirty", "tees", "तीस", "ముప్పై", "முப்பது", "ಮೂವತ್ತು", "മുപ്പത്"]],
  [40, ["forty", "chalis", "चालीस", "నలభై", "நாற்பது", "ನಲವತ್ತು", "चाळीस", "നാൽപത്"]], [50, ["fifty", "pachas", "पचास", "యాభై", "ஐம்பது", "ಐವತ್ತು", "पन्नास", "അമ്പത്"]],
  [60, ["sixty", "saath", "साठ", "aravai", "అరవై", "அறுபது", "ಅರವತ್ತು", "അറുപത്"]], [70, ["seventy", "sattar", "सत्तर", "debbai", "డెబ్బై", "எழுபது", "ಎಪ್ಪತ್ತು", "എഴുപത്"]],
  [80, ["eighty", "assi", "अस्सी", "enabhai", "ఎనభై", "எண்பது", "ಎಂಬತ್ತು", "ऐंशी", "എൺപത്"]], [90, ["ninety", "nabbe", "नब्बे", "tombhai", "తొంభై", "தொண்ணூறு", "ತೊಂಬತ್ತು", "नव्वद", "തൊണ്ണൂറ്"]],
];
/** Age from "67", "నా వయస్సు ౬౫" or a tens word like "అరవై". null when unclear or not a plausible age. */
// ponytail: tens words only; speech recognisers usually write ages as digits anyway.
export function parseAge(text: string): number | null {
  const d = digitsOnly(text);
  if (d) {
    const n = Number(d);
    return n >= 1 && n <= 120 ? n : null;
  }
  const tens = TENS.find(([, list]) => hasWord(text, list))?.[0];
  if (tens === undefined) return null;
  // "అరవై ఐదు" / "sixty five" = 65. (Hindi, Tamil, Kannada and Malayalam say ages as one fused word; digits cover those.)
  const rest = words(text).filter((w) => !TENS.some(([, list]) => hasWord(w, list))).join(" "); // "sixty" starts with "six"
  return tens + (UNITS.find(([, list]) => hasWord(rest, list))?.[0] ?? 0);
}
const UNITS: [number, string[]][] = [
  [1, ["one", "ఒకటి"]], [2, ["two", "రెండు"]], [3, ["three", "మూడు"]], [4, ["four", "నాలుగు"]], [5, ["five", "ఐదు"]],
  [6, ["six", "ఆరు"]], [7, ["seven", "ఏడు"]], [8, ["eight", "ఎనిమిది"]], [9, ["nine", "తొమ్మిది"]],
];

const FEMALE = ["woman", "women", "female", "lady", "girl", "mahila", "aurat", "stree", "aada",
  "महिला", "औरत", "स्त्री", "लड़की", "మహిళ", "ఆడ", "ఆడది", "స్త్రీ", "అమ్మాయి",
  "பெண்", "ಮಹಿಳೆ", "ಹೆಣ್ಣು", "ಹೆಂಗಸು", "बाई", "സ്ത്രീ", "പെൺ"];
const MALE = ["man", "men", "male", "boy", "purush", "aadmi", "maga",
  "पुरुष", "आदमी", "लड़का", "మగ", "మగవాడు", "పురుషుడు", "అబ్బాయి",
  "ஆண்", "ಪುರುಷ", "ಗಂಡು", "माणूस", "പുരുഷൻ", "ആൺ"];
export function parseGender(text: string): "female" | "male" | null {
  if (hasWord(text, FEMALE)) return "female"; // first, so "woman" never reads as "man"
  if (hasWord(text, MALE)) return "male";
  return null;
}

const OCCUPATIONS: ["student" | "farmer" | "homemaker" | "worker", string[]][] = [
  ["student", ["student", "studying", "study", "college", "school", "vidyarthi", "chhatra", "chaduv",
    "छात्र", "छात्रा", "विद्यार्थी", "पढ़ाई", "पढ़ता", "पढ़ती", "విద్యార్థి", "విద్యార్థిని", "చదువు", "కాలేజీ", "స్కూల్",
    "மாணவர்", "மாணவி", "படிக்கிற", "கல்லூரி", "பள்ளி", "ವಿದ್ಯಾರ್ಥಿ", "ಓದುತ್ತಿ", "ಕಾಲೇಜು", "ಶಾಲೆ",
    "शिकत", "कॉलेज", "शाळा", "വിദ്യാർഥി", "വിദ്യാർത്ഥി", "പഠിക്ക", "കോളേജ്", "സ്കൂൾ"]],
  ["farmer", ["farmer", "farming", "farm", "agriculture", "kisan", "kisaan", "raitu", "rythu", "raithu",
    "किसान", "खेती", "రైతు", "వ్యవసాయం", "కిసాన్",
    "விவசாய", "ರೈತ", "ಕೃಷಿ", "शेतकरी", "शेती", "കർഷക", "കൃഷി"]],
  // Housework before paid work: "ಮನೆ ಕೆಲಸ" (house work) must not read as a job because of "ಕೆಲಸ" (work).
  ["homemaker", ["homemaker", "housewife", "house", "home", "gruhini", "grihini", "गृहिणी", "गृहणी", "घर", "घरेलू", "घरकाम",
    "గృహిణి", "ఇంటి", "ఇంట్లో", "இல்லத்தரசி", "வீட்டு", "வீட்டில்", "ಗೃಹಿಣಿ", "ಮನೆ", "വീട്ടമ്മ", "വീട്ടു", "വീട്ടിൽ"]],
  ["worker", ["worker", "labour", "labor", "labourer", "daily", "coolie", "kooli", "mazdoor", "job",
    "मजदूर", "मज़दूर", "नौकरी", "दिहाड़ी", "కూలీ", "కూలి", "ఉద్యోగ",
    "கூலி", "வேலை", "ಕೂಲಿ", "ಕೆಲಸ", "मजुरी", "मजूर", "കൂലി", "ജോലി"]],
];
// The "Other work" button, said aloud.
const OTHER_WORK = ["other", "something", "else", "anya", "dusra", "ithara", "vere", "अन्य", "दूसरा", "दूसरी", "और", "ఇతర", "వేరే",
  "மற்ற", "வேறு", "ಬೇರೆ", "ಇತರ", "इतर", "दुसरे", "दुसरा", "മറ്റ്", "വേറെ"];
export function parseOccupation(text: string): "student" | "farmer" | "homemaker" | "worker" | "other" | null {
  return OCCUPATIONS.find(([, list]) => hasWord(text, list))?.[0] ?? (hasWord(text, OTHER_WORK) ? "other" : null);
}

/** "2026-12-12" -> "12 Dec 2026" in the user's language. */
export function formatDate(iso: string, lang: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(`${lang}-IN`, { day: "numeric", month: "short", year: "numeric" });
}

// --- Family mode: who the check is for ------------------------------------------------

export type Relation = "me" | "mother" | "father" | "wife" | "husband" | "son" | "daughter" | "other";
// Order matters: daughter before mother (అమ్మాయి starts with అమ్మ), son before me.
const RELATIONS: [Relation, string[]][] = [
  ["daughter", ["daughter", "kuthuru", "ammayi", "beti", "बेटी", "కూతురు", "అమ్మాయి", "மகள்", "ಮಗಳು", "मुलगी", "മകൾ"]],
  ["son", ["son", "koduku", "beta", "बेटा", "కొడుకు", "అబ్బాయి", "மகன்", "ಮಗ", "मुलगा", "മകൻ"]],
  ["mother", ["mother", "mom", "amma", "maa", "mummy", "mata", "माँ", "मां", "मम्मी", "माता", "అమ్మ", "తల్లి", "அம்மா", "தாய்", "ಅಮ್ಮ", "ತಾಯಿ", "आई", "आईला", "आईसाठी", "അമ്മ"]],
  ["father", ["father", "dad", "nanna", "papa", "pita", "पिता", "पापा", "पिताजी", "నాన్న", "తండ్రి", "அப்பா", "தந்தை", "ಅಪ್ಪ", "ತಂದೆ", "वडील", "बाबा", "അച്ഛൻ"]],
  ["wife", ["wife", "bharya", "patni", "पत्नी", "భార్య", "மனைவி", "ಹೆಂಡತಿ", "बायको", "ഭാര്യ"]],
  ["husband", ["husband", "bharta", "pati", "पति", "భర్త", "கணவர்", "கணவன்", "ಗಂಡ", "पती", "नवरा", "ഭർത്താവ്"]],
  ["me", ["me", "myself", "self", "mine", "nenu", "nene", "naaku", "main", "मैं", "मुझे", "मेरे", "मेरा", "खुद", "నేను", "నేనే", "నాకు", "నా", "நான்", "எனக்கு", "ನಾನು", "ನನಗೆ", "मी", "मला", "स्वतः", "ഞാൻ", "എനിക്ക്"]],
];
export function parseRelation(text: string): Relation | null {
  return RELATIONS.find(([, list]) => hasWord(text, list))?.[0] ?? null;
}
/** Mother, wife and daughter are women; father, husband and son are men. Saves a question. */
export function genderOf(rel: Relation): "female" | "male" | undefined {
  if (rel === "mother" || rel === "wife" || rel === "daughter") return "female";
  if (rel === "father" || rel === "husband" || rel === "son") return "male";
  return undefined;
}

/** Helper mode: per-day counts kept on the phone. Service ids and language codes only, never names or questions. */
export type DayLog = { n: number; services: Record<string, number>; langs: Record<string, number>; notCovered: number };
export type HelperLog = Record<string, DayLog>; // keyed by local YYYY-MM-DD

const isCounts = (v: unknown): v is Record<string, number> =>
  !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => Number.isInteger(x) && x >= 0);

/** Parses the stored log; a malformed day is dropped, a malformed log reads as empty. */
export function readLog(raw: string | null): HelperLog {
  try {
    const v = JSON.parse(raw ?? "");
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter(([day, d]) => {
      const x = d as DayLog;
      return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isInteger(x?.n) && x.n >= 0 && Number.isInteger(x.notCovered)
        && isCounts(x.services) && isCounts(x.langs);
    })) as HelperLog;
  } catch {
    return {};
  }
}

/** Adds one person to `day`. Keeps the last 14 days. */
export function addVisit(log: HelperLog, day: string, visit: { services: string[]; lang: string; notCovered: boolean }): HelperLog {
  const d = log[day] ?? { n: 0, services: {}, langs: {}, notCovered: 0 };
  const services = { ...d.services };
  for (const id of new Set(visit.services)) services[id] = (services[id] ?? 0) + 1;
  const next: DayLog = { n: d.n + 1, services, langs: { ...d.langs, [visit.lang]: (d.langs[visit.lang] ?? 0) + 1 }, notCovered: d.notCovered + (visit.notCovered ? 1 : 0) };
  const kept = Object.keys(log).filter((k) => k !== day).sort().slice(-13);
  return { ...Object.fromEntries(kept.map((k) => [k, log[k]])), [day]: next };
}

/** The 7 days ending on `day`, oldest first, with 0 for days nobody was helped. */
export function lastWeek(log: HelperLog, day: string): { day: string; n: number }[] {
  const end = new Date(`${day}T12:00:00`);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(end);
    d.setDate(end.getDate() - 6 + i);
    const key = d.toLocaleDateString("en-CA");
    return { day: key, n: log[key]?.n ?? 0 };
  });
}

/** Lowercase words of 3+ letters, any script. */
const wordsOf = (t: string) => t.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w.length >= 3);
/** The option sharing the most words with what was heard (a word counts if one starts with the other's first 4 letters). */
export function bestMatch(heard: string, options: { id: string; text: string[] }[]): string | null {
  const said = wordsOf(heard);
  const near = (a: string, b: string) => a.startsWith(b.slice(0, 4)) || b.startsWith(a.slice(0, 4));
  let best: string | null = null;
  let top = 0;
  for (const o of options) {
    const n = wordsOf(o.text.join(" ")).filter((w) => said.some((s) => near(s, w))).length;
    if (n > top) [best, top] = [o.id, n];
  }
  return best;
}
