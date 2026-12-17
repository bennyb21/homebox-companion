"""Real ASGI research review; only Homebox/provider boundaries are synthetic."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from homebox_companion.core.config import Settings
from homebox_companion.research import Claim, ResearchResult, Source
from server.app import create_app
from server.dependencies import get_verified_gateway

TYPE = "00000000-0000-4000-8000-000000000010"
TEMPLATE = "00000000-0000-4000-8000-000000000020"
BODY: dict = {
    "draft_id": "draft-1",
    "revision": "rev-1",
    "entity_type_id": TYPE,
    "template_id": TEMPLATE,
    "identity": {"identifier_kind": "part_number", "identifier_exact": "AB-123", "identity_confirmed": True},
    "current_values": {"Specifications": "", "Condition": "keep"},
}


@pytest.fixture
def harness(tmp_path, monkeypatch):
    from homebox_companion.core import persistent_settings

    monkeypatch.setattr(persistent_settings, "SETTINGS_FILE", tmp_path / "settings.yaml")
    app = create_app(Settings(disable_update_check=True))
    gateway = SimpleNamespace(
        access=SimpleNamespace(identity_scope="user1", group_id="group1"),
        list_groups=AsyncMock(return_value=[{"id": "group1"}]),
        get_capture_profile=AsyncMock(
            return_value={
                "entity_type": {"id": TYPE},
                "template": {"id": TEMPLATE, "fields": [{"id": "field-1", "name": "Specifications", "type": "text"}]},
            }
        ),
    )
    app.dependency_overrides[get_verified_gateway] = lambda: gateway
    app.state.research_provider = SimpleNamespace(
        configured=True,
        research=AsyncMock(
            return_value=ResearchResult(
                status="matched",
                sources=[Source(url="https://example.com/spec", title="Synthetic")],
                claims=[Claim(field="specifications", value="Steel", source_urls=["https://example.com/spec"])],
            )
        ),
    )
    return app, gateway


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["disabled", "nontext", "duplicate", "foreign"])
async def test_rejected_lookup_never_calls_provider(harness, mode):
    app, gateway = harness
    expected = 400
    if mode == "disabled":
        app.state.research_provider.configured = False
        expected = 503
    if mode == "nontext":
        gateway.get_capture_profile.return_value["template"]["fields"][0]["type"] = "number"
    if mode == "duplicate":
        gateway.get_capture_profile.return_value["template"]["fields"] *= 2
    if mode == "foreign":
        gateway.access.group_id = "not-member"
        expected = 404
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
        result = await client.post("/api/research/lookups", json=BODY)
    assert result.status_code == expected
    app.state.research_provider.research.assert_not_awaited()


@pytest.mark.asyncio
async def test_durable_job_api_explicit_apply_readback_and_idempotency(harness, tmp_path):
    import asyncio
    from copy import deepcopy

    app, gateway = harness
    app.state.research_db_path = tmp_path / "research.sqlite3"
    current = {
        "id": "item1",
        "name": "Synthetic",
        "entityType": {"id": TYPE},
        "fields": [{"id": "native1", "name": "Specifications", "type": "text", "textValue": ""}],
        "purchasePrice": 42,
        "tags": [],
    }
    gateway.get_current_user = AsyncMock(return_value={"id": "user1"})
    gateway.get_item = AsyncMock(side_effect=lambda _: deepcopy(current))

    async def update(_, payload):
        current.update(payload)
        return deepcopy(current)

    gateway.update_item = AsyncMock(side_effect=update)
    body = {"item_id": "item1", "identity": BODY["identity"], "idempotency_key": "same-key"}
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
            created = await client.post("/api/research/jobs", json=body)
            assert created.status_code == 202, created.text
            id_ = created.json()["id"]
            again = await client.post("/api/research/jobs", json=body)
            assert again.json()["id"] == id_
            conflict = await client.post(
                "/api/research/jobs", json=body | {"identity": BODY["identity"] | {"identifier_exact": "OTHER-1"}}
            )
            assert conflict.status_code == 409
            for _ in range(100):
                result = await client.get(f"/api/research/jobs/{id_}")
                if result.json()["state"] == "matched":
                    break
                await asyncio.sleep(0.01)
            assert result.json()["state"] == "matched", result.text
            gateway.update_item.assert_not_awaited()
            applied = await client.post(f"/api/research/jobs/{id_}/apply", json={"selected": [0]})
            assert applied.status_code == 200, applied.text
            assert (await gateway.get_item("item1"))["fields"][0]["textValue"] == "Steel"
            assert current["fields"][0]["id"] == "native1"
            assert current["purchasePrice"] == 42
            assert (await client.post(f"/api/research/jobs/{id_}/apply", json={"selected": [0]})).status_code == 409
            app.state.research_provider.research.assert_awaited_once()
    finally:
        if hasattr(app.state, "research_jobs"):
            await app.state.research_jobs.close()


@pytest.mark.asyncio
async def test_lookup_explicit_adoption_and_fresh_template(harness):
    app, gateway = harness
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
        lookup = await client.post("/api/research/lookups", json=BODY)
        assert lookup.status_code == 200, lookup.text
        data = lookup.json()
        assert data["proposals"][0]["current"] == ""
        assert data["proposals"][0]["name"] == "Specifications"
        assert "Condition" not in str(data["proposals"])
        assert app.state.research_provider.research.call_args.args[0].manufacturer is None
        apply_body = {
            "receipt": data["receipt"],
            "selected": [0],
            "current_values": BODY["current_values"],
            "draft_id": "draft-1",
            "revision": "rev-1",
        }
        adopted = await client.post(f"/api/research/lookups/{data['id']}/apply", json=apply_body)
        assert adopted.status_code == 200, adopted.text
        assert adopted.json()["patch"] == {"Specifications": "Steel"}
        gateway.get_capture_profile.return_value["template"]["fields"][0]["type"] = "number"
        stale = await client.post(f"/api/research/lookups/{data['id']}/apply", json=apply_body)
        assert stale.status_code == 409


@pytest.mark.asyncio
async def test_scope_and_user_edits_are_protected(harness):
    app, gateway = harness
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
        response = await client.post("/api/research/lookups", json=BODY)
        assert response.status_code == 200, response.text
        url = f"/api/research/lookups/{response.json()['id']}/apply"
        body = {
            "receipt": response.json()["receipt"],
            "selected": [0],
            "current_values": {"Specifications": "new manual", "Condition": "keep"},
            "draft_id": "draft-1",
            "revision": "rev-1",
        }
        assert (await client.post(url, json=body)).status_code == 409
        gateway.access.identity_scope = "user2"
        assert (await client.post(url, json=body)).status_code == 404
        gateway.access.group_id = "foreign"
        assert (await client.post("/api/research/lookups", json=BODY)).status_code == 404


@pytest.mark.asyncio
async def test_real_adapter_business_diagnostic_survives_asgi_without_attestation(harness):
    from pydantic import SecretStr

    from homebox_companion.core.persistent_settings import ModelProfile
    from homebox_companion.research import OpenAIResponsesResearchProvider, ResearchPolicy

    app, _ = harness
    calls = []

    def respond(request):
        calls.append(request)
        return httpx.Response(
            200,
            headers={"x-request-id": "req_0123456789abcdef"},
            json={
                "id": "resp_synthetic",
                "object": "response",
                "created_at": 1,
                "model": "gpt-6-luna",
                "status": "incomplete",
                "incomplete_details": {"reason": "max_output_tokens"},
                "output": [],
            },
        )

    app.state.research_provider = OpenAIResponsesResearchProvider(
        ResearchPolicy(enabled=True, profile_name="test"),
        ModelProfile(name="test", model="gpt-6-luna", api_key=SecretStr("SYNTHETIC")),
        transport=httpx.MockTransport(respond),
    )
    body = BODY | {"identity": {k: v for k, v in BODY["identity"].items() if k != "identity_confirmed"}}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
        response = await client.post("/api/research/lookups", json=body)
    assert response.status_code == 200
    result = response.json()
    assert result["result"]["status"] == "failed"
    assert result["result"]["diagnostic"]["code"] == "response_incomplete"
    assert result["result"]["diagnostic"]["request_id"] == "req_0123456789abcdef"
    assert result["proposals"] == [] and len(calls) == 1


@pytest.mark.asyncio
async def test_completed_lookups_release_capacity_and_first_review_survives_restart(harness):
    app, gateway = harness
    gateway.update_item = AsyncMock()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
        responses = [await client.post("/api/research/lookups", json=BODY) for _ in range(12)]
    assert all(r.status_code == 200 for r in responses)
    assert not app.state.active_lookups
    first = responses[0].json()
    assert "Condition" not in first["receipt"] and "AB-123" not in first["receipt"]
    restarted = create_app(Settings(disable_update_check=True))
    restarted.dependency_overrides[get_verified_gateway] = lambda: gateway
    url = f"/api/research/lookups/{first['id']}/apply"
    body = {k: BODY[k] for k in ("draft_id", "revision", "current_values")} | {
        "receipt": first["receipt"],
        "selected": [0],
        "edits": {"0": "Reviewed steel"},
    }
    async with httpx.AsyncClient(transport=httpx.ASGITransport(restarted), base_url="http://test") as client:
        for invalid in [first["receipt"].replace("Specifications", "Other"), responses[1].json()["receipt"], "invalid"]:
            assert (await client.post(url, json=body | {"receipt": invalid})).status_code == 404
        assert (await client.post(url, json=body | {"draft_id": "other"})).status_code == 409
        assert (await client.post(url, json=body | {"selected": [-1]})).status_code == 400
        assert (await client.post(url, json=body | {"edits": {"1": "wrong"}})).status_code == 400
        result = await client.post(url, json=body)
        assert result.status_code == 200, result.text
        assert result.json()["patch"] == {"Specifications": "Reviewed steel"}
        gateway.access.group_id = "group2"
        gateway.list_groups.return_value.append({"id": "group2"})
        assert (await client.post(url, json=body)).status_code == 404
    gateway.update_item.assert_not_awaited()
    assert app.state.research_provider.research.await_count == 12


@pytest.mark.asyncio
async def test_invalid_key_prevents_paid_lookup(harness, tmp_path):
    app, _ = harness
    path = tmp_path / "draft-review.key"
    path.write_bytes(b"truncated")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
        assert (await client.post("/api/research/lookups", json=BODY)).status_code == 503
    app.state.research_provider.research.assert_not_awaited()
    assert path.read_bytes() == b"truncated"
    assert not app.state.active_lookups
