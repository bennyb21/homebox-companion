# Native capture profiles

New captures default to **Automatic suggestion**. Choose an existing Homebox item type to override it, or explicitly choose **Default (no capture profile)** for the legacy workflow. Homebox remains the source of types, default-template references, field names, and defaults. Only native text templates are supported; non-text templates are rejected before item creation.

Automatic mode first discovers objects and proposes one existing type ID per object. Unknown or ambiguous proposals stop analysis with a request for explicit selection and retry; they never select the first catalog entry. Each object with template fields then gets a separate, schema-specific extraction pass. A manual type bypasses classification.

Model-call budget per photo group **when using Analyze with AI**: explicit type = one detection call; automatic = one discovery/classification call plus one extraction call per object whose template has fields. Tests measure this using deterministic stubs, not paid inference. Real model accuracy and the ability to distinguish visually similar objects are not established by those tests. Photograph ambiguous objects separately.

## Fill in manually

With at least one photo, choose **Fill in manually** to open Review without a vision request. Each photo group starts with an empty name and quantity one. The chosen destination, photos, description, asset ID and any explicitly chosen text template carry over. Automatic suggestion does not guess a type here; select one in Review if needed. The app still reads Homebox settings and any selected profile. This is not an offline mode.

If only some groups returned results, **Fill in missing items** keeps the successful ones and adds a blank draft for each failed or empty group. Neither path retries analysis, starts research or creates inventory records. Confirm the named drafts, then submit from Summary.

## Review

Changing the type loads its current native default template. Existing values—including intentionally empty values—win over new defaults. Fields absent from the new template remain as additional text fields, with a notice; changing type never silently deletes them. Native references and values survive draft recovery.

AI correction and AI merge are deliberately unavailable for native-profile items. The review explains this and the client rejects these operations before a provider request. Edit the fields manually instead. The legacy correction workflow is unchanged.

## Interrupted submissions

Before sending a creation request, Companion checkpoints the draft and in-flight status. Returned IDs are checkpointed before attachment work. Repeated submission retries failed rows only, not known creations. Concurrent submissions/retries are guarded.

A lost response or recovered in-flight request requires manual reconciliation in Homebox rather than an automatic replay. These rows use the existing “needs attention”/partial-success presentation; that status is not proof that an unconfirmed item exists. Known partial creations retain their IDs. Incomplete drafts retain the original fields and photos even when the completion screen is shown. Starting a new scan explicitly resets that scan state.

Photo-upload failures follow the [attachment verification and recovery contract](attachment-persistence.md): a known item is not automatically deleted or recreated, and uncertain uploads are not replayed. Automatic completion of missing attachments on an existing item is not implemented; inspect and reconcile it in Homebox using the retained originals. Browser drafts are not a server backup or a cross-device exactly-once guarantee.
