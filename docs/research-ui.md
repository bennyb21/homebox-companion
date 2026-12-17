# Research and capture UI

## Browser UI language

Settings → **UI language** selects Deutsch or English. The first supported browser
language is the default (English fallback); an explicit choice is stored only in
this browser. Switching does not reload the draft, call a provider, change AI output
language, or translate inventory values, native template/custom-field names,
identifiers or model names. App-owned core proposal labels are localized by target.
Backend/provider prose, logs and historical results remain literal; existing
event-created errors/toasts retain their original language until a new event.

## Photo grouping

The **One item per photo** switch starts off. Photos are grouped by item. After the first photo, use **Photo for item …** for another angle or **Next item** to photograph a different object. Uploads work the same way: **Upload as new item** starts one new group for the selected views, not one group per file. Use the options on an earlier card to add a detail there. Cancelling the picker creates no empty item. Each group is analyzed together or can be filled in manually.

Turning the switch on splits the photos into individual items, not multiple objects within a photo. Turning it off combines the photos again when capture settings are compatible. The item/photo count reflects the groups. Resuming a draft retains its mode and groups. Existing analysis must be explicitly discarded before changing inputs; navigation alone never reanalyzes.

**Saved photo quality — not AI input** expands storage-quality and close-up guidance. Changing stored photo quality does not promise more detail in AI input.

## Identifying similar items

Before submitting, compare the full item names, photos and quantities. The summary shows the manufacturer and part number when available, falling back to the model or serial number for identification. You can reopen an item to edit it without starting a new analysis.

For saved-item research, repeated names in the list show the asset ID and parent name when available. This may be a location or a container, not a full location path. If the labels still match, a distinguishing item ID is shown. These hints come from the listing; selecting an item does not start a search. The job still uses the original item ID.

## Comparing suggestions and stepping back

Check the item name and part, model or serial number above the draft suggestions. Tap a suggestion's heading to select it, or edit the value separately. The count includes folded unchanged fields. Expand **Show current value** to compare a long original text. Sources follow the comparison; open a link to check its origin. Selecting a field does not adopt it.

During a batch, **Previous item** reopens the preceding item with its edits and keeps the current draft. Reopening withdraws that item's earlier confirmation: confirm it again or skip it to leave it out of the summary. Resolve open suggestions first by adopting or discarding them. Moving between items neither repeats research nor submits to Homebox.

## Resuming a local draft (0.5.2)

When a recoverable draft exists in this browser for the current account and
collection, choose **Resume Session** or confirm **Discard draft** before
starting over. The card counts all photos, including additional views of the
same item. A different scan cannot replace or clear this saved draft on
autosave or reset. This does not merge concurrent edits of the same session.
Normal drafts still expire after seven days; [retained uploads](attachment-persistence.md)
with uncertain outcomes keep their existing protection.

While suggestions are open, the review footer shows the result or adopts the
selected fields. To proceed without them, choose **Discard suggestions**.
Adoption only changes the draft. Confirm the item, then submit from the summary.
Reloading a saved review restores the proposals, edits and checked fields for
that item without repeating a paid lookup. There is no separate adoption timer.
A completed review survives a Companion restart with the same data volume.
Adoption still needs a connection to recheck the account, collection and template.
If the review is unavailable or stale, keep the suggested text for comparison
and copy any needed values before discarding it. No fields are adopted on failure.

The separate saved-jobs page preserves edits and selections while refreshing
or completing another job **on the same page**, provided the item's proposal
list is unchanged. Those edits are not saved across a full page reload.

## Which research model is used?

The compact **profile · model** line beside item lookup comes from the canonical saved research assignment, not from a profile's name. **Research settings** opens Settings, where **Edit selected profile** opens the central AI Models editor for that profile. Settings also displays the effective assignment. **Return to item draft** returns to the retained review draft without starting research or confirming the item.

Settings always exposes the Research profile selector and **Edit selected profile** / **Create research profile**, even with only one eligible profile. An ineligible profile can be edited but cannot be enabled or saved as an active research selection. Actions wait for the central profile list to load. Profile changes received during a settings read trigger another read rather than leaving an old model displayed.

An existing Primary profile can also be selected for research without changing its capture role. Editing that shared profile's model affects both uses. To use a different research model, create a research-only profile; the editor defaults to Research and references an available shareable credential (or an available environment credential) without copying or displaying its key. Check the role and selection before saving. Merely editing or testing an Off profile does not activate it.

Model IDs are free text, preserved exactly. There is no automatic correction of model names. Reasoning options come from server metadata; absence of options does not diagnose an invalid key. Eligibility is not proof of account access. Technical reasoning/request-limit guidance is expandable.

## Explicit research and diagnostics

**Research this item** sends product context and associated photos only after the explicit click. There is no targeted number-search form or exact-number admission gate. The notice identifies possible API costs and absence of automatic inventory changes. Serial markings may be clues; review text/photos for private information before dispatch.

Research remains explicit. One expandable **OpenAI research · API costs may apply** notice identifies the provider and data boundary. Changed proposals appear first; unchanged fields are folded but remain editable/selectable. Short values use inputs and descriptions auto-size. Original proposal indices are retained for adoption. Sources and genuine ambiguity stay visible; missing citations do not discard usable suggestions. Edit/select/adopt or discard deliberately. Draft adoption is separate from saving. Existing stale-draft/photo and saved-item write-readback guards remain.

Failures remain visible rather than disappearing after five seconds. One outcome line is shown; the server-curated explanation, stable code and read-only, selectable/copyable diagnostic fields are expandable. It does not display arbitrary provider bodies or optional metadata. Legacy failures without a diagnostic have an unknown-cause explanation rather than guessing that a key is wrong. Incomplete, refused, no-result, and unknown outcomes are distinct. Unknown outcomes may have incurred costs and never trigger automatic retry.

## Tests are different tasks

- **Check API access** tests the named saved profile's access, not web research. The revised backend uses an exact-model metadata GET for official OpenAI profiles; other providers may retain a billable completion check. Read the returned message to see what passed.
- **Run research test** opens a product-context dialog (description, brand, markings or technical details) and an explicit **Run paid research test** click. It tests the named profile even when Off, without assigning it or changing inventory. A completed no-results response is not a successful product match.
- Opening, saving, selecting, enabling, and navigation do not start either test. Only one profile test can run at a time, and test POSTs disable automatic authentication replay.

## Integration and verification boundary

The frontend requires the revised backend identity/test contract: optional safe `diagnostic` on research and test responses, optional `research_result` on profile-test responses, and `test_kind: connection|research` with product context for research (legacy structured identity remains accepted). Incomplete/refused backend results may retain status `failed`; the UI recognizes `response_incomplete` / `response_refused` diagnostics. Older results without diagnostics remain readable. An old backend that requires `identity_confirmed` is not compatible with new lookup requests.

Browser UI regressions retain synthetic API fixtures. The additional
`research-asgi.spec.ts` harness forwards actual browser research/settings/profile-test
requests and responses through a fresh Python ASGI process, with Homebox/auth fixtures
and socket/DNS guards. Only final provider HTTP is replaced by MockTransport; the
production profile resolver, DTO validation, settings persistence, job service,
LiteLLM Responses handler and parser execute unchanged. It covers URL-location/trailing
citation markers, incomplete/refused/malformed/unsupported responses, no results,
ambiguous named-Off tests, canonical selection, explicit adoption, and retained drafts.
This is offline integration, not provider entitlement or live search quality evidence.

The separate isolated-Homebox fullstack suite uses real loopback HTTP and native item
readback/restart, with synthetic provider boundaries. Build before either browser run.
The 0.4.1 quality candidate retains the separate public-reference-photo probe
boundary: actual-provider checks are not owned-item photo or fitment acceptance.
Research uses the configured output language and native manufacturer/model adoption;
the profile test uses product context. Sources and genuine ambiguity remain visible
without generic per-suggestion notices.
Hosted source/image gates and protected manual approval remain required before publication.
