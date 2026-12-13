import { useEffect, useState } from "react";
import { Baby, FileText, GraduationCap, HandHeart, IdCard, ShieldCheck, ShoppingBasket, Sparkles, Sprout, type LucideIcon } from "lucide-react";
import { api } from "./api";
import type { Lang } from "./i18n";

// Machine-drafted translations for ta, kn, mr, ml; review with a native speaker before real use.
type L = Record<Lang, string>;
type Category = { key: string; icon: LucideIcon; label: L; schemes: string[]; ask: Record<Lang, string[]> };

/** Verified services come first (facts from our data); `ask` are other questions answered by the AI and marked unverified. */
export const CATEGORIES: Category[] = [
  {
    key: "students", icon: GraduationCap,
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
    key: "ration", icon: ShoppingBasket,
    label: { en: "Ration & gas", hi: "राशन और गैस", te: "రేషన్, గ్యాస్", ta: "ரேஷன், எரிவாயு", kn: "ಪಡಿತರ, ಗ್ಯಾಸ್", mr: "रेशन व गॅस", ml: "റേഷൻ, ഗ്യാസ്" },
    schemes: ["ration-card", "pm-ujjwala"],
    ask: { en: [], hi: [], te: [], ta: [], kn: [], mr: [], ml: [] },
  },
  {
    key: "pension", icon: HandHeart,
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
    key: "farmers", icon: Sprout,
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
    key: "women", icon: Baby,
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
    key: "certificates", icon: FileText,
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
    key: "others", icon: IdCard,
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

export const CAT_TEXT: Record<"heading" | "askHint" | "aiChip" | "verified", L> = {
  heading: { en: "What do you need help with?", hi: "आपको किसमें मदद चाहिए?", te: "మీకు దేనిలో సహాయం కావాలి?", ta: "உங்களுக்கு எதில் உதவி வேண்டும்?", kn: "ನಿಮಗೆ ಯಾವುದರಲ್ಲಿ ಸಹಾಯ ಬೇಕು?", mr: "तुम्हाला कशासाठी मदत हवी आहे?", ml: "നിങ്ങൾക്ക് എന്തിനാണ് സഹായം വേണ്ടത്?" },
  askHint: { en: "Or ask anything else by voice or typing below.", hi: "या नीचे बोलकर या लिखकर कुछ भी पूछें।", te: "లేదా కింద మాట్లాడి లేదా టైప్ చేసి ఏదైనా అడగండి.", ta: "அல்லது கீழே பேசியோ தட்டச்சு செய்தோ எதையும் கேளுங்கள்.", kn: "ಅಥವಾ ಕೆಳಗೆ ಮಾತನಾಡಿ ಅಥವಾ ಟೈಪ್ ಮಾಡಿ ಏನನ್ನಾದರೂ ಕೇಳಿ.", mr: "किंवा खाली बोलून किंवा टाइप करून काहीही विचारा.", ml: "അല്ലെങ്കിൽ താഴെ സംസാരിച്ചോ ടൈപ്പ് ചെയ്തോ എന്തും ചോദിക്കൂ." },
  aiChip: { en: "AI answer · not verified, check the official website", hi: "AI उत्तर · सत्यापित नहीं, आधिकारिक वेबसाइट देखें", te: "AI సమాధానం · ధృవీకరించలేదు, అధికారిక వెబ్‌సైట్ చూడండి", ta: "AI பதில் · சரிபார்க்கப்படவில்லை, அதிகாரப்பூர்வ இணையதளத்தைப் பார்க்கவும்", kn: "AI ಉತ್ತರ · ಪರಿಶೀಲಿಸಿಲ್ಲ, ಅಧಿಕೃತ ವೆಬ್‌ಸೈಟ್ ನೋಡಿ", mr: "AI उत्तर · पडताळलेले नाही, अधिकृत वेबसाइट पहा", ml: "AI ഉത്തരം · പരിശോധിച്ചിട്ടില്ല, ഔദ്യോഗിക വെബ്സൈറ്റ് നോക്കുക" },
  verified: { en: "Checked facts", hi: "जाँची गई जानकारी", te: "తనిఖీ చేసిన సమాచారం", ta: "சரிபார்த்த தகவல்", kn: "ಪರಿಶೀಲಿಸಿದ ಮಾಹಿತಿ", mr: "तपासलेली माहिती", ml: "പരിശോധിച്ച വിവരം" },
};

export function Categories({ lang, onAsk }: { lang: Lang; onAsk: (q: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    api.schemeNames(lang).then(setNames).catch(() => setNames({})); // offline: chips fall back to the questions only
  }, [lang]);
  const cat = CATEGORIES.find((c) => c.key === open);
  return (
    <section aria-labelledby="cats" className="mt-2">
      <h3 id="cats" className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">{CAT_TEXT.heading[lang]}</h3>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        {CATEGORIES.map(({ key, icon: Icon, label }) => (
          <button key={key} onClick={() => setOpen(open === key ? null : key)} aria-expanded={open === key}
            className={`group flex min-h-20 flex-col items-start gap-2 rounded-2xl p-3.5 text-left shadow-card ring-1 transition hover:-translate-y-0.5 ${open === key ? "bg-brand text-white ring-brand" : "bg-white/90 ring-black/5 hover:ring-brand/30"} ${key === "others" ? "col-span-2 sm:col-span-2" : ""}`}>
            <span className={`grid size-9 place-items-center rounded-xl ${open === key ? "bg-white/20 text-white" : "bg-brand-soft text-brand"}`}><Icon className="size-5" aria-hidden /></span>
            <span className="text-[15px] font-medium leading-snug">{label[lang]}</span>
          </button>
        ))}
      </div>
      {cat && (
        <div className="animate-rise mt-3 rounded-3xl bg-white/90 p-4 shadow-card ring-1 ring-black/5">
          <div className="flex flex-wrap gap-2">
            {cat.schemes.filter((id) => names[id]).map((id) => (
              <button key={id} onClick={() => onAsk(names[id])}
                className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-3.5 py-2 text-left text-sm font-medium text-brand hover:bg-brand/15">
                <ShieldCheck className="size-4 shrink-0" aria-label={CAT_TEXT.verified[lang]} />{names[id]}
              </button>
            ))}
            {cat.ask[lang].map((q) => (
              <button key={q} onClick={() => onAsk(q)}
                className="inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-2 text-left text-sm font-medium text-ink ring-1 ring-black/10 hover:ring-brand/30">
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
