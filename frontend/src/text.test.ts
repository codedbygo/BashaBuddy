// Run with: npm test   (Node's built-in test runner; no extra dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyYesNo, digitsOnly, isSkip, parseAge, parseGender, parseOccupation, transliterate } from "./text.ts";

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
