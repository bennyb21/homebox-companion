# Attachment persistence and recovery

Homebox 0.27.1 can return HTTP 201 with unchanged entity detail after an attachment
save error. Companion does not treat that response as a successful photo upload.
This is a client safety boundary, **not a fix for Homebox's database error**.

## Upload contract

`HomeboxClient.upload_attachment` uploads once and returns a receipt dictionary;
`upload_attachment_typed` returns `AttachmentReceipt`. The native response's
outer `id` is the **entity ID**, never the newly created attachment ID. Library
call signatures remain compatible, including non-photo manual/warranty uploads;
return values now deliberately describe verification rather than raw native JSON.

Capture accepts optional multipart `attempt_id`, `slot`, and `original_filename`.
The capture UI supplies a random UUID and ordered slot only after checkpointing
the known item identity, original photos, manual fields and attempt in IndexedDB.
Legacy API/library callers may omit them; the server generates a correlation UUID.
Such callers must independently retain their originals and must not replay an
uncertain write. Companion's capture checkpoint is not a server-side job queue.

For the **actual bytes after server compression**, the shared client:

1. Freezes credential/group headers and freshly reads the exact entity.
2. Validates its identity, attachment-list schema and unique attachment UUIDs.
3. Rejects a marker already present before dispatch without another POST.
4. Uploads once, using `safe_original_stem__hbc_<UUID>.<extension>` as the native
   attachment name. No existing attachment is renamed; no bytes are changed to
   manufacture uniqueness. No `primary` mutation is added.
5. Requires one fresh row with the exact correlated title, intended type and MIME
   in the POST entity detail and a separate fresh GET of that same entity.
6. Streams the original blob from an internally constructed attachment-ID URL,
   with bounded size, exact length/MIME and SHA-256 checks. Returned storage paths
   are never followed and redirects are disabled.
7. Checks entity membership once more, then returns `verified`, `entity_id`,
   `attachment_id`, `attempt_id`, `slot`, `original_filename`, `title`,
   `mime_type`, `byte_length`, and `sha256`.

A preflight failure is `ATTACHMENT_NOT_DISPATCHED`. Any uncertainty after dispatch
is `ATTACHMENT_PERSISTENCE_UNCONFIRMED`; the capture route returns HTTP 409 with
safe known identifiers. Neither outcome authorizes automatic retry. Transport
loss between Companion and the browser also remains unconfirmed.

## Recovery

Attachment POSTs have neither the former three-attempt retry nor authentication
refresh/replay. The UI requires a matching typed receipt and checkpoints it
before advancing. Primary or additional uncertainty stops the remaining photos
for that item. **It never deletes or recreates the known item.**

Partial drafts retain original photos, order, manual fields, known item IDs,
per-slot attempt states and received receipts. Interrupted `in_flight` becomes
`unconfirmed` on recovery. Earlier drafts without photo-attempt fields remain
readable but their success claim is not promoted to verified completion; a known
created ID cannot become a retryable creation. Present receipts are checked against
the known entity, exact attempt UUID, ordered slot, original filename and retained
photo list, as well as shape, MIME, length/hash syntax and duplicate identities.
Inconsistent records remain partial/unconfirmed. This checks declared consistency,
not cryptographic authenticity of arbitrary browser storage.

Reset invalidates the active submission run, including late catch/finally and
checkpoint callbacks. A collection switch preserves the old scope's durable
in-flight record without letting its completion mutate or persist the new scope.
Explicit submission checkpoints require their own acknowledged durable write;
a superseded save fails closed even while the shared visual indicator says Saving.
Debounced autosave scheduling and the late-terminal guard are unchanged.

The summary/success view offers original-photo downloads and the known Homebox
item link. Repair is manual: inspect Homebox first because an unconfirmed photo
may already have committed. There is no background reconciliation or in-app
photo-retry action. Starting fresh explicitly warns before discarding recovery
records. Logout/expiry of authentication preserves the scoped draft. Uncertain
write drafts do not expire under ordinary seven-day cleanup, and another scan
cannot overwrite that scoped recovery row without an explicit discard.

## Limits

The unique suffix is visible in Homebox's **new attachment filename**. Original
filenames remain in the local draft/receipt. Browser storage can still be removed
by the user, browser eviction, disk failure or a reset outside Companion.

A receipt proves bytes and membership **observed at verification time**. It is
not atomic exactly-once delivery, an idempotency constraint, a future-persistence
promise, or a claim about power-loss durability. Another client may delete the
photo immediately afterwards. A manual repeat or deliberately copied marker can
still create duplicates. A lost receipt is not recreated by recompressing a photo
after restart. Existing compression/quality behavior is unchanged.

## Evidence boundaries

- `tests/test_attachment_persistence.py`: retained native false-201 replay,
  correlation/schema/readback failures and actual post-compression hashing.
- `tests/test_attachment_submission.py` with
  `frontend/tests/attachment-submission-probe.js`: production submission through
  actual ASGI and real Homebox transport; native grouped same-name/same-byte
  uploads and explicitly labelled false-201 fault injection.
- `tests/test_attachment_image_fullstack.py` and
  `frontend/tests/fullstack/attachment-guard.spec.ts`: real browser → served
  Companion HTTP → loopback proxy → isolated native Homebox. Normal same-name,
  same-byte photos require typed receipts and independent original-byte/hash
  readback. Primary/additional false-201 cases inject unchanged native entity
  detail only at the Homebox HTTP boundary. A separate case loses a real verified
  Companion receipt after native persistence. Each proves one item POST, no
  DELETE, bounded per-slot dispatch, retained originals/known ID and no replay
  after reload and explicit Location → Resume Session recovery.
- Frontend unit/browser tests: no replay/delete, durable attempts and receipts,
  recovery, original download, explicit discard and seven-day retention.

`test_attachment_submission.py` is always **source ASGI**, even when
`TEST_COMPANION_IMAGE` is set. It is not image acceptance. The new served-HTTP
suite honors that variable by running the selected image's **default production
CMD**, built-in backend and built-in static frontend. It mounts only disposable
`/app/data`, never application source, pytest or a test entrypoint. The vision
provider is synthetic loopback HTTP, but SDK and application construction remain
real. Image ID is recorded on successful acceptance. Without the variable this
same suite exercises source, which must not be reported as an image pass.

CI requires both suites before sealing the already-built image and uploads
attempt-qualified evidence even on failure. During the original 0.3.0 work,
local integration exercised all four served-source cases and the seven existing
native tests. The unchanged released 0.2.0 image was used only as a negative
control: the actual production CMD launched successfully and the new test
rejected its missing `verified` receipt. That historical control was not acceptance
of a new 0.3.0 image, and no image was rebuilt or retagged for it. For the current
published fork image, see the [README](../README.md#published-test-image).

Reloading the success URL without an in-memory result shows **Submission status
unavailable**, never a generic verified-success claim. After authentication and
collection verification, **Resume Session** opens the same scoped retained draft
with its warnings, known-item links and original downloads. Resume performs no
upload, inventory creation or provider request. Scan/Location remains an alternate
entry point. A fully verified in-memory result retains its success actions; no new
submission-history feature is introduced.

Run live tests only against disposable fixtures with
`TEST_HOMEBOX_VERSION=0.27.1`, and select `-m live`. Fresh artifact directories are
required. The native image remains pinned; no Homebox fork or deployment is part
of this change. Review/audit source bindings must be updated by the integrator
only after independent review of the combined candidate.
