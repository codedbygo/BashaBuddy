"""Fill form fields from a photo of an Aadhaar card, ration card or passbook, entirely on this computer.

Local OCR (RapidOCR, ONNX) reads the English text; simple rules pull out the usual facts and match them to the form's
fields by key and label. Nothing is sent anywhere, so the Aadhaar number can be filled too (the app never says it aloud).
"""

import io
import re
from datetime import date
from functools import lru_cache

STATES = ["Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa", "Gujarat", "Haryana", "Himachal Pradesh",
          "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland",
          "Odisha", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand",
          "West Bengal", "Delhi", "Jammu and Kashmir", "Ladakh", "Puducherry", "Chandigarh"]
NOT_A_NAME = ("government", "india", "unique", "identification", "authority", "aadhaar", "aadhar", "dob", "birth", "male",
              "female", "address", "vid", "enrolment", "download", "issue", "sample", "card", "help", "www", "mobile", "year",
              "father", "name", "income", "tax", "department", "permanent", "account", "number", "signature", "govt")


@lru_cache(maxsize=1)
def _ocr():
    from rapidocr_onnxruntime import RapidOCR  # loaded on first upload: about 1 s, then about 1 s per photo

    return RapidOCR()


def read_lines(image_bytes: bytes) -> list[str]:
    """OCR lines, top to bottom; Hindi or Telugu lines come out garbled from this English model and are dropped."""
    import numpy as np
    from PIL import Image, ImageOps

    img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_bytes))).convert("RGB")
    img.thumbnail((2000, 2000))
    res, _ = _ocr()(np.array(img))
    if _sideways(res):  # a card photographed sideways: read it both ways turned upright and keep the clearer reading
        tries = [_ocr()(np.array(img.rotate(a, expand=True)), use_cls=False)[0] or [] for a in (90, 270)]
        res = max(tries, key=lambda r: sum(float(c) * len(t) for _, t, c in r))
    rows = sorted(res or [], key=lambda r: (min(p[1] for p in r[0]), min(p[0] for p in r[0])))
    return [t.strip() for _, t, conf in rows if float(conf) > 0.6 and t.strip() and sum(c.isascii() for c in t) > 0.8 * len(t)]


def _sideways(res) -> bool:
    """Most text boxes taller than wide: the text runs up or down the photo."""
    boxes = [b for b, t, _ in res or [] if len(t) >= 4]
    tall = sum((b[2][1] - b[0][1]) > 1.5 * (b[2][0] - b[0][0]) for b in boxes)
    return bool(boxes) and tall > len(boxes) / 2


def _name_like(line: str) -> str:
    words = _spaced(re.sub(r"[^A-Za-z .]", "", line)).strip()
    return words if len(words) >= 3 and not any(w in words.lower() for w in NOT_A_NAME) else ""


def _fix_digits(line: str) -> str:
    """OCR reads 0 as o and 1 as l inside numbers ("5oo001"): fixed only in number-like words with 3+ real digits."""
    def fix(m: re.Match) -> str:
        w = m.group(0)
        return w.translate(str.maketrans("oOlI|", "00111")) if sum(c.isdigit() for c in w) >= 3 else w
    return re.sub(r"[0-9oOlI|]{5,}", fix, line)


def _spaced(name: str) -> str:
    return re.sub(r"(?<=[a-z])(?=[A-Z])", " ", name)  # OCR drops spaces: "RaviKumar" -> "Ravi Kumar"


def facts(lines: list[str]) -> dict[str, str]:
    """The usual details on Indian ID cards and passbooks, from OCR lines."""
    lines = [_fix_digits(line) for line in lines]
    text = "\n".join(lines)
    flat = " ".join(lines)
    out: dict[str, str] = {}
    if m := re.search(r"(?<!\d)(\d{4})\s?(\d{4})\s?(\d{4})(?!\s?\d)", flat):
        out["aadhaar"] = "".join(m.groups())
    dated = [(i, m) for i, line in enumerate(lines)
             if (m := re.search(r"(\d{2})[/\-.](\d{2})[/\-.](\d{4})", line)) and not re.search(r"issue|download|print", line, re.I)]
    dob_i = None
    if dated:  # the date on a "DOB" / "Date of Birth" line, else the first date on the card
        dob_i, m = next(((i, m) for i, m in dated if re.search(r"d[o0]b|birth", lines[i], re.I)), dated[0])
        out["dob"] = "".join(m.groups())
    elif yob := next(((i, m) for i, line in enumerate(lines) if (m := re.search(r"year of birth\s*:?\s*(\d{4})", line, re.I))), None):
        dob_i, out["birth_year"] = yob[0], yob[1].group(1)
    if m := re.search(r"\b(female|male|transgender)\b", flat, re.I):
        out["gender"] = m.group(1).capitalize()
    label = next((i for i, line in enumerate(lines) if re.search(r"father|husband", line, re.I)), None)
    if label is not None:  # PAN and similar: "Name" above the "Father's Name" label, the father's name below it
        before = [_name_like(x) for x in lines[:label] if " " in _name_like(x)]
        after = [_name_like(x) for x in lines[label + 1:] if " " in _name_like(x)]
        if before:
            out["name"] = before[-1].upper()
        if after:
            out["relative"] = after[0].upper()
    if "name" not in out and dob_i is not None:  # Aadhaar front: the name is printed just above the date of birth
        for line in reversed(lines[max(0, dob_i - 3):dob_i]):
            if words := _name_like(line):
                out["name"] = words.upper()
                break
    if m := re.search(r"\b([A-Z]{5}\d{4}[A-Z])\b", flat):
        out["pan"] = m.group(1)
    if m := re.search(r"\b[SDWC]\s?/\s?O[:.\s]+([A-Za-z .]+?)(?:,|\n|$)", text, re.I):  # Aadhaar back: S/O, W/O ...
        out["relative"] = _spaced(m.group(1).strip()).upper()
    if m := re.search(r"address\s*:?\s*(.+)", text, re.I | re.S):
        addr = re.sub(r"\b[SDWC]\s?/\s?O[:.\s]+[A-Za-z .]+?,", "", m.group(1).split("Mobile")[0])
        addr = re.sub(r"(?<!\d)\d{4}\s?\d{4}\s?\d{4}(?!\d)", "", addr)  # the Aadhaar number printed under the address
        out["address"] = re.sub(r"(,\s*)+", ", ", " ".join(addr.replace("\n", ", ").split())).strip(" ,").upper()[:200]
    if m := re.search(r"(?<!\d)(\d{6})(?!\d)", out.get("address", "") or flat):
        out["pin"] = m.group(1)
    if m := re.search(r"\b(?:H\.?\s?No|House\s?No|D\.?\s?No|Door\s?No)\.?\s*[:.]?\s*([\w/\-]+)", flat, re.I):
        out["house"] = m.group(1).upper()
    for s in STATES:
        if re.search(rf"\b{s.replace(' ', r'\s?')}\b", flat, re.I):
            out["state"] = s.upper()
            parts = [p.strip() for p in re.split(r",|-", out.get("address", "")) if p.strip()]
            idx = next((i for i, p in enumerate(parts) if s.upper().replace(" ", "") in p.replace(" ", "")), None)
            if idx:  # "..., HYDERABAD, TELANGANA - 500001": the place before the state is usually the district
                out["district"] = re.sub(r"\d", "", parts[idx - 1]).strip()
            break
    # what is left of the address after house, district, state and PIN: "GANDHI NAGAR" (locality), "AMEERPET" (town)
    rest = [p.strip() for p in re.split(r",|-\s", out.get("address", ""))
            if p.strip() and not re.search(r"\d|\b(?:H|D|DOOR|HOUSE)\s?NO\b", p) and p.strip() not in (out.get("district"), out.get("state"))]
    if rest:
        out["locality"] = rest[0]
        if len(rest) > 1:
            out["town"] = rest[-1]
    if m := re.search(r"(?<!\d)([6-9]\d{9})(?!\d)", flat.replace(" ", "")):
        out["mobile"] = m.group(1)
    if m := re.search(r"\b([A-Z]{4}0[A-Z0-9]{6})\b", flat):
        out["ifsc"] = m.group(1)
    if m := re.search(r"(?:a/?c|account)\s*(?:no|number)?\.?\s*:?\s*(\d{9,18})", flat, re.I):
        out["account"] = m.group(1)
    return out


# field key/label words -> fact (first match wins; relatives are checked before the applicant's own name)
RULES = [(r"aadh?aa?r|\buid\b", "aadhaar"), (r"\bpan\b|permanent account", "pan"), (r"father|husband|guardian|relative|spouse|s/o", "relative"),
         (r"mother", None), (r"birth|\bdob\b", "dob"), (r"gender|\bsex\b", "gender"), (r"mobile|phone", "mobile"),
         (r"\bpin\b|pin_?code|postal", "pin"), (r"\bstate\b", "state"), (r"district", "district"),
         (r"house|door|flat", "house"), (r"ifsc", "ifsc"), (r"account", "account"), (r"\bage\b", "age"),
         (r"street|locality|colony|area|landmark", "locality"), (r"village|town|city", "town"),
         (r"panchayat|taluk|mandal|block|ward|local_?body|secretariat|e-?mail", None),
         (r"address", "address"), (r"name", "name")]


def match(fields: list[dict], found: dict[str, str]) -> dict[str, str]:
    """Values for the form's fields from the facts found; each value in the shape the form expects."""
    if "dob" in found:
        d, m, y = int(found["dob"][:2]), int(found["dob"][2:4]), int(found["dob"][4:])
        today = date.today()
        found["age"] = str(today.year - y - ((today.month, today.day) < (m, d)))
    out: dict[str, str] = {}
    for f in fields:
        # the key first ("name"), then the label: "Full name (as on Aadhaar)" is a name, not the Aadhaar number
        fact = None
        for hay in (str(f.get("key", "")), str(f.get("label", ""))):
            hay = hay.lower().replace("_", " ")
            hit = next(((pat, fa) for pat, fa in RULES if re.search(pat, hay)), None)
            if hit:
                fact = hit[1]
                break
        value = found.get(fact) if fact else None
        if not value:
            continue
        if f.get("choices"):  # pick the printed option that means this value ("Male" -> "m")
            value = next((c["value"] for c in f["choices"] if value.lower() in (c["value"].lower(), str(c.get("label", "")).lower())
                          or str(c.get("label", "")).lower().startswith(value.lower()[:4])), None)
            if not value:
                continue
        if f.get("kind") == "digits":
            value = re.sub(r"\D", "", value)
        if value:  # a non-number for a number box leaves nothing: keep the box for voice
            out[f["key"]] = value[:120]
    return out


# Certificate explainer: what kind of document this is, from its printed title. Only the type leaves this computer.
CERTIFICATE_TYPES = [
    ("income-certificate", r"income\s+certificate"),
    ("caste-certificate", r"(caste|community)\s+certificate"),
    ("residence-certificate", r"(residence|domicile|nativity|resident)\s+certificate"),
    ("birth-certificate", r"birth\s+certificate|registration\s+of\s+birth"),
    ("ration-card", r"ration\s+card|food\s+security|rice\s+card"),
    ("pan-card", r"income\s+tax\s+department|permanent\s+account"),
    ("aadhaar", r"aadhaar|unique\s+identification|\bdob\b.*\b(male|female)\b"),
]


def certificate_type(lines: list[str]) -> str | None:
    """The first document type whose title appears in the text, or None."""
    text = " ".join(lines).lower()
    return next((key for key, pattern in CERTIFICATE_TYPES if re.search(pattern, text)), None)

