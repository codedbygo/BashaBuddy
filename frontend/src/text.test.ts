// Run with: npm test   (Node's built-in test runner; no extra dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyYesNo, digitsOnly, genderOf, isSkip, lastWeek, parseAge, parseGender, parseOccupation, parseRelation, readLog, addVisit, transliterate } from "./text.ts";

test("transliterates Telugu names and places", () => {
  assert.equal(transliterate("లక్ష్మి దేవి"), "Lakshmi Devi");
  assert.equal(transliterate("శ్రీనివాస్"), "Srinivas");
  assert.equal(transliterate("సీత"), "Sita");
  assert.equal(transliterate("వరంగల్"), "Varangal");
  assert.equal(transliterate("కృష్ణ"), "Krishna");
});

test("transliterates Hindi names with final schwa dropped", () => {
  assert.equal(transliterate("रमेश कुमार"), "Ramesh Kumar");
  assert.equal(transliterate("राम"), "Ram");
  assert.equal(transliterate("सुनीता"), "Sunita");
});

test("leaves English text alone apart from capitalisation", () => {
  assert.equal(transliterate("ravi teja"), "Ravi Teja");
});

test("extracts digits from Indic and ASCII numerals", () => {
  assert.equal(digitsOnly("९८७६५ ४३२१०"), "9876543210");
  assert.equal(digitsOnly("౯౮౭ 65"), "98765");
  assert.equal(digitsOnly("98765 43210"), "9876543210");
});

test("classifies spoken yes and no in three languages", () => {
  for (const y of ["అవును", "అవునండి", "సరే", "हाँ जी", "हां", "yes", "Okay.", "avunu"]) assert.equal(classifyYesNo(y), "yes", y);
  for (const n of ["కాదు", "వద్దు", "नहीं", "no", "Nope", "हाँ नहीं"]) assert.equal(classifyYesNo(n), "no", n);
  assert.equal(classifyYesNo("నాకు స్కాలర్‌షిప్ కావాలి"), null);
  assert.equal(classifyYesNo("नाम क्या है"), null); // "ना" must be a whole word
});

test("parses a spoken age from digits or tens words", () => {
  assert.equal(parseAge("67"), 67);
  assert.equal(parseAge("నా వయస్సు ౬౫"), 65);
  assert.equal(parseAge("मेरी उम्र 70 साल है"), 70);
  assert.equal(parseAge("అరవై"), 60);
  assert.equal(parseAge("साठ"), 60);
  assert.equal(parseAge("sixty"), 60);
  assert.equal(parseAge("500"), null);
  assert.equal(parseAge("తెలియదు"), null);
});

test("parses gender, checking woman before man", () => {
  for (const f of ["woman", "female", "మహిళ", "ఆడ", "महिला", "औरत", "mahila"]) assert.equal(parseGender(f), "female", f);
  for (const m of ["man", "male", "మగ", "పురుషుడు", "पुरुष", "आदमी"]) assert.equal(parseGender(m), "male", m);
  assert.equal(parseGender("హలో"), null);
});

test("parses occupation in three languages and code-mixed", () => {
  assert.equal(parseOccupation("I am a farmer"), "farmer");
  assert.equal(parseOccupation("రైతు"), "farmer");
  assert.equal(parseOccupation("raitu"), "farmer");
  assert.equal(parseOccupation("मैं किसान हूँ"), "farmer");
  assert.equal(parseOccupation("విద్యార్థి"), "student");
  assert.equal(parseOccupation("college lo chaduvutunna"), "student");
  assert.equal(parseOccupation("गृहिणी"), "homemaker");
  assert.equal(parseOccupation("కూలీ పని"), "worker");
  assert.equal(parseOccupation("मजदूर"), "worker");
  assert.equal(parseOccupation("హలో"), null);
});

test("recognises 'I don't know' before yes or no", () => {
  for (const s of ["I don't know", "skip", "తెలియదు", "पता नहीं", "pata nahi", "malum nahi"]) assert.equal(isSkip(s), true, s);
  assert.equal(isSkip("नहीं"), false);
  assert.equal(isSkip("అవును"), false);
});

test("parses who the check is for, daughter before mother", () => {
  assert.equal(parseRelation("అమ్మ కోసం"), "mother");
  assert.equal(parseRelation("మా అమ్మాయి"), "daughter"); // అమ్మాయి starts with అమ్మ but means daughter
  assert.equal(parseRelation("my father"), "father");
  assert.equal(parseRelation("मेरी बेटी"), "daughter");
  assert.equal(parseRelation("बेटा"), "son");
  assert.equal(parseRelation("పత్నీ"), null);
  assert.equal(parseRelation("भार्या"), null);
  assert.equal(parseRelation("मेरी पत्नी"), "wife");
  assert.equal(parseRelation("నేనే"), "me");
  assert.equal(parseRelation("for myself"), "me");
  assert.equal(parseRelation("nanna"), "father");
  assert.equal(genderOf("mother"), "female");
  assert.equal(genderOf("son"), "male");
  assert.equal(genderOf("me"), undefined);
});

test("logs helper visits as counts per day and keeps two weeks", () => {
  assert.deepEqual(readLog(null), {});
  assert.deepEqual(readLog("not json"), {});
  assert.deepEqual(readLog('{"2026-12-12":{"n":"x"}}'), {});
  let log = addVisit({}, "2026-12-12", { services: ["ration-card", "ration-card", "pension"], lang: "ta", notCovered: false });
  log = addVisit(log, "2026-12-12", { services: [], lang: "te", notCovered: true });
  assert.deepEqual(log["2026-12-12"], { n: 2, services: { "ration-card": 1, pension: 1 }, langs: { ta: 1, te: 1 }, notCovered: 1 });
  assert.deepEqual(readLog(JSON.stringify(log)), log);
  for (let d = 1; d <= 20; d++) log = addVisit(log, `2026-11-${String(d).padStart(2, "0")}`, { services: [], lang: "en", notCovered: false });
  assert.equal(Object.keys(log).length, 14);
  assert.ok("2026-12-12" in log);
  const week = lastWeek(log, "2026-12-12");
  assert.equal(week.length, 7);
  assert.deepEqual(week.at(-1), { day: "2026-12-12", n: 2 });
  assert.equal(week[0].day, "2026-12-06");
});

test("handles Tamil, Kannada, Marathi and Malayalam answers", () => {
  assert.equal(transliterate("முருகன்"), "Murukan");
  assert.equal(transliterate("ರಮೇಶ"), "Ramesha");
  assert.equal(transliterate("ലക്ഷ്മി"), "Lakshmi");
  assert.equal(transliterate("രാമൻ"), "Raman");
  assert.equal(digitsOnly("௬௫ ೬೫ ൬൫"), "656565");
  for (const yes of ["ஆமா", "ಹೌದು", "होय", "അതെ"]) assert.equal(classifyYesNo(yes), "yes", yes);
  for (const no of ["இல்லை", "ಇಲ್ಲ", "नाही", "ഇല്ല"]) assert.equal(classifyYesNo(no), "no", no);
  for (const skip of ["தெரியாது", "ಗೊತ್ತಿಲ್ಲ", "माहीत नाही", "അറിയില്ല"]) assert.ok(isSkip(skip), skip);
  assert.equal(parseAge("அறுபது"), 60);
  assert.equal(parseAge("ಎಪ್ಪತ್ತು"), 70);
  assert.equal(parseGender("பெண்"), "female");
  assert.equal(parseGender("പുരുഷൻ"), "male");
  assert.equal(parseOccupation("நான் விவசாயி"), "farmer");
  assert.equal(parseOccupation("मी शेतकरी आहे"), "farmer");
  assert.equal(parseOccupation("ವಿದ್ಯಾರ್ಥಿ"), "student");
  assert.equal(parseRelation("என் மகளுக்கு"), "daughter");
  assert.equal(parseRelation("ಅಮ್ಮ"), "mother");
  assert.equal(parseRelation("आईसाठी"), "mother");
  assert.equal(parseRelation("ഭർത്താവ്"), "husband");
});

test("finder understands common spoken answers", () => {
  assert.equal(parseOccupation("నేను కూలి పని చేస్తాను"), "worker"); // short-vowel spelling the recogniser writes
  assert.equal(parseOccupation("ఇంటి పని"), "homemaker");
  assert.equal(parseOccupation("ಮನೆ ಕೆಲಸ"), "homemaker"); // house work, not a job
  assert.equal(parseOccupation("गृहणी"), "homemaker");
  assert.equal(parseOccupation("ఇతర పని"), "other"); // the "Other work" button, said aloud
  assert.equal(classifyYesNo("లేదండి"), "no");
  assert.equal(classifyYesNo("ഉണ്ട്"), "yes");
  assert.equal(parseRelation("నాకు"), "me");
  assert.equal(parseRelation("మా అమ్మకు"), "mother");
  assert.equal(parseAge("అరవై ఐదు"), 65);
  assert.equal(parseAge("my age is sixty five"), 65);
  assert.equal(parseAge("sixty"), 60);
});

test("official form understands spoken answers", async () => {
  const { PMUY_KYC, parseFieldValue } = await import("./forms.ts");
  const f = (k: string) => PMUY_KYC.fields.find((x) => x.key === k)!;
  assert.equal(parseFieldValue(f("dob"), "15 August 1990"), "15081990");
  assert.equal(parseFieldValue(f("dob"), "15/8/1990"), "15081990");
  assert.equal(parseFieldValue(f("dob"), "sometime"), "");
  assert.equal(parseFieldValue(f("mobile"), "98480 22338 please"), "9848022338");
  assert.equal(parseFieldValue(f("first"), "లక్ష్మి"), "LAKSHMI");
  assert.equal(parseFieldValue(f("caste"), "ఎస్సీ"), "sc");
  assert.equal(parseFieldValue(f("caste"), "OBC"), "others");
  assert.equal(parseFieldValue(f("connection"), "14.2 kg"), "14");
  assert.equal(parseFieldValue(f("connection"), "5 kg double"), "5x2");
  assert.equal(parseFieldValue(f("connection"), "చిన్న ఒకటి"), "5");
  const gender = { ...f("first"), key: "g", label: { ...f("first").label, en: "Gender" } };
  assert.equal(parseFieldValue(gender, "పురుషుడు"), "MALE");
  assert.equal(parseFieldValue(gender, "महिला"), "FEMALE");
  assert.equal(parseFieldValue(f("first"), "పురుషుడు"), "PURUSHUDU"); // a name box keeps the spoken word
});

test("home categories understand a spoken choice", async () => {
  const { bestMatch } = await import("./text.ts");
  const cats = { students: ["విద్యార్థులు", "छात्र", "Students"], ration: ["రేషన్, గ్యాస్", "राशन और गैस", "Ration & gas"], pension: ["పింఛను", "पेंशन", "Pension"], certificates: ["ధృవీకరణ పత్రాలు", "प्रमाण पत्र", "Certificates"] };
  const opts = (_l: string) => Object.entries(cats).map(([id, text]) => ({ id, text }));
  assert.equal(bestMatch("రేషన్", opts("te")), "ration");
  assert.equal(bestMatch("నేను విద్యార్థిని", opts("te")), "students");
  assert.equal(bestMatch("पेंशन चाहिए", opts("hi")), "pension");
  assert.equal(bestMatch("income certificate kaise banaye", opts("hi")), "certificates");
  assert.equal(bestMatch("hello", opts("te")), null); // not a category: asked as a question instead
});
