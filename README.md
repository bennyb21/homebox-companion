<div align="center">
  <img src=".github/assets/images/homebox-companion-icon.png" height="160" alt="Homebox Companion logo">
</div>

# Homebox Companion — bennyb21 fork

An independent fork of **[Duelion/homebox-companion](https://github.com/Duelion/homebox-companion)**, based on upstream **v3.2.2**. Thank you to Duelion and the upstream maintainers and contributors for the original application and the foundation this work builds on.

This fork focuses on **native Homebox templates, optional product research, and a German/English capture interface**. It is intended for turning photos of tools, parts, equipment, and other possessions into useful inventory records—not just photo captions.

> An unofficial companion to [Homebox](https://github.com/sysadminsmedia/homebox), not affiliated with the Homebox project. Fork releases and support are separate from the original Companion project; `0.6.0` is a fork version, not an upstream version.

## What is different in this fork?

| Fork addition | What it does |
| --- | --- |
| **Native Homebox capture profiles** | Uses existing Homebox item/entity types, their default templates, field names, and defaults. Let capture suggest a type or select one manually, then review and edit its native custom fields. Currently limited to **text-field templates**, not all native field types. |
| **Whole-item product research** | An explicit **Research this item** action uses the item's photos and product context, rather than requiring a separate part-number search form. A separately assigned OpenAI Responses web-search profile proposes additional product data. Research is off until configured and enabled. |
| **Inventory-oriented descriptions** | Capture and research prompts ask for the item's function and supported technical specifications, with names and units—not a narration of its packaging. Research can populate native manufacturer and model-number fields as well as supported template fields. These remain AI suggestions to review. |
| **Editable, selective adoption** | Edit research proposals, select individual fields, or select/clear all, including folded unchanged fields. Source links and uncertainty stay visible. Applying proposals to a draft is separate from saving it; saved-item research also requires an explicit apply action. |
| **German/English UI** | The interface language is a browser-local preference, independent of AI output language. Switching it does not translate inventory data, change Homebox field names, reset drafts, or start another AI request. |
| **Draft and photo recovery** | Retains draft data and original photos for interrupted submissions. Attachment uploads are checked by reading back Homebox membership and the uploaded bytes; uncertain results remain visible, with original-photo downloads and known-item links for manual recovery. |

### What comes from upstream?

The original **photo → AI detection → review → Homebox** workflow, AI chat with approval for inventory changes, location browsing and QR scanning, tags, multi-image capture, configurable AI fields, and the Python/Svelte application are upstream work. This fork extends that foundation; it does not claim those features as its own invention.

## Basic workflow

1. **Connect to Homebox** and choose a collection and location. A configured Homebox API key bypasses the login screen; otherwise use Homebox username/password login.
2. **Choose a capture profile.** Automatic suggestion uses existing Homebox types. Select a type yourself when needed, or choose **Default (no capture profile)** for the legacy path.
3. **Take or upload photos.** By default, multiple photos are views of **one item**. Use **Next item** for a new group, or turn on **One item per photo** for one view per item; this is not object splitting within each photo.
4. **Analyze or fill in manually, then review.** Check the item, quantities, identifiers, native fields, and description. Navigating back or visiting Settings does not automatically reanalyze the draft.
5. **Optionally research product data** for a supported native-template item. Choose **Research this item**, review the proposals and sources, edit/select fields, and explicitly adopt them. Capture and saving work without research.
6. **Save to Homebox.** If creation or a photo upload has an uncertain outcome, inspect the linked item and retained originals rather than blindly submitting again.

Already-saved items can also be selected for research from the research page. Jobs may finish while the browser is closed, but they **never apply results automatically**. See [product research](docs/product-research.md) for the workflow and restart behavior.

## Quick start

You need a running [Homebox](https://github.com/sysadminsmedia/homebox) instance, Docker Compose, a modern browser, and a provider API key with access to a suitable vision model. OpenAI is the primary provider path; other capture/chat providers are experimental. See [Homebox compatibility](docs/homebox-compatibility.md) for version-specific details.

### Test image

The test image for this version is **`ghcr.io/bennyb21/homebox-companion:0.6.0`** for **`linux/amd64`**. Pin `0.6.0` to stay on this version. **`garage-test`** moves with new test builds. This fork does not advertise an ARM64 image or a `latest`/`stable` tag.

**New in 0.6.0:** Capture several items with multiple views each. Start a new group with **Next item**, or add another view to an earlier one. [Fill in manually](docs/native-capture.md#fill-in-manually) to skip vision or complete missing groups without reanalyzing successful ones. On mobile, compare identifiers and research suggestions, then [step back](docs/research-ui.md#comparing-suggestions-and-stepping-back) without losing edits or repeating a lookup.

[Local draft recovery](docs/research-ui.md#resuming-a-local-draft-052) includes photos, edited suggestions and selection. Publishing a new image does not update an existing installation.

### Docker Compose

For a new installation, use the repository's [`docker-compose.yml`](docker-compose.yml), or save the following as **`docker-compose.yml`**.

**Already running Companion? Keep your existing volume or bind mount.** This new-install example uses a named volume; replacing an existing `./homebox-companion-data:/app/data` mount would hide your existing settings and research data, not migrate them.

```yaml
services:
  homebox-companion:
    image: ghcr.io/bennyb21/homebox-companion:0.6.0
    platform: linux/amd64
    container_name: homebox-companion
    restart: always
    environment:
      HBC_LLM_API_KEY: ${HBC_LLM_API_KEY:?Set HBC_LLM_API_KEY in .env}
      HBC_HOMEBOX_URL: ${HBC_HOMEBOX_URL:?Set HBC_HOMEBOX_URL in .env}
      HBC_HOMEBOX_API_KEY: ${HBC_HOMEBOX_API_KEY:-}
      HBC_LLM_MODEL: ${HBC_LLM_MODEL:-gpt-5.6-luna}
      HBC_LLM_TIMEOUT: ${HBC_LLM_TIMEOUT:-120}
      HBC_AI_REQUEST_TIMEOUT: ${HBC_AI_REQUEST_TIMEOUT:-}
    ports:
      - "8000:8000"
    volumes:
      - companion-data:/app/data
volumes:
  companion-data:
```

Create a private **`.env`** beside it, replacing the placeholders:

```dotenv
HBC_LLM_API_KEY=replace-with-your-provider-api-key
HBC_HOMEBOX_URL=https://homebox.example.com
# Optional: select a vision-capable model available to your API account.
# HBC_LLM_MODEL=your-exact-model-id
# Optional: a Homebox-issued key, NOT the provider API key.
HBC_HOMEBOX_API_KEY=
```

The Compose example preserves the application's existing bootstrap model default; it is **not a price or quality recommendation**. Set `HBC_LLM_MODEL` for your account, or edit the Primary profile in Settings before analysis. Keep `.env` and saved credentials out of Git.

```bash
docker compose up -d
```

Open **`http://localhost:8000`**. This publishes port 8000 on the host; restrict network/proxy access before making it available to others, especially in API-key mode.

Homebox must be reachable **from the container**. On a shared Docker network, use the Homebox service name, such as `http://homebox:7745`. `localhost` inside Companion means the Companion container, not the host. Docker Desktop supports `host.docker.internal`; native Linux needs an [extra host mapping](docs/deployment.md#connecting-to-host-services).

A Compose `.env` file supplies interpolation values; it does not pass every variable into the container. Add other settings explicitly to `environment` or use `env_file`. Recreate the service after changing server environment values:

```bash
docker compose up -d --force-recreate
```

### Homebox access and shared settings

Create a Homebox key under **Profile → API Keys** if you want direct entry. With `HBC_HOMEBOX_API_KEY` set, **everyone who can reach Companion acts as that key's Homebox owner**: there is no separate Companion login or Homebox logout action. The key stays server-side. Use a dedicated Homebox identity with the intended permissions and control access through your network or reverse proxy.

With the key missing or blank, Homebox username/password login remains available. An invalid or expired configured key produces a connection error, not a fallback password prompt. Check its expiry and rotate it as described in the [deployment guide](docs/deployment.md#homebox-api-keys-and-access).

Settings, model profiles, and logs are shared and accessible through the existing authenticated Homebox-identity policy; there is no separate Companion administrator role. Logs may contain inventory details—review them before sharing.

## Persistence and model configuration

### Where data lives

- **Homebox** stores inventory items, native types/templates, and successfully saved attachments.
- **`/app/data`** stores Companion model profiles, settings, field preferences, the private draft review signing key, and the saved-item research job database. Keep the volume across container replacement and include it in backups. Saved settings may contain provider credentials.
- **Browser storage** retains capture drafts and original photos for recovery. It is not a server backup or cross-device sync; clearing browser data can remove them.

See [persistent settings](docs/deployment.md#persistent-settings) and the [research backup notes](docs/product-research.md#backup-and-rollback). Run a single application worker for chat and research.

### Capture/chat and research are separate assignments

Capture and chat use the **Primary** model profile and optional **Fallback**. Saved profiles take precedence over environment bootstrap values; changing `HBC_LLM_MODEL` does not replace an already-saved Primary profile. Use **Settings → AI Models** to edit it and **Settings → About → Show Details** to inspect the effective assignments.

Product research is **off by default**. In **Settings → Product research**, select an eligible OpenAI profile and enable it. You can reuse a compatible existing credential or create a dedicated **Research** profile with a different model without changing capture/chat. Editing a shared Primary profile does affect both uses. Saving settings or enabling research does not start a search.

Capture/chat call providers through [LiteLLM](https://docs.litellm.ai/docs/providers). Photo analysis needs vision support; chat needs reliable tool calls. Other providers and local models are experimental, and success with capture does not establish chat compatibility. A local model server must also be reachable from the Companion container.

Research currently uses **OpenAI Responses with hosted web search at the official OpenAI endpoint**, not arbitrary gateways or the capture fallback pool. Its model must be eligible and available to your API account. See [model profiles and credential sources](docs/model-configuration.md) and [research configuration](docs/product-research.md#configuration-existing-settings-permissions).

### Language, costs, and data sent to providers

- **UI language** is a local Deutsch/English choice. **AI output language** is a separate setting used by capture and research; changing the interface does not translate existing inventory.
- Analysis sends photos and relevant context to the configured AI provider. Explicit product research sends associated photos and product context to OpenAI; review them for private information before searching.
- Provider API usage is billed separately from ChatGPT/Codex subscriptions. Model, image size, context, automatic type/extraction passes, and web-search usage affect cost. See [OpenAI's current API pricing](https://openai.com/api/pricing/) or your provider's official pricing. No fork-wide per-item cost benchmark is claimed.
- Research has bounded request limits, but these are **not a monetary spending cap**. An interrupted request may already have incurred costs and is not automatically retried.

The [environment reference](.env.example) covers additional settings such as timeouts, image quality, output instructions, upload limits, and optional Homebox label printing. Saved photo quality controls Homebox uploads, not the detail sent to AI analysis.

## Current limitations

- **Native capture supports text-field templates only.** Ambiguous type selection asks for a manual choice. AI correction and AI merge are unavailable for native-profile items; edit fields manually. Legacy correction remains available.
- **Research is for supported native-template items**, with a limited set of technical custom-field mappings—not arbitrary field enrichment. Proposals and source links are aids to review, not independently verified facts or certified vehicle fitment, installation, or safety approval.
- **Uncertain saves need manual inspection.** Attachment verification confirms bytes observed at that time, not future durability or exactly-once delivery. There is no automatic attachment repair/retry; retained photos and known item links help you recover without silently duplicating inventory.
- **Compatibility is scoped.** The inherited core compatibility matrix and fork-specific Homebox 0.27.1 checks are documented separately. They do not establish support for every Homebox version, native field type, provider, or physical device. This remains a test-oriented fork, not a blanket production-readiness claim.

## Documentation

- [Native capture profiles and interrupted submissions](docs/native-capture.md)
- [Product research, saved-item jobs, and adoption](docs/product-research.md)
- [Capture/research UI, photo grouping, and languages](docs/research-ui.md)
- [Attachment verification and recovery](docs/attachment-persistence.md)
- [Homebox compatibility](docs/homebox-compatibility.md)
- [Deployment, persistent settings, and troubleshooting](docs/deployment.md)
- [Model configuration and credential sources](docs/model-configuration.md)
- [Environment variables](.env.example)
- [Development tests and their evidence boundaries](tests/README.md)
- [Frontend architecture](docs/frontend-architecture.md)

## Development and feedback

Please report fork-specific problems and propose changes in **[bennyb21/homebox-companion](https://github.com/bennyb21/homebox-companion/issues)**. Include the fork image/version and a minimal reproduction, without keys, private photos, or unreviewed logs. The original project's maintainers are not responsible for this fork's changes. If a problem also reproduces upstream, an appropriately scoped upstream report or contribution is welcome.

For source work, use the repository's Python/Node versions and locked dependencies:

```bash
uv sync --locked
npm --prefix frontend ci
uv run prek install
```

Python requires 3.14+; the current frontend build uses Node 26.12.1. See the [testing guide](tests/README.md) for focused checks, browser tests, and disposable Homebox fixtures. Source checks are not a substitute for testing the image you deploy. No dependency or image-release status is implied by this README update.

## Acknowledgments and license

- **[Duelion and the Homebox Companion contributors](https://github.com/Duelion/homebox-companion)** created the original application. This fork preserves that lineage and builds on their capture workflow, chat, integrations, and UI. You can support the **original upstream author** through [Duelion's Buy Me a Coffee](https://buymeacoffee.com/duelion); that link does not fund this fork.
- **[Homebox and its contributors](https://github.com/sysadminsmedia/homebox)** provide the inventory system this companion connects to.
- Thanks also to **[LiteLLM](https://docs.litellm.ai/)**, **[FastAPI](https://fastapi.tiangolo.com/)**, **[SvelteKit](https://svelte.dev/docs/kit)**, and their contributors, and to **[OpenAI](https://openai.com/)** for the provider APIs used by the OpenAI integration.

This fork retains the existing **GNU GPL v3.0-or-later** licensing and upstream copyright/attribution notices. See [LICENSE](LICENSE). Fork changes do not relicense the original work or imply endorsement by its authors.
