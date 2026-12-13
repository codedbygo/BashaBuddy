"""Filling a form from an uploaded card, on this computer: facts from OCR lines, matching to fields, and the API."""

import io
import json

from fastapi.testclient import TestClient

from app import docread
from app.main import app

LINES = ["GovernmentofIndia", "Ravi Kumar", "DOB:15/08/1990", "MALE", "1234 5678 9012",
         "Address:S/O RameshKumar,H No 4-12,", "Gandhi Nagar,Hyderabad, Telangana -500001", "Mobile:9876543210"]
FIELDS = [{"key": "name", "label": "Full name (as on Aadhaar)"}, {"key": "father_name", "label": "Father's or husband's name"},
          {"key": "dob", "label": "Date of birth", "kind": "date"}, {"key": "aadhaar", "label": "Aadhaar number", "kind": "digits"},
          {"key": "gender", "label": "Gender", "kind": "choice", "choices": [{"value": "f", "label": "Female"}, {"value": "m", "label": "Male"}]},
          {"key": "pin_code", "label": "PIN code", "kind": "digits"}, {"key": "district", "label": "District"},
          {"key": "state", "label": "State"}, {"key": "village", "label": "Village or town"}, {"key": "mother_name", "label": "Mother's name"}]


def test_facts_from_an_aadhaar_card():
    f = docread.facts(LINES)
    assert f["name"] == "RAVI KUMAR" and f["dob"] == "15081990" and f["aadhaar"] == "123456789012" and f["gender"] == "Male"
    assert f["pin"] == "500001" and f["state"] == "TELANGANA" and f["district"] == "HYDERABAD" and f["house"] == "4-12"


def test_matching_fills_what_the_card_shows_and_nothing_else():
    got = docread.match(FIELDS, docread.facts(LINES))
    assert got["name"] == "RAVI KUMAR"  # "as on Aadhaar" in the label does not make it the Aadhaar field
    assert got["aadhaar"] == "123456789012" and got["gender"] == "m" and got["father_name"] == "RAMESH KUMAR"
    assert "village" not in got and "mother_name" not in got  # not printed on the card: left for voice


def test_upload_through_the_api_with_real_local_ocr():
    from PIL import Image, ImageDraw, ImageFont

    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 30)
    except OSError:
        font = ImageFont.load_default(size=30)
    img = Image.new("RGB", (1000, 560), "white")
    d = ImageDraw.Draw(img)
    for i, line in enumerate(["Ravi Kumar", "DOB: 15/08/1990", "MALE", "1234 5678 9012", "Address: Hyderabad, Telangana - 500001"]):
        d.text((60, 60 + i * 90), line, fill="black", font=font)
    buf = io.BytesIO()
    img.save(buf, "JPEG")
    r = TestClient(app).post("/api/forms/extract", files={"file": ("card.jpg", buf.getvalue(), "image/jpeg")},
                             data={"fields": json.dumps(FIELDS)})
    assert r.status_code == 200, r.text
    v = r.json()["values"]
    assert v["aadhaar"] == "123456789012" and v["dob"] == "15081990" and v["pin_code"] == "500001"


def test_ocr_letter_for_digit_mixups_are_fixed_in_numbers_only():
    assert docread._fix_digits("Telangana-5oo001") == "Telangana-500001"
    assert docread._fix_digits("Gollapalli") == "Gollapalli"  # a word, not a number


def test_pan_card_name_and_father_come_from_around_the_label():
    lines = ["INCOME TAX DEPARTMENT", "GOVT.OF INDIA", "Permanent Account Number Card", "ABCDE1234F",
             "RAVI KUMAR", "/Father'sName", "RAMESH KUMAR", "15/08/1990", "&/Signature"]
    f = docread.facts(lines)
    assert f["name"] == "RAVI KUMAR" and f["relative"] == "RAMESH KUMAR" and f["pan"] == "ABCDE1234F" and f["dob"] == "15081990"


def test_aadhaar_issue_date_is_not_the_date_of_birth():
    f = docread.facts(["Aadhaar no.issued:01/02/2015", "Government of India", "Ravi Kumar", "6/D0B:15/08/1990", "MALE"])
    assert f["dob"] == "15081990" and f["name"] == "RAVI KUMAR"


def test_sideways_photo_is_turned_upright():
    from PIL import Image, ImageDraw, ImageFont

    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 30)
    except OSError:
        font = ImageFont.load_default(size=30)
    img = Image.new("RGB", (1000, 460), "white")
    d = ImageDraw.Draw(img)
    for i, line in enumerate(["Government of India", "Ravi Kumar", "DOB: 15/08/1990", "1234 5678 9012"]):
        d.text((60, 60 + i * 90), line, fill="black", font=font)
    buf = io.BytesIO()
    img.rotate(-90, expand=True).save(buf, "JPEG")
    f = docread.facts(docread.read_lines(buf.getvalue()))
    assert f["name"] == "RAVI KUMAR" and f["dob"] == "15081990" and f["aadhaar"] == "123456789012"


def test_aadhaar_back_gives_address_parts_and_keeps_the_pin():
    lines = ["Unique Identification Authority of India", "Address:", "S/O: Ramesh Kumar, H No 4-12, Gandhi Nagar,",
             "Ameerpet, Hyderabad, Telangana - 500016", "1234 5678 9012"]
    f = docread.facts(lines)
    assert f["pin"] == "500016" and f["relative"] == "RAMESH KUMAR" and f["locality"] == "GANDHI NAGAR" and f["town"] == "AMEERPET"
    assert "1234" not in f["address"]


def test_certificate_type_from_title():
    from app.docread import certificate_type

    assert certificate_type(["GOVERNMENT OF ANDHRA PRADESH", "REVENUE DEPARTMENT", "INCOME CERTIFICATE"]) == "income-certificate"
    assert certificate_type(["Integrated Community Certificate"]) == "caste-certificate"
    assert certificate_type(["INCOME TAX DEPARTMENT", "Permanent Account Number Card"]) == "pan-card"
    assert certificate_type(["a shopping receipt"]) is None
