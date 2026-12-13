"""The forms MCP server, called through the MCP protocol (in-memory client). No network, no Claude key:
the PDF download and Claude are replaced by a tiny generated PDF and a fake reply."""

import json
from types import SimpleNamespace

import anyio
import pytest
from mcp import Client

from app import forms
from app.mcp_server import mcp

URL = "https://example.gov.in/form.pdf"


def tiny_pdf() -> bytes:
    """An A4 page printing 'Name of applicant', 'Village' and the options 'Male' 'Female', at known places."""
    text = ("BT /F1 12 Tf 150 800 Td (Income certificate application form, Government of Telangana) Tj ET BT /F1 10 Tf 50 750 Td (Name of applicant) Tj ET BT /F1 10 Tf 400 750 Td (Date) Tj ET "
            "BT /F1 10 Tf 50 720 Td (Village: ......................) Tj ET BT /F1 10 Tf 50 690 Td (Gender) Tj ET "
            "BT /F1 10 Tf 150 690 Td (Male) Tj ET BT /F1 10 Tf 250 690 Td (Female) Tj ET "
            "BT /F1 10 Tf 50 660 Td (Please fill in block letters) Tj ET BT /F1 10 Tf 50 630 Td (Office use only) Tj ET "
            "BT /F1 10 Tf 50 600 Td (Signature) Tj ET BT /F1 10 Tf 50 570 Td (Mobile) Tj ET BT /F1 10 Tf 50 540 Td (District) Tj ET "
            "BT /F1 10 Tf 50 510 Td (State) Tj ET BT /F1 10 Tf 50 480 Td (PIN code) Tj ET BT /F1 10 Tf 50 450 Td (Aadhaar number) Tj ET "
            "BT /F1 10 Tf 50 420 Td (Bank account) Tj ET BT /F1 10 Tf 50 390 Td (IFSC) Tj ET "
            "BT /F1 10 Tf 50 300 Td (Father: ..........) Tj ET BT /F1 10 Tf 50 270 Td (Address: ..........) Tj ET "
            "BT /F1 10 Tf 50 240 Td (Taluk: ..........) Tj ET").encode()
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
            b"<< /Length %d >>stream\n" % len(text) + text + b"\nendstream", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offsets = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + o + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1) + b"".join(b"%010d 00000 n \n" % o for o in offsets)
    return out + b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)


def label(text):
    return forms.Label(en=text, local=text)


@pytest.fixture(autouse=True)
def fakes(monkeypatch, tmp_path):
    pdf = tiny_pdf()
    monkeypatch.setattr(forms, "_download", lambda url: pdf if forms.is_gov_url(url) else (_ for _ in ()).throw(
        forms.FormError("invalid_input", "Only https links on gov.in or nic.in sites are read.")))
    monkeypatch.setattr(forms, "FOUND_PATH", tmp_path / "found.json")
    seed = tmp_path / "forms.json"  # the repo's seed grows as forms are prewarmed; tests use a fixed one
    seed.write_text(json.dumps({"pm-ujjwala|*": {"url": "https://www.pmuy.gov.in/documents/Ujjwala-KYC_englishnew.pdf", "title": "PMUY KYC"}}))
    monkeypatch.setattr(forms, "SEED_PATH", seed)
    monkeypatch.setattr(forms, "SEED_READ_PATH", tmp_path / "forms_read.json")
    monkeypatch.setattr(forms.analytics, "REDIS_URL", "")  # tests never touch a real Redis
    monkeypatch.setattr(forms, "_search_free", lambda name, where, older: [])  # nor the real search engines
    monkeypatch.setattr(forms, "_search_groq", lambda ask: [])
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test")  # the paid search runs only when the free one finds nothing
    forms.read_form.cache_clear()

    def parse(**kw):
        if kw["output_format"] is forms.SearchResult:
            return SimpleNamespace(stop_reason="end_turn", parsed_output=forms.SearchResult(forms=[
                forms.FoundForm(url="https://evil.example.com/x.pdf", title="not government"),
                forms.FoundForm(url=URL, title="Income certificate application")]))
        lines = kw["messages"][0]["content"].split("\n\n", 1)[1].splitlines()
        idx = {line.split("\t")[2]: int(line.split("\t")[0]) for line in lines}  # the index printed, as Claude sees it
        return SimpleNamespace(stop_reason="end_turn", parsed_output=forms.ReadResult(title="Test form", fields=[
            forms.ReadField(key="name", label_index=idx["Name of applicant"], kind="text", question=label("Your name?"), optional=False, private=False),
            forms.ReadField(key="gender", label_index=idx["Gender"], kind="choice", question=label("Gender?"), optional=False, private=False,
                            choices=[forms.Choice(value="f", option_index=idx["Female"], label=label("Female"), words=["female"])]),
            forms.ReadField(key="village", label_index=idx["Village:"], kind="text", question=label("Village?"), optional=False, private=False),
        ]))

    class Stream:  # client.beta.messages.stream(...) as s: s.get_final_message()
        def __init__(self, **kw):
            self.kw = kw

        def __enter__(self):
            return SimpleNamespace(get_final_message=lambda: parse(**self.kw))

        def __exit__(self, *exc):
            return False

    monkeypatch.setattr(forms, "_claude", lambda: SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(parse=parse, stream=Stream))))


CASES = {  # every tool: valid, invalid, not found
    "list_services": [({}, "pm-ujjwala")],
    "find_official_form": [({"scheme_id": "pm-ujjwala"}, "pmuy.gov.in"), ({"scheme_id": "x" * 65}, "error"),
                           ({"scheme_id": "no-such-scheme"}, "not_found")],
    "read_form": [({"url": URL}, "Your name?"), ({"url": "http://example.gov.in/a.pdf"}, "invalid_input"),
                  ({"url": "https://example.com/a.pdf"}, "invalid_input")],
}
TIERS = {"list_services": "read", "find_official_form": "read", "read_form": "read"}
HINTS = {"read": (True, False), "write": (False, False), "irreversible": (False, True)}


def test_every_tool_through_the_protocol():
    async def run():
        async with Client(mcp) as client:
            listed = (await client.list_tools()).tools
            tools = {t.name for t in listed}
            # list_services takes no input, so it has no invalid or not-found case: one call is its full test
            tested = {n for n in tools if len(CASES.get(n, [])) >= (1 if n == "list_services" else 3)}

            def annotated(t):
                a = t.annotations
                return (a is not None and t.name in TIERS
                        and None not in (a.read_only_hint, a.destructive_hint, a.idempotent_hint, a.open_world_hint)
                        and (a.read_only_hint, a.destructive_hint) == HINTS[TIERS[t.name]])

            n_annotated = sum(annotated(t) for t in listed)
            print(f"mcp-tools: {len(tools)} exposed, {len(tested)} tested, {n_annotated} annotated")
            assert tools and len(tools) == len(tested) == n_annotated
            assert set(CASES) <= tools
            for name, cases in CASES.items():
                for args, expect in cases:
                    result = await client.call_tool(name, arguments=args)
                    text = result.content[0].text
                    assert expect in text, (name, args, text)

    anyio.run(run)


def test_search_keeps_only_government_pdfs_and_saves_them():
    found = forms.find_official_form("income-certificate", "Telangana")
    assert found["url"] == URL and found["source"] == "search"  # the non-government link was skipped
    assert json.loads(forms.FOUND_PATH.read_text())["find:income-certificate|telangana"]["url"] == URL
    assert forms.find_official_form("income-certificate", "telangana")["source"] == "saved"  # no second search


def test_answers_go_after_their_label_and_ticks_before_their_option():
    form = forms.read_form(URL)
    name, gender, village = form["fields"]
    assert village["x"][0] > 80 and village["x"][1] > village["x"][0] + 50  # written on the dotted blank
    assert name["y"] == pytest.approx(842 - 750 - 3, abs=3)  # baseline 750 from the bottom, text about 7 pt tall
    assert 120 < name["x"][0] < 160 and name["x"][1] < 400  # starts after "Name of applicant", stops before "Date"
    assert 235 < gender["choices"][0]["x"] < 250  # tick box just before "Female" (printed at x 250)


def test_dotted_blank_is_its_own_run_so_the_answer_goes_on_the_dots():
    import pypdfium2 as pdfium

    runs = forms._runs(pdfium.PdfDocument(tiny_pdf())[0])
    label = next(r for r in runs if r[4] == "Village:")
    dots = next(r for r in runs if set(r[4]) == {"."})
    assert dots[0] >= label[2] - 3 and dots[2] > dots[0] + 50


def test_older_official_form_when_no_current_one(monkeypatch):
    # no current form found: the second search for earlier official versions is used, and the form is marked older
    monkeypatch.setattr(forms, "_search", lambda ask: [forms.FoundForm(url=URL, title="Old income form")] if "older" in ask else [])
    found = forms.find_official_form("income-certificate", "Telangana")
    assert found["older"] is True and found["url"] == URL and found["source"] == "search"


def test_no_form_at_all_means_the_standard_form(monkeypatch):
    monkeypatch.setattr(forms, "_search", lambda ask: [])
    with pytest.raises(forms.FormError) as e:
        forms.find_official_form("income-certificate", "Kerala")
    assert e.value.code == "no_form"  # the app shows BhashaBuddy's standard form


def test_free_search_is_used_first_and_needs_no_claude(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY")
    monkeypatch.setattr(forms, "_search_free", lambda name, where, older: [
        forms.FoundForm(url="https://evil.example.com/x.pdf", title="not government"), forms.FoundForm(url=URL, title="Income form")])
    found = forms.find_official_form("income-certificate", "Telangana")
    assert found["url"] == URL and "older" not in found


def test_a_pdf_that_does_not_name_the_service_is_skipped():
    assert forms._looks_like_form(tiny_pdf(), forms.BY_ID["income-certificate"])
    assert not forms._looks_like_form(tiny_pdf(), forms.BY_ID["pm-kisan"])  # another scheme's form
    guide = tiny_pdf().replace(b"(Income certificate application form,", b"(Instructions: income certificate application form,")
    assert not forms._looks_like_form(guide, forms.BY_ID["income-certificate"])  # a guide about the form, not the form


def test_free_model_reads_the_form_without_claude(monkeypatch):
    from app import understand

    monkeypatch.delenv("ANTHROPIC_API_KEY")
    seen = {}

    def fake_chat(messages, **kw):
        listing = messages[0]["content"].rsplit("\n\n", 1)[1].splitlines()
        idx = {line.split("\t")[2]: int(line.split("\t")[0]) for line in listing}
        seen["sent"] = messages[0]["content"]
        return (f"<think>ok</think>\nFree read\n{idx['Name of applicant']} | name | text | no | no | - | మీ పేరు?\n"
                f"{idx['Village:']} | village | text | no | no | - | మీ గ్రామం?\n"
                f"{idx['Gender']} | gender | choice | no | no | m:{idx['Male']},f:{idx['Female']} | లింగం?\n"
                "999 | made_up | text | no | no | - | ignored: no such printed line\n")

    monkeypatch.setattr(understand, "chat", fake_chat)
    monkeypatch.setattr(understand, "provider_name", lambda: "openrouter")
    res = forms.read_form(URL, "te")
    assert res["title"] == "Free read" and [f["key"] for f in res["fields"]] == ["name", "village", "gender"]
    assert res["fields"][0]["label"]["te"] == "మీ పేరు?" and res["fields"][0]["label"]["en"] == "Name of applicant?"
    assert [c["value"] for c in res["fields"][2]["choices"]] == ["m", "f"]
    assert "Telugu" in seen["sent"]  # spoken questions asked in the applicant's language


def test_a_form_from_another_state_is_skipped():
    pdf = tiny_pdf()
    assert forms._right_state(pdf, "https://revenue.delhi.gov.in/x.pdf", "Delhi")  # the state's own site
    assert not forms._right_state(pdf, "https://goaonline.gov.in/x.pdf", "Madhya Pradesh")  # Goa's form for MP
    assert forms._right_state(pdf.replace(b"(Taluk:", b"(Kerala Taluk:"), "https://cdn.s3waas.gov.in/x.pdf", "Kerala")  # named on it


def test_groq_links_come_first_and_still_get_checked(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY")
    monkeypatch.setattr(forms, "_search_groq", lambda ask: [forms.FoundForm(url="https://evil.example.com/x.pdf", title=""),
                                                         forms.FoundForm(url=URL, title="")])
    found = forms.find_official_form("income-certificate", "Telangana")
    assert found["url"] == URL and found["title"].startswith("Income certificate")  # no search title: the service name
