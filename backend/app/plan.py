"""One-trip visit plan: for the schemes a family may get, what to obtain first and one combined document list.

Prerequisites come from each scheme's `related` list (pension needs an income certificate). Documents that
mean the same thing ("Aadhaar card", "Aadhaar cards of all family members") are merged and listed once,
keeping the most demanding wording, so the family carries one set of papers for every counter.
"""

from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field

from .assistant import BY_ID

Lang = Literal["en", "hi", "te"]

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


class PlanRequest(BaseModel):
    scheme_ids: list[str] = Field(min_length=1, max_length=12)
    language: Lang = "en"


class Step(BaseModel):
    scheme_id: str
    name: str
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
    unknown = [i for i in req.scheme_ids if i not in BY_ID]
    if unknown:
        raise HTTPException(404, f"Unknown scheme: {unknown[0]}")
    lang = req.language
    selected = list(dict.fromkeys(req.scheme_ids))  # keep order, drop repeats
    name = {sid: BY_ID[sid]["name"][lang] for sid in BY_ID}

    # Prerequisites: related schemes that were not themselves chosen, with what each one unlocks.
    needed: dict[str, list[str]] = {}
    for sid in selected:
        for rel in BY_ID[sid].get("related", []):
            if rel not in selected and rel not in NOT_A_PREREQUISITE:
                needed.setdefault(rel, []).append(name[sid])
    first = sorted(needed, key=lambda r: -len(needed[r]))  # the certificate that unlocks most goes first

    steps = [Step(scheme_id=r, name=name[r], kind="first", needed_for=needed[r], where=BY_ID[r]["application_steps"][lang][0])
             for r in first]
    steps += [Step(scheme_id=s, name=name[s], kind="apply", needed_for=[], where=BY_ID[s]["application_steps"][lang][0])
              for s in selected]

    # One document list for the "apply" steps. Index i lines up across languages in the dataset.
    groups: dict[str, dict] = {}
    for sid in selected:
        docs = BY_ID[sid]["required_documents"]
        for en_text, local in zip(docs["en"], docs[lang]):
            g = groups.setdefault(_group(en_text), {"text": local, "for": []})
            if len(local) > len(g["text"]):
                g["text"] = local  # keep the most demanding wording ("Aadhaar of all family members")
            if name[sid] not in g["for"]:
                g["for"].append(name[sid])
    documents = sorted(groups.values(), key=lambda g: -len(g["for"]))  # shared papers first
    return Plan(steps=steps, documents=[Document(text=g["text"], for_=g["for"]) for g in documents])
