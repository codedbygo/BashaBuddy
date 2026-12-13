"""BhashaBuddy forms MCP server: lets any MCP client (Claude Desktop, Claude Code, the app's own agent)
find a scheme's real application form on a government website and read its fields.

Local:  cd backend && .venv/bin/python -m app.mcp_server            (stdio)
Hosted: mounted at /mcp by app.main when MCP_TOKEN is set (streamable HTTP, Authorization: Bearer <MCP_TOKEN>).
All tools are read-only. Logs go to stderr; stdout carries the protocol.
"""

import logging
import sys
import time
import uuid
from typing import Literal

from mcp.server.mcpserver import MCPServer
from mcp.types import ToolAnnotations
from pydantic import Field

from . import forms
from .assistant import SCHEMES

logging.basicConfig(stream=sys.stderr, level=logging.INFO)
log = logging.getLogger("bhashabuddy.mcp")

mcp = MCPServer("bhashabuddy-forms", instructions=(
    "Government application forms for Indian welfare schemes and certificates. "
    "Call list_services for scheme ids, find_official_form for the official PDF link, then read_form for its fields."))

READ_LOCAL = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
READ_WEB = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=True)


def _call(tool: str, fn, *args) -> dict:
    rid, started = uuid.uuid4().hex[:12], time.monotonic()
    try:
        return fn(*args)
    except forms.FormError as e:
        return e.as_dict()
    finally:
        log.info("tool.call request_id=%s tool=%s ms=%d", rid, tool, (time.monotonic() - started) * 1000)


@mcp.tool(title="List services", annotations=READ_LOCAL)
def list_services() -> dict:
    """Returns every scheme and certificate BhashaBuddy knows: id, English name and category.

    Use it first to get the scheme_id that find_official_form needs. It never fails and never goes online.
    """
    return {"services": [{"id": s["id"], "name": s["name"]["en"], "category": s["category"]} for s in SCHEMES]}


@mcp.tool(title="Find official form", annotations=READ_WEB)
def find_official_form(
    scheme_id: str = Field(description="Id from list_services, e.g. 'pm-ujjwala' or 'income-certificate'", max_length=64),
    state: str | None = Field(None, description="Indian state for state-run services, e.g. 'Telangana'. Omit for national schemes.", max_length=40),
) -> dict:
    """Returns the official application form PDF for a scheme: {url, title, source}. source is 'saved' (checked before) or 'search'.

    Searches only gov.in and nic.in sites, and only returns a link that downloads as a PDF. Use it before read_form.
    Do not use it for online-only services: it returns error no_form. Errors: not_found (unknown scheme_id),
    no_form, not_configured (server has no Claude key and the form is not saved yet), rate_limited (daily limit, retryable).
    """
    return _call("find_official_form", forms.find_official_form, scheme_id, state)


@mcp.tool(title="Read form fields", annotations=READ_WEB)
def read_form(
    url: str = Field(description="https link to a PDF on a gov.in or nic.in site, usually from find_official_form", max_length=500),
    language: Literal["en", "hi", "te", "ta", "kn", "mr", "ml"] = Field("en", description="Language for the spoken questions (English is always included)"),
) -> dict:
    """Returns the fields an applicant fills on that form: key, kind (text, digits, date, choice), the spoken question
    in English and the chosen language, page, and where the answer goes in PDF points (A4 is 595 x 842, top-left origin).

    private=true marks Aadhaar and bank numbers: never ask for those out loud. Reads the first 4 pages.
    Errors: invalid_input (not a government PDF link), no_text_layer (scanned PDF, boxes cannot be located),
    backend_unavailable (download failed, retryable), not_configured, rate_limited.
    """
    return _call("read_form", forms.read_form, url, language)


if __name__ == "__main__":
    mcp.run(transport="stdio")
