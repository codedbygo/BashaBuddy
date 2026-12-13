import { useEffect, useRef, useState } from "react";
import { Baby, ClipboardCheck, Ear, FileSearch, FileText, GraduationCap, HandHeart, IdCard, ShieldCheck, ShoppingBasket, Sparkles, Sprout, Square, Volume2, type LucideIcon } from "lucide-react";
import { api } from "./api";
import type { Lang } from "./i18n";
import { listenOnce, speakAsync, stopSpeaking, type VoiceMode } from "./voice";
import { bestMatch } from "./text";

// Machine-drafted translations for ta, kn, mr, ml; review with a native speaker before real use.
type L = Record<Lang, string>;
type Category = { key: string; icon: LucideIcon; tone?: string; label: L; schemes: string[]; ask: Record<Lang, string[]> };

/** Verified services come first (facts from our data); `ask` are other questions answered by the AI and marked unverified. */
export const CATEGORIES: Category[] = [
  {
    key: "students", tone: "bg-sky-100 text-sky-700", icon: GraduationCap,
    label: { en: "Students", hi: "छात्र", te: "విద్యార్థులు", ta: "மாணவர்கள்", kn: "ವಿದ್ಯಾರ್ಥಿಗಳು", mr: "विद्यार्थी", ml: "വിദ്യാർത്ഥികൾ" },
    schemes: ["national-scholarship", "income-certificate", "caste-certificate", "residence-certificate"],
    ask: {
      en: ["What documents do I need for EAMCET?", "How do I get a student bus pass?"],
      hi: ["NEET के लिए कौन से दस्तावेज़ चाहिए?", "छात्र बस पास कैसे बनवाएँ?"],
      te: ["ఎంసెట్‌కి ఏ పత్రాలు కావాలి?", "విద్యార్థి బస్ పాస్ ఎలా పొందాలి?"],
      ta: ["TNEA பொறியியல் சேர்க்கைக்கு என்ன ஆவணங்கள் வேண்டும்?", "மாணவர் பஸ் பாஸ் எப்படிப் பெறுவது?"],
      kn: ["KCET ಗೆ ಯಾವ ದಾಖಲೆಗಳು ಬೇಕು?", "ವಿದ್ಯಾರ್ಥಿ ಬಸ್ ಪಾಸ್ ಹೇಗೆ ಪಡೆಯುವುದು?"],
      mr: ["MHT CET साठी कोणती कागदपत्रे लागतात?", "विद्यार्थी बस पास कसा मिळवायचा?"],
      ml: ["KEAM-ന് എന്തൊക്കെ രേഖകൾ വേണം?", "വിദ്യാർത്ഥി ബസ് കൺസഷൻ എങ്ങനെ കിട്ടും?"],
    },
  },
  {
    key: "ration", tone: "bg-amber-100 text-amber-700", icon: ShoppingBasket,
    label: { en: "Ration & gas", hi: "राशन और गैस", te: "రేషన్, గ్యాస్", ta: "ரேஷன், எரிவாயு", kn: "ಪಡಿತರ, ಗ್ಯಾಸ್", mr: "रेशन व गॅस", ml: "റേഷൻ, ഗ്യാസ്" },
    schemes: ["ration-card", "pm-ujjwala"],
    ask: { en: [], hi: [], te: [], ta: [], kn: [], mr: [], ml: [] },
  },
  {
    key: "pension", tone: "bg-rose-100 text-rose-700", icon: HandHeart,
    label: { en: "Pension", hi: "पेंशन", te: "పింఛను", ta: "ஓய்வூதியம்", kn: "ಪಿಂಚಣಿ", mr: "पेन्शन", ml: "പെൻഷൻ" },
    schemes: ["old-age-pension"],
    ask: {
      en: ["How do I get a disability certificate?", "How do I get a senior citizen card?"],
      hi: ["विकलांगता प्रमाण पत्र कैसे बनवाएँ?", "वरिष्ठ नागरिक कार्ड कैसे बनवाएँ?"],
      te: ["వికలాంగ ధృవీకరణ పత్రం ఎలా పొందాలి?", "సీనియర్ సిటిజన్ కార్డు ఎలా పొందాలి?"],
      ta: ["மாற்றுத்திறனாளி சான்றிதழ் எப்படிப் பெறுவது?", "மூத்த குடிமக்கள் அட்டை எப்படிப் பெறுவது?"],
      kn: ["ಅಂಗವಿಕಲತೆ ಪ್ರಮಾಣಪತ್ರ ಹೇಗೆ ಪಡೆಯುವುದು?", "ಹಿರಿಯ ನಾಗರಿಕರ ಗುರುತಿನ ಚೀಟಿ ಹೇಗೆ ಪಡೆಯುವುದು?"],
      mr: ["अपंगत्व प्रमाणपत्र कसे मिळवायचे?", "ज्येष्ठ नागरिक ओळखपत्र कसे मिळवायचे?"],
      ml: ["ഭിന്നശേഷി സർട്ടിഫിക്കറ്റ് എങ്ങനെ കിട്ടും?", "മുതിർന്ന പൗര കാർഡ് എങ്ങനെ കിട്ടും?"],
    },
  },
  {
    key: "farmers", tone: "bg-lime-100 text-lime-700", icon: Sprout,
    label: { en: "Farmers", hi: "किसान", te: "రైతులు", ta: "விவசாயிகள்", kn: "ರೈತರು", mr: "शेतकरी", ml: "കർഷകർ" },
    schemes: ["pm-kisan"],
    ask: {
      en: ["How do I apply for crop insurance?", "How do I get a Kisan Credit Card?"],
      hi: ["फसल बीमा के लिए आवेदन कैसे करें?", "किसान क्रेडिट कार्ड कैसे बनवाएँ?"],
      te: ["పంట బీమాకు ఎలా దరఖాస్తు చేయాలి?", "కిసాన్ క్రెడిట్ కార్డు ఎలా పొందాలి?"],
      ta: ["பயிர்க் காப்பீட்டுக்கு எப்படி விண்ணப்பிப்பது?", "கிசான் கடன் அட்டை எப்படிப் பெறுவது?"],
      kn: ["ಬೆಳೆ ವಿಮೆಗೆ ಹೇಗೆ ಅರ್ಜಿ ಸಲ್ಲಿಸುವುದು?", "ಕಿಸಾನ್ ಕ್ರೆಡಿಟ್ ಕಾರ್ಡ್ ಹೇಗೆ ಪಡೆಯುವುದು?"],
      mr: ["पीक विम्यासाठी अर्ज कसा करायचा?", "किसान क्रेडिट कार्ड कसे मिळवायचे?"],
      ml: ["വിള ഇൻഷുറൻസിന് എങ്ങനെ അപേക്ഷിക്കാം?", "കിസാൻ ക്രെഡിറ്റ് കാർഡ് എങ്ങനെ കിട്ടും?"],
    },
  },
  {
    key: "women", tone: "bg-fuchsia-100 text-fuchsia-700", icon: Baby,
    label: { en: "Women & children", hi: "महिलाएँ और बच्चे", te: "మహిళలు, పిల్లలు", ta: "பெண்கள், குழந்தைகள்", kn: "ಮಹಿಳೆಯರು, ಮಕ್ಕಳು", mr: "महिला व मुले", ml: "സ്ത്രീകൾ, കുട്ടികൾ" },
    schemes: ["pmmvy-maternity", "pm-ujjwala"],
    ask: {
      en: ["How do I open a Sukanya Samriddhi account for my daughter?"],
      hi: ["बेटी के लिए सुकन्या समृद्धि खाता कैसे खोलें?"],
      te: ["కూతురు కోసం సుకన్య సమృద్ధి ఖాతా ఎలా తెరవాలి?"],
      ta: ["மகளுக்கு செல்வமகள் சேமிப்புத் திட்டக் கணக்கு எப்படித் தொடங்குவது?"],
      kn: ["ಮಗಳಿಗಾಗಿ ಸುಕನ್ಯಾ ಸಮೃದ್ಧಿ ಖಾತೆ ಹೇಗೆ ತೆರೆಯುವುದು?"],
      mr: ["मुलीसाठी सुकन्या समृद्धी खाते कसे उघडायचे?"],
      ml: ["മകൾക്കായി സുകന്യ സമൃദ്ധി അക്കൗണ്ട് എങ്ങനെ തുറക്കാം?"],
    },
  },
  {
    key: "certificates", tone: "bg-indigo-100 text-indigo-700", icon: FileText,
    label: { en: "Certificates", hi: "प्रमाण पत्र", te: "ధృవీకరణ పత్రాలు", ta: "சான்றிதழ்கள்", kn: "ಪ್ರಮಾಣಪತ್ರಗಳು", mr: "दाखले", ml: "സർട്ടിഫിക്കറ്റുകൾ" },
    schemes: ["income-certificate", "caste-certificate", "residence-certificate"],
    ask: {
      en: ["How do I get a birth certificate?"],
      hi: ["जन्म प्रमाण पत्र कैसे बनवाएँ?"],
      te: ["జనన ధృవీకరణ పత్రం ఎలా పొందాలి?"],
      ta: ["பிறப்புச் சான்றிதழ் எப்படிப் பெறுவது?"],
      kn: ["ಜನನ ಪ್ರಮಾಣಪತ್ರ ಹೇಗೆ ಪಡೆಯುವುದು?"],
      mr: ["जन्म दाखला कसा मिळवायचा?"],
      ml: ["ജനന സർട്ടിഫിക്കറ്റ് എങ്ങനെ കിട്ടും?"],
    },
  },
  {
    key: "after", tone: "bg-teal-100 text-teal-700", icon: ClipboardCheck,
    label: { en: "After applying", hi: "आवेदन के बाद", te: "దరఖాస్తు తర్వాత", ta: "விண்ணப்பித்த பிறகு", kn: "ಅರ್ಜಿ ಸಲ್ಲಿಸಿದ ನಂತರ", mr: "अर्ज केल्यानंतर", ml: "അപേക്ഷിച്ച ശേഷം" },
    schemes: [],
    ask: {
      en: ["My application was rejected. What can I do?", "How do I file a grievance about a delayed certificate?"],
      hi: ["मेरा आवेदन खारिज हो गया। अब क्या करूँ?", "देरी से मिल रहे प्रमाण पत्र की शिकायत कैसे करूँ?"],
      te: ["నా దరఖాస్తు తిరస్కరించబడింది. ఇప్పుడు ఏం చేయాలి?", "ఆలస్యమైన సర్టిఫికెట్ గురించి ఫిర్యాదు ఎలా చేయాలి?"],
      ta: ["என் விண்ணப்பம் நிராகரிக்கப்பட்டது. இப்போது என்ன செய்வது?", "தாமதமான சான்றிதழ் பற்றி புகார் எப்படி அளிப்பது?"],
      kn: ["ನನ್ನ ಅರ್ಜಿ ತಿರಸ್ಕೃತವಾಗಿದೆ. ಈಗ ಏನು ಮಾಡಬೇಕು?", "ತಡವಾದ ಪ್ರಮಾಣಪತ್ರದ ಬಗ್ಗೆ ದೂರು ಹೇಗೆ ನೀಡುವುದು?"],
      mr: ["माझा अर्ज नाकारला गेला. आता काय करू?", "उशीर झालेल्या दाखल्याबद्दल तक्रार कशी करायची?"],
      ml: ["എന്റെ അപേക്ഷ നിരസിച്ചു. ഇനി എന്ത് ചെയ്യണം?", "വൈകിയ സർട്ടിഫിക്കറ്റിനെക്കുറിച്ച് പരാതി എങ്ങനെ നൽകാം?"],
    },
  },
  {
    key: "others", tone: "bg-orange-100 text-orange-700", icon: IdCard,
    label: { en: "ID cards & others", hi: "पहचान पत्र और अन्य", te: "గుర్తింపు కార్డులు, ఇతరాలు", ta: "அடையாள அட்டைகள், பிற", kn: "ಗುರುತಿನ ಚೀಟಿ, ಇತರೆ", mr: "ओळखपत्रे व इतर", ml: "തിരിച്ചറിയൽ കാർഡുകൾ, മറ്റുള്ളവ" },
    schemes: ["aadhaar-update"],
    ask: {
      en: ["How do I apply for a PAN card?", "How do I get a voter ID card?", "How do I apply for a passport?", "How do I get an Ayushman Bharat health card?"],
      hi: ["पैन कार्ड के लिए आवेदन कैसे करें?", "वोटर आईडी कार्ड कैसे बनवाएँ?", "पासपोर्ट के लिए आवेदन कैसे करें?", "आयुष्मान भारत कार्ड कैसे बनवाएँ?"],
      te: ["పాన్ కార్డుకు ఎలా దరఖాస్తు చేయాలి?", "ఓటర్ ఐడీ కార్డు ఎలా పొందాలి?", "పాస్‌పోర్ట్‌కు ఎలా దరఖాస్తు చేయాలి?", "ఆయుష్మాన్ భారత్ కార్డు ఎలా పొందాలి?"],
      ta: ["பான் கார்டுக்கு எப்படி விண்ணப்பிப்பது?", "வாக்காளர் அடையாள அட்டை எப்படிப் பெறுவது?", "பாஸ்போர்ட்டுக்கு எப்படி விண்ணப்பிப்பது?", "ஆயுஷ்மான் பாரத் அட்டை எப்படிப் பெறுவது?"],
      kn: ["ಪ್ಯಾನ್ ಕಾರ್ಡ್‌ಗೆ ಹೇಗೆ ಅರ್ಜಿ ಸಲ್ಲಿಸುವುದು?", "ಮತದಾರರ ಗುರುತಿನ ಚೀಟಿ ಹೇಗೆ ಪಡೆಯುವುದು?", "ಪಾಸ್‌ಪೋರ್ಟ್‌ಗೆ ಹೇಗೆ ಅರ್ಜಿ ಸಲ್ಲಿಸುವುದು?", "ಆಯುಷ್ಮಾನ್ ಭಾರತ್ ಕಾರ್ಡ್ ಹೇಗೆ ಪಡೆಯುವುದು?"],
      mr: ["पॅन कार्डसाठी अर्ज कसा करायचा?", "मतदार ओळखपत्र कसे मिळवायचे?", "पासपोर्टसाठी अर्ज कसा करायचा?", "आयुष्मान भारत कार्ड कसे मिळवायचे?"],
      ml: ["പാൻ കാർഡിന് എങ്ങനെ അപേക്ഷിക്കാം?", "വോട്ടർ ഐഡി കാർഡ് എങ്ങനെ കിട്ടും?", "പാസ്പോർട്ടിന് എങ്ങനെ അപേക്ഷിക്കാം?", "ആയുഷ്മാൻ ഭാരത് കാർഡ് എങ്ങനെ കിട്ടും?"],
    },
  },
];

export const CAT_TEXT: Record<"heading" | "askHint" | "aiChip" | "verified" | "listen" | "sayOne" | "options" | "notHeard" | "explain" | "explainAsk" | "explainUnknown" | "reading", L> = {
  explain: { en: "Explain my certificate (photo)", hi: "मेरा प्रमाण पत्र समझाएँ (फ़ोटो)", te: "నా సర్టిఫికెట్ వివరించండి (ఫోటో)", ta: "என் சான்றிதழை விளக்குங்கள் (புகைப்படம்)", kn: "ನನ್ನ ಪ್ರಮಾಣಪತ್ರ ವಿವರಿಸಿ (ಫೋಟೋ)", mr: "माझा दाखला समजावून सांगा (फोटो)", ml: "എന്റെ സർട്ടിഫിക്കറ്റ് വിശദീകരിക്കൂ (ഫോട്ടോ)" },
  explainAsk: { en: "What is a {x}, what is it used for, and how long is it valid?", hi: "{x} क्या है, किस काम आता है और कितने समय तक मान्य रहता है?", te: "{x} అంటే ఏమిటి, దేనికి ఉపయోగపడుతుంది, ఎంత కాలం చెల్లుతుంది?", ta: "{x} என்றால் என்ன, எதற்குப் பயன்படும், எவ்வளவு காலம் செல்லுபடியாகும்?", kn: "{x} ಎಂದರೇನು, ಯಾವುದಕ್ಕೆ ಉಪಯೋಗ, ಎಷ್ಟು ಕಾಲ ಮಾನ್ಯ?", mr: "{x} म्हणजे काय, कशासाठी वापरतात आणि किती काळ वैध असतो?", ml: "{x} എന്താണ്, എന്തിന് ഉപയോഗിക്കുന്നു, എത്ര കാലം സാധുവാണ്?" },
  explainUnknown: { en: "I could not tell which certificate this is. Try a clearer photo of the title.", hi: "पता नहीं चला कि यह कौन सा प्रमाण पत्र है। शीर्षक की साफ़ फ़ोटो लें।", te: "ఇది ఏ సర్టిఫికెట్ అని తెలియలేదు. శీర్షిక స్పష్టంగా ఉన్న ఫోటో తీయండి.", ta: "இது எந்தச் சான்றிதழ் என்று தெரியவில்லை. தலைப்பு தெளிவாகத் தெரியும் புகைப்படம் எடுங்கள்.", kn: "ಇದು ಯಾವ ಪ್ರಮಾಣಪತ್ರ ಎಂದು ತಿಳಿಯಲಿಲ್ಲ. ಶೀರ್ಷಿಕೆ ಸ್ಪಷ್ಟವಾಗಿರುವ ಫೋಟೋ ತೆಗೆಯಿರಿ.", mr: "हा कोणता दाखला आहे ते कळले नाही. शीर्षक स्पष्ट दिसेल असा फोटो घ्या.", ml: "ഇത് ഏത് സർട്ടിഫിക്കറ്റാണെന്ന് മനസ്സിലായില്ല. തലക്കെട്ട് വ്യക്തമായ ഫോട്ടോ എടുക്കൂ." },
  reading: { en: "Reading the certificate…", hi: "प्रमाण पत्र पढ़ रहे हैं…", te: "సర్టిఫికెట్ చదువుతున్నాం…", ta: "சான்றிதழைப் படிக்கிறோம்…", kn: "ಪ್ರಮಾಣಪತ್ರ ಓದುತ್ತಿದ್ದೇವೆ…", mr: "दाखला वाचत आहोत…", ml: "സർട്ടിഫിക്കറ്റ് വായിക്കുന്നു…" },
  listen: { en: "Hear the options", hi: "विकल्प सुनें", te: "ఎంపికలు వినండి", ta: "தேர்வுகளைக் கேளுங்கள்", kn: "ಆಯ್ಕೆಗಳನ್ನು ಕೇಳಿ", mr: "पर्याय ऐका", ml: "ഓപ്ഷനുകൾ കേൾക്കൂ" },
  sayOne: { en: "What have you come for today? Say one of these.", hi: "आज आप किस काम से आए हैं? इनमें से एक बोलिए।", te: "ఈరోజు మీరు ఏ పని కోసం వచ్చారు? వీటిలో ఒకటి చెప్పండి.", ta: "இன்று எதற்காக வந்தீர்கள்? இவற்றில் ஒன்றைச் சொல்லுங்கள்.", kn: "ಇಂದು ನೀವು ಯಾವ ಕೆಲಸಕ್ಕೆ ಬಂದಿದ್ದೀರಿ? ಇವುಗಳಲ್ಲಿ ಒಂದನ್ನು ಹೇಳಿ.", mr: "आज तुम्ही कोणत्या कामासाठी आला आहात? यापैकी एक सांगा.", ml: "ഇന്ന് എന്തിനാണ് വന്നത്? ഇവയിൽ ഒന്ന് പറയൂ." },
  options: { en: "Say one of these, or ask your question.", hi: "इनमें से एक बोलिए, या अपना सवाल पूछिए।", te: "వీటిలో ఒకటి చెప్పండి, లేదా మీ ప్రశ్న అడగండి.", ta: "இவற்றில் ஒன்றைச் சொல்லுங்கள், அல்லது உங்கள் கேள்வியைக் கேளுங்கள்.", kn: "ಇವುಗಳಲ್ಲಿ ಒಂದನ್ನು ಹೇಳಿ, ಅಥವಾ ನಿಮ್ಮ ಪ್ರಶ್ನೆ ಕೇಳಿ.", mr: "यापैकी एक सांगा, किंवा तुमचा प्रश्न विचारा.", ml: "ഇവയിൽ ഒന്ന് പറയൂ, അല്ലെങ്കിൽ നിങ്ങളുടെ ചോദ്യം ചോദിക്കൂ." },
  notHeard: { en: "I did not hear you. Tap the button to try again.", hi: "मैं सुन नहीं पाया। फिर से कोशिश करने के लिए बटन दबाइए।", te: "నాకు వినిపించలేదు. మళ్ళీ ప్రయత్నించడానికి బటన్ నొక్కండి.", ta: "எனக்குக் கேட்கவில்லை. மீண்டும் முயல பொத்தானை அழுத்துங்கள்.", kn: "ನನಗೆ ಕೇಳಿಸಲಿಲ್ಲ. ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಲು ಬಟನ್ ಒತ್ತಿ.", mr: "मला ऐकू आले नाही. पुन्हा प्रयत्न करण्यासाठी बटण दाबा.", ml: "എനിക്ക് കേട്ടില്ല. വീണ്ടും ശ്രമിക്കാൻ ബട്ടൺ അമർത്തൂ." },
  heading: { en: "What do you need help with?", hi: "आपको किसमें मदद चाहिए?", te: "మీకు దేనిలో సహాయం కావాలి?", ta: "உங்களுக்கு எதில் உதவி வேண்டும்?", kn: "ನಿಮಗೆ ಯಾವುದರಲ್ಲಿ ಸಹಾಯ ಬೇಕು?", mr: "तुम्हाला कशासाठी मदत हवी आहे?", ml: "നിങ്ങൾക്ക് എന്തിനാണ് സഹായം വേണ്ടത്?" },
  askHint: { en: "Or ask anything else by voice or typing below.", hi: "या नीचे बोलकर या लिखकर कुछ भी पूछें।", te: "లేదా కింద మాట్లాడి లేదా టైప్ చేసి ఏదైనా అడగండి.", ta: "அல்லது கீழே பேசியோ தட்டச்சு செய்தோ எதையும் கேளுங்கள்.", kn: "ಅಥವಾ ಕೆಳಗೆ ಮಾತನಾಡಿ ಅಥವಾ ಟೈಪ್ ಮಾಡಿ ಏನನ್ನಾದರೂ ಕೇಳಿ.", mr: "किंवा खाली बोलून किंवा टाइप करून काहीही विचारा.", ml: "അല്ലെങ്കിൽ താഴെ സംസാരിച്ചോ ടൈപ്പ് ചെയ്തോ എന്തും ചോദിക്കൂ." },
  aiChip: { en: "AI answer · not verified, check the official website", hi: "AI उत्तर · सत्यापित नहीं, आधिकारिक वेबसाइट देखें", te: "AI సమాధానం · ధృవీకరించలేదు, అధికారిక వెబ్‌సైట్ చూడండి", ta: "AI பதில் · சரிபார்க்கப்படவில்லை, அதிகாரப்பூர்வ இணையதளத்தைப் பார்க்கவும்", kn: "AI ಉತ್ತರ · ಪರಿಶೀಲಿಸಿಲ್ಲ, ಅಧಿಕೃತ ವೆಬ್‌ಸೈಟ್ ನೋಡಿ", mr: "AI उत्तर · पडताळलेले नाही, अधिकृत वेबसाइट पहा", ml: "AI ഉത്തരം · പരിശോധിച്ചിട്ടില്ല, ഔദ്യോഗിക വെബ്സൈറ്റ് നോക്കുക" },
  verified: { en: "Checked facts", hi: "जाँची गई जानकारी", te: "తనిఖీ చేసిన సమాచారం", ta: "சரிபார்த்த தகவல்", kn: "ಪರಿಶೀಲಿಸಿದ ಮಾಹಿತಿ", mr: "तपासलेली माहिती", ml: "പരിശോധിച്ച വിവരം" },
};

/** Types the OCR names that are not services in our data. */
const CERT_NAMES: Record<string, string> = { "birth-certificate": "birth certificate", "pan-card": "PAN card", aadhaar: "Aadhaar card" };

export function Categories({ lang, voiceMode, onAsk }: { lang: Lang; voiceMode: VoiceMode; onAsk: (q: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [reading, setReading] = useState<string | null>(null); // the card or chip being read aloud, highlighted
  const [voice, setVoice] = useState<"off" | "speaking" | "listening">("off");
  const [notice, setNotice] = useState<string | null>(null);
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);

  /** Certificate explainer: local OCR names the type, then the usual answer path explains it. Only the type is sent on. */
  async function explain(file: File | undefined) {
    if (!file) return;
    setNotice(CAT_TEXT.reading[lang]);
    try {
      const { type } = await api.certificateType(file);
      if (!type) return setNotice(CAT_TEXT.explainUnknown[lang]);
      setNotice(null);
      const x = names[type] ?? CERT_NAMES[type] ?? type;
      onAsk(CAT_TEXT.explainAsk[lang].replace("{x}", x));
    } catch {
      setNotice(CAT_TEXT.explainUnknown[lang]);
    }
  }

  /** For people who cannot read: say the question, read each card aloud while highlighting it, then listen. */
  async function talk() {
    if (run.current) {
      run.current.abort();
      run.current = null;
      stopSpeaking();
      setVoice("off");
      setReading(null);
      return;
    }
    const ctrl = new AbortController();
    run.current = ctrl;
    const { signal } = ctrl;
    setNotice(null);
    const say = async (text: string, id: string | null = null) => {
      setVoice("speaking");
      setReading(id);
      await speakAsync(text, lang, signal);
    };
    const hear = async () => {
      setReading(null);
      setVoice("listening");
      return (await listenOnce(lang, voiceMode, signal)).text.trim();
    };
    try {
      await say(CAT_TEXT.sayOne[lang]);
      for (const c of CATEGORIES) if (!signal.aborted) await say(c.label[lang], c.key);
      if (signal.aborted) return;
      const heard = await hear();
      if (signal.aborted) return;
      if (!heard) return setNotice(CAT_TEXT.notHeard[lang]);
      const key = bestMatch(heard, CATEGORIES.map((c) => ({ id: c.key, text: [c.label[lang], c.label.en] })));
      if (!key) return onAsk(heard); // not a category: treat it as their question ("income certificate")
      setOpen(key);
      const cat = CATEGORIES.find((c) => c.key === key)!;
      const chips = [...cat.schemes.filter((id) => names[id]).map((id) => names[id]), ...cat.ask[lang]];
      await say(cat.label[lang], key);
      await say(CAT_TEXT.options[lang]);
      for (const q of chips) if (!signal.aborted) await say(q, q);
      if (signal.aborted) return;
      const reply = await hear();
      if (signal.aborted) return;
      if (!reply) return setNotice(CAT_TEXT.notHeard[lang]);
      onAsk(bestMatch(reply, chips.map((q) => ({ id: q, text: [q] }))) ?? reply);
    } finally {
      if (run.current === ctrl) run.current = null;
      setVoice("off");
      setReading(null);
    }
  }
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    api.schemeNames(lang).then(setNames).catch(() => setNames({})); // offline: chips fall back to the questions only
  }, [lang]);
  const cat = CATEGORIES.find((c) => c.key === open);
  return (
    <section aria-labelledby="cats" className="mt-2">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 id="cats" className="text-sm font-semibold uppercase tracking-wide text-muted">{CAT_TEXT.heading[lang]}</h3>
        {voiceMode !== "none" && (
          <button onClick={talk} aria-pressed={voice !== "off"}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-semibold ${voice === "off" ? "bg-brand text-white" : "bg-saffron/15 text-ink ring-1 ring-saffron"}`}>
            {voice === "off" ? <Volume2 className="size-4" aria-hidden /> : voice === "listening" ? <Ear className="size-4 animate-pulse" aria-hidden /> : <Square className="size-3.5 fill-current" aria-hidden />}
            {CAT_TEXT.listen[lang]}
          </button>
        )}
      </div>
      {notice && <p role="status" className="mb-2 text-sm text-muted">{notice}</p>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {CATEGORIES.map(({ key, icon: Icon, label, tone }) => (
          <button key={key} onClick={() => setOpen(open === key ? null : key)} aria-expanded={open === key}
            className={`group flex min-h-28 flex-col items-center justify-center gap-2.5 rounded-2xl p-3 text-center shadow-card ring-1 transition hover:-translate-y-0.5 ${open === key ? "bg-brand text-white ring-brand" : "bg-white ring-black/5 hover:ring-brand/30"} ${reading === key ? "scale-105 ring-4 ring-saffron" : ""}`}>
            <span className={`grid size-14 place-items-center rounded-2xl ${open === key ? "bg-white/20 text-white" : tone ?? "bg-brand-soft text-brand"}`}><Icon className="size-8" strokeWidth={1.75} aria-hidden /></span>
            <span className="text-[15px] font-semibold leading-snug">{label[lang]}</span>
          </button>
        ))}
      </div>
      {cat && (
        <div className="animate-rise mt-3 rounded-3xl bg-white/90 p-4 shadow-card ring-1 ring-black/5">
          <div className="flex flex-wrap gap-2">
            {cat.schemes.filter((id) => names[id]).map((id) => (
              <button key={id} onClick={() => onAsk(names[id])}
                className={`inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-3.5 py-2 text-left text-sm font-medium text-brand hover:bg-brand/15 ${reading === names[id] ? "ring-4 ring-saffron" : ""}`}>
                <ShieldCheck className="size-4 shrink-0" aria-label={CAT_TEXT.verified[lang]} />{names[id]}
              </button>
            ))}
            {cat.key === "after" && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-brand-soft px-3.5 py-2 text-sm font-medium text-brand hover:bg-brand/15 focus-within:ring-2 focus-within:ring-saffron">
                <FileSearch className="size-4 shrink-0" aria-hidden />{CAT_TEXT.explain[lang]}
                <input type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => { explain(e.target.files?.[0]); e.target.value = ""; }} />
              </label>
            )}
            {cat.ask[lang].map((q) => (
              <button key={q} onClick={() => onAsk(q)}
                className={`inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-2 text-left text-sm font-medium text-ink ring-1 hover:ring-brand/30 ${reading === q ? "ring-4 ring-saffron" : "ring-black/10"}`}>
                <Sparkles className="size-4 shrink-0 text-violet-700" aria-hidden />{q}
              </button>
            ))}
          </div>
          <p className="mt-3 text-sm text-muted">{CAT_TEXT.askHint[lang]}</p>
        </div>
      )}
    </section>
  );
}
