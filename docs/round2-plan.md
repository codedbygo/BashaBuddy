# BhashaBuddy: build plan for the finale

Goal: clear Round 1 (mentors) and finish top 3 in Round 2 (jury).

Positioning line for every slide and demo:
> One 2-minute voice conversation tells you what you are eligible for, what to carry and where to go, and every answer cites its official source.

## Solo participant: how the work is split

One person builds, tests, writes the deck and presents. So: build the heavy pieces today, keep the sprint for one visible feature, testing and rehearsal, and cut scope before cutting rehearsal.

Cut order if time runs out (cut from the bottom): counter-operator mode, offline PWA, extra schemes beyond 15, deck polish. Never cut: eligibility finder, accuracy number, rehearsal.

---

## Today, 12 Dec

| # | Work | Time | Status |
|---|---|---|---|
| 1 | Eligibility finder backend: `POST /api/eligibility`, rules per scheme, 12 tests | 1.5 h | **Done** |
| 2 | Eligibility finder UI: voice questions (age, gender, work, low income, pregnant) in normal and voice-only mode, ranked result cards with reasons and related certificates | 2 h | Next |
| 3 | Accuracy test set: 100+ real questions (Telugu, Hindi, code-mixed, romanized) with a score printed by pytest; fix misses to above 90% and 0 wrong confident answers | 1.5 h | |
| 4 | Cited data: grow to 15 schemes from official portals only, fill `official_source` and `last_verified`, add `match` rules; show "Source, checked on" in every answer | 2 h | |
| 5 | Deploy to Vercel, run the full demo on a real Android phone in Telugu and Hindi | 30 min | |
| 6 | Deck first draft (outline below) with the accuracy number | 1 h | |

## Sprint, 13 Dec (5 hours, solo)

| Time | Work |
|---|---|
| 0:00 to 0:15 | Pull, run tests, smoke test the live URL. Fix overnight breakage first. |
| 0:15 to 1:30 | Offline PWA: installable, caches the app and `schemes.json`; works in airplane mode. |
| 1:30 to 2:30 | Counter-operator mode: toggle, "people helped today" count on the device, "flag a wrong answer" button. Skip if anything from today is unfinished. |
| 2:30 | **Feature freeze.** Deploy. Bug fixes only from here. |
| 2:30 to 3:30 | Off-script testing: ask a stranger to try 10 questions on your phone; fix what breaks. Rerun the accuracy test. Record a backup demo video. |
| 3:30 to 4:15 | Finish the deck: competitor table, accuracy number, risks slide. |
| 4:15 to 4:50 | Rehearse demo and pitch 3 times with a timer. Practise the jury answers aloud. |
| 4:50 to 5:00 | Final deploy, README, push. |

### Round 1 checklist (mentors use it themselves)

- Build depth (50%): eligibility rules engine, cited dataset, accuracy test, offline cache, safety handling. Be ready to open the code and show each.
- Live reliability (20%): test set above 90%, off-script testing done, graceful message for every failure.
- Voice-first flow (15%): the full task (ask, confirm, eligibility, documents, counter kit) works by voice alone.
- User fit (15%): the village story plus the counter-operator mode.
- Solo tip: mentors respect a solo build; say it once in the opening, then show depth.

---

## Round 2 deck outline (one slide per 25%)

1. **Problem and market.** Village story, then the numbers already in the deck. Add who pays: state e-governance departments and CSC operators (per citizen helped), NGOs running welfare camps. Start market size with Telangana and AP, then national. Every figure gets a source on the slide.
2. **Competitive edge and adoption.** Table: myScheme, UMANG, Jugalbandi, local agents, BhashaBuddy. Columns: voice in local language, code-mixed speech, eligibility finder, cited answers, works offline, no personal data stored, cost per question. Adoption path: CSC operators and ASHA workers first, citizens follow.
3. **Technical depth.** Architecture diagram, accuracy score from Block C, why rules over an LLM (no invented eligibility, near-zero cost, offline, every answer auditable). LLM only as an optional rephraser, never for facts.
4. **Risks and challenges.**
   - Stale data: dated citations, operator flag button, scheduled refresh from official portals.
   - Dialects and speech errors: user confirms every transcript; Whisper fallback.
   - Trust and privacy: nothing stored, never asks for Aadhaar, OTP or bank details.
   - Thousands of schemes: start with one state's top 30, then import from myScheme's structured data.
5. **Roadmap (one line each):** WhatsApp voice notes, missed-call phone line for feature phones, more languages.

## 2-minute demo script

1. (15 s) The village story in one sentence.
2. (30 s) Voice-only mode, in Telugu: "మా అమ్మకు పెన్షన్ వస్తుందా?" Confirm by voice. Eligibility questions by voice, result read aloud with the reason.
3. (20 s) Tap the scheme: documents, steps, source line with date.
4. (20 s) Counter kit: the sheet in Telugu and English to show the officer.
5. (15 s) Turn on airplane mode, ask again, still works.
6. (20 s) Accuracy slide: the number and "0 wrong confident answers".

## Jury questions to prepare

- Why not just use an LLM? (invented answers cost a family a day's wages; ours are cited and tested)
- How is this different from Jugalbandi or myScheme?
- Who pays, and how do you reach users?
- How do you keep the data current?
- What happens when speech recognition gets it wrong?
