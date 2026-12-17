"""Optional research review. Draft-bound suggestions; no automatic Homebox writes."""

import hashlib
import hmac
import json
import os
import secrets
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from homebox_companion import HomeboxGateway
from homebox_companion.core import persistent_settings
from homebox_companion.core.persistent_settings import get_settings
from homebox_companion.research import OpenAIResponsesResearchProvider, ProductContext, ProductIdentity, ResearchPolicy
from server.dependencies import get_verified_gateway

router = APIRouter(prefix="/research")
Gateway = Annotated[HomeboxGateway, Depends(get_verified_gateway)]

CORE_FIELDS = {
    "title": ("Name", "name"),
    "description": ("Description", "description"),
    "manufacturer": ("Manufacturer", "manufacturer"),
    "model_number": ("Model number", "model_number"),
}

# Deliberately small server-owned semantic vocabulary, not arbitrary model targets.
NATIVE_FIELDS = {
    "manufacturer": {"manufacturer", "hersteller"},
    "part_number": {"part number", "part number (oem)", "teilenummer"},
    "model_number": {"model number", "modellnummer"},
    "specifications": {"specifications", "technical specifications", "technische daten"},
    "vehicle_family": {"fahrzeugzuordnung", "vehicle family"},
}


def fingerprint(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class Lookup(BaseModel):
    model_config = ConfigDict(extra="forbid")
    draft_id: str = Field(min_length=1, max_length=100)
    revision: str = Field(min_length=1, max_length=100)
    entity_type_id: UUID
    template_id: UUID
    identity: ProductIdentity | None = None
    context: ProductContext | None = None

    @model_validator(mode="after")
    def require_context(self):
        if (self.identity is None) == (self.context is None):
            raise ValueError("Supply whole-item context or a legacy identity")
        return self

    current_values: dict[str, str] = Field(max_length=100)


class Adoption(BaseModel):
    receipt: str = Field(max_length=100_000)
    model_config = ConfigDict(extra="forbid")
    draft_id: str = Field(min_length=1, max_length=100)
    revision: str = Field(min_length=1, max_length=100)
    selected: list[int] = Field(max_length=8)
    edits: dict[str, str] = Field(default_factory=dict, max_length=8)
    current_values: dict[str, str] = Field(max_length=100)


def provider(request: Request):
    injected = getattr(request.app.state, "research_provider", None)
    if injected is not None:
        return injected
    config = get_settings()
    profile = next((p for p in config.llm_profiles if p.name == config.research_profile_name), None)
    return OpenAIResponsesResearchProvider(
        ResearchPolicy(enabled=config.research_enabled, profile_name=config.research_profile_name),
        profile,
        settings=config,
    )


async def scope(gateway: HomeboxGateway) -> tuple[str, str]:
    group = gateway.access.group_id
    if not group or group not in {g["id"] for g in await gateway.list_groups()}:
        raise HTTPException(404, "Collection unavailable")
    return gateway.access.identity_scope, group


def review_key() -> bytes:
    """One key per persistent data volume, never store the lookup or its photos."""
    path = persistent_settings.SETTINGS_FILE.parent / "draft-review.key"
    try:
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            try:
                fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            except FileExistsError:
                pass  # Another worker created the key. Never replace it.
            else:
                with os.fdopen(fd, "wb") as stream:
                    stream.write(secrets.token_bytes(32))
                    stream.flush()
                    os.fsync(stream.fileno())
        key = path.read_bytes()
        if len(key) == 32:
            return key
    except OSError:
        pass
    raise HTTPException(503, "Draft review storage unavailable")


def draft_hash(body: Lookup | Adoption) -> str:
    return fingerprint([body.draft_id, body.revision, body.current_values])


def signature(key: bytes, request: Request, owner: tuple[str, str], lookup_id: str, payload: str) -> str:
    settings = request.app.state.settings
    binding = fingerprint(["draft-v1", settings.api_url, settings.auth_mode, owner, lookup_id, payload])
    return hmac.digest(key, binding.encode(), "sha256").hex()


def core_proposals(result, context):
    return [
        {
            "name": CORE_FIELDS[claim.field][0],
            "target": CORE_FIELDS[claim.field][1],
            "current": getattr(context, claim.field),
            "value": claim.value,
            "source_urls": claim.source_urls,
            "evidence": claim.evidence,
        }
        for claim in result.claims
        if result.status == "matched" and claim.field in CORE_FIELDS
    ]


def proposals(result, profile, current, *, native_core=False):
    fields = (profile.get("template") or {}).get("fields", [])
    if any(f.get("type") != "text" for f in fields) or len({f["name"] for f in fields}) != len(fields):
        raise HTTPException(400, "Research requires an unambiguous native TEXT template")
    output = []
    if result.status != "matched":
        return output
    for claim in result.claims:
        # Whole-item clients have these native properties. Do not propose a duplicate
        # template field, but retain the template mapping for legacy identity clients.
        if native_core and claim.field in CORE_FIELDS:
            continue
        matches = [f for f in fields if f["name"].casefold() in NATIVE_FIELDS.get(claim.field, set())]
        if len(matches) == 1:
            field = matches[0]
            output.append(
                {
                    "name": field["name"],
                    "field_id": field.get("id"),
                    "current": current.get(field["name"], ""),
                    "value": claim.value,
                    "source_urls": claim.source_urls,
                    "evidence": claim.evidence,
                }
            )
    return output


@router.get("/capabilities")
async def capabilities(request: Request, gateway: Gateway):
    await scope(gateway)
    return {
        "enabled": provider(request).configured,
        "provider": "openai-responses",
        "max_tool_calls": 1,
        "notice": "Optional paid research. Sources require review. Capture/save does not depend on research.",
    }


@router.post("/lookups")
async def lookup(body: Lookup, request: Request, gateway: Gateway):
    owner = await scope(gateway)
    p = provider(request)
    if not p.configured:
        raise HTTPException(503, "Research is disabled or not configured")
    if not hasattr(request.app.state, "active_lookups"):
        request.app.state.active_lookups = {}
    active = request.app.state.active_lookups
    if len(active) >= 100 or sum(value == owner for value in active.values()) >= 10:
        raise HTTPException(429, "Too many concurrent lookups; retry when one finishes")
    # Reserve before the first preflight await, release on every exit including cancellation.
    id_ = str(uuid4())
    active[id_] = owner
    try:
        profile = await gateway.get_capture_profile(str(body.entity_type_id), str(body.template_id))
        # Validate template before a paid call, even when no result will match.
        from homebox_companion.research import ResearchResult

        proposals(ResearchResult(status="no_results"), profile, body.current_values)
        context = body.context or body.identity
        assert context is not None
        key = review_key()  # Fail before a paid request if we cannot seal the result.
        result = await p.research(context)
        mapped = proposals(result, profile, body.current_values, native_core=body.context is not None)
        if body.context is not None:
            mapped.extend(core_proposals(result, body.context))
        # Keep the original index-to-field mapping and defaults, not input images,
        # identities, source pages or unrelated draft fields. Edits travel separately.
        payload = json.dumps(
            {
                "entity_type_id": str(body.entity_type_id),
                "template_id": str(body.template_id),
                "draft_hash": draft_hash(body),
                "profile_hash": fingerprint(profile),
                "proposals": [{"name": p["name"], "target": p.get("target"), "value": p["value"]} for p in mapped],
            },
            ensure_ascii=False,
            separators=(",", ":"),
        )
        return {
            "id": id_,
            "draft_id": body.draft_id,
            "revision": body.revision,
            "result": result,
            "proposals": mapped,
            "receipt": signature(key, request, owner, id_, payload) + "." + payload,
        }
    finally:
        active.pop(id_, None)


@router.post("/lookups/{lookup_id}/apply")
async def adopt(lookup_id: UUID, body: Adoption, request: Request, gateway: Gateway):
    owner = await scope(gateway)
    seal, separator, payload = body.receipt.partition(".")
    if not separator or not hmac.compare_digest(
        seal.encode(), signature(review_key(), request, owner, str(lookup_id), payload).encode()
    ):
        raise HTTPException(404, "Review unavailable")
    review = json.loads(payload)
    profile = await gateway.get_capture_profile(review["entity_type_id"], review["template_id"])
    if draft_hash(body) != review["draft_hash"] or fingerprint(profile) != review["profile_hash"]:
        raise HTTPException(409, "Review is stale; compare current values again")
    if any(index < 0 or index >= len(review["proposals"]) for index in body.selected):
        raise HTTPException(400, "Invalid proposal selection")
    if any(k not in {str(i) for i in body.selected} or not v.strip() or len(v) > 1200 for k, v in body.edits.items()):
        raise HTTPException(400, "Invalid proposal edit")
    return {
        "draft_id": body.draft_id,
        "revision": body.revision,
        "patch": {
            review["proposals"][i]["name"]: body.edits.get(str(i), review["proposals"][i]["value"])
            for i in set(body.selected)
            if not review["proposals"][i].get("target")
        },
        "item_patch": {
            review["proposals"][i]["target"]: body.edits.get(str(i), review["proposals"][i]["value"])
            for i in set(body.selected)
            if review["proposals"][i].get("target")
        },
    }
