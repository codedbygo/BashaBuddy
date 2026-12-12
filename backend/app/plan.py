"""One-trip visit plan: for the schemes a family may get, what to obtain first and one combined document list.

Prerequisites come from each scheme's `related` list (pension needs an income certificate). Documents that
mean the same thing ("Aadhaar card", "Aadhaar cards of all family members") are merged and listed once,
keeping the most demanding wording, so the family carries one set of papers for every counter.
"""

from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field, model_validator

from .assistant import BY_ID, PACKS, Lang


# English phrases that mark the same kind of document across schemes. First match wins.
DOC_GROUPS = [
    ("income certificate", "income-certificate"),
    ("caste certificate", "caste-certificate"),
    ("aadhaar", "aadhaar"),
    ("bank", "bank"),
    ("address", "address"),
    ("photo", "photo"),
    ("ration card", "ration-card"),
    ("age", "age"),
]


# Linked for reference only ("update Aadhaar if your details are wrong"); almost everyone already has it,
# so it is never listed as something to get first.
NOT_A_PREREQUISITE = {"aadhaar-update"}


class Member(BaseModel):
    label: str = Field(min_length=1, max_length=40)  # "Amma", "Priya", "Me": shown on the plan, never stored
    scheme_ids: list[str] = Field(min_length=1, max_length=12)


class PlanRequest(BaseModel):
    """One person (`scheme_ids`) or a whole family (`members`)."""

    scheme_ids: list[str] = Field(default_factory=list, max_length=12)
    members: list[Member] = Field(default_factory=list, max_length=8)
    language: Lang = "en"

    @model_validator(mode="after")
    def needs_schemes(self) -> "PlanRequest":
        if not self.scheme_ids and not self.members:
            raise ValueError("give scheme_ids or members")
        return self


# One application covers the whole household (one ration card, one LPG connection, one PM-KISAN family).
HOUSEHOLD = {"ration-card", "pm-ujjwala", "pm-kisan"}
FAMILY = {"en": "Family", "hi": "परिवार", "te": "కుటుంబం"} | {c: p["text"]["family"] for c, p in PACKS.items()}


class Step(BaseModel):
    scheme_id: str
    name: str
    who: str | None = None  # family mode: whose application this is ("Amma", or "Family" for household schemes)
    kind: Literal["first", "apply"]
    needed_for: list[str]  # names of the schemes this step unlocks (empty for "apply" steps)
    where: str  # the first application step: which office or portal


class Document(BaseModel):
    text: str
    for_: list[str] = Field(serialization_alias="for")


class Plan(BaseModel):
    steps: list[Step]
    documents: list[Document]


def _group(en_text: str) -> str:
    low = en_text.lower()
    return next((key for phrase, key in DOC_GROUPS if phrase in low), low)


def build(req: PlanRequest) -> Plan:
    people = [(m.label.strip(), m.scheme_ids) for m in req.members] or [(None, req.scheme_ids)]
    unknown = [i for _, ids in people for i in ids if i not in BY_ID]
    if unknown:
        raise HTTPException(404, f"Unknown scheme: {unknown[0]}")
    lang = req.language
    name = {sid: BY_ID[sid]["name"][lang] for sid in BY_ID}

    # Applications as (who, scheme). Household schemes are applied for once, by the family.
    apps: list[tuple[str | None, str]] = []
    for label, ids in people:
        for sid in ids:
            who = FAMILY[lang] if label and sid in HOUSEHOLD else label
            if (who, sid) not in apps:
                apps.append((who, sid))
    chosen = {sid for _, sid in apps}

    def title(who: str | None, sid: str) -> str:
        return f"{who}: {name[sid]}" if who else name[sid]

    # Prerequisites: related schemes nobody is applying for, with every application each one unlocks.
    needed: dict[str, list[str]] = {}
    for who, sid in apps:
        for rel in BY_ID[sid].get("related", []):
            if rel not in chosen and rel not in NOT_A_PREREQUISITE:
                needed.setdefault(rel, []).append(title(who, sid))
    first = sorted(needed, key=lambda r: -len(needed[r]))  # the certificate that unlocks most goes first

    steps = [Step(scheme_id=r, name=name[r], kind="first", needed_for=needed[r], where=BY_ID[r]["application_steps"][lang][0])
             for r in first]
    steps += [Step(scheme_id=sid, name=name[sid], who=who, kind="apply", needed_for=[], where=BY_ID[sid]["application_steps"][lang][0])
              for who, sid in apps]

    # One paper list. Index i lines up across languages in the dataset. In family mode each entry says
    # whose application it is for, so "Aadhaar" means each listed person's own card.
    groups: dict[str, dict] = {}
    for who, sid in apps:
        docs = BY_ID[sid]["required_documents"]
        for en_text, local in zip(docs["en"], docs[lang]):
            g = groups.setdefault(_group(en_text), {"texts": [], "owners": set(), "for": []})
            g["texts"].append(local)
            g["owners"].add(who)
            if title(who, sid) not in g["for"]:
                g["for"].append(title(who, sid))
    # One person: the most demanding wording ("Aadhaar of all family members"). Several people: the most
    # general one, so "Bank account in the student's name" is not shown for the grandmother.
    for g in groups.values():
        g["text"] = (min if len(g["owners"]) > 1 else max)(g["texts"], key=len)
    documents = sorted(groups.values(), key=lambda g: -len(g["for"]))  # shared papers first
    return Plan(steps=steps, documents=[Document(text=g["text"], for_=g["for"]) for g in documents])
