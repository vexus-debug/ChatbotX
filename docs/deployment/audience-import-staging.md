# Private staging for Facebook audience imports

## Decision

The Facebook Marketing Messages audience import must not send file bytes through a Next.js Server Action. The browser uploads directly to the existing private S3-compatible object store using a short-lived presigned PUT URL. A server action receives only the staged upload ID and operation metadata.

Keep the existing 20 MiB application limit. Do not return a public URL for the staged object, and do not reuse the generic presigned-upload flow unchanged.

## Why the generic TemporaryFile delivery destination is not a drop-in

The existing TemporaryFile framework is designed for files delivered to a destination by a worker. Its state machine assumes the worker can safely retry a delivery proven not applied, or reconcile a possibly applied delivery by asking the destination to list the delivered file by a stable destination name.

Audience imports have different semantics:

- Creating an audience is a two-step external operation. Meta can create the audience before customer-row upload starts. The existing service deliberately returns a partial outcome and prevents a blind retry from creating a duplicate audience.
- Appending rows can partially apply during a Meta upload session. The existing service records received counts where possible and reports a partial result.
- A failed request can have an uncertain outcome, and customer data must not be sent a second time simply because a worker retried.
- There is no existing stable per-file destination identifier that can reliably reconcile every create/append operation.

Do not register audience imports as an ordinary TemporaryFile worker destination unless the destination contract is first extended to preserve these exact partial/unknown-outcome semantics.

## Required implementation

### 1. Dedicated staging record

Add a narrowly scoped database record for audience import staging. It must bind each upload to:

- A generated upload ID.
- The authenticated user and workspace.
- The intended operation (create or append).
- The target audience ID for append, or validated create metadata.
- A server-generated storage key under a private audience-import-staging/<workspaceId>/<uploadId> prefix.
- Declared filename, MIME type and byte size.
- Presigned expiry, verified ETag and verified byte size.
- A compare-and-set status and processing lease.
- A bounded expiry/cleanup deadline.

Do not store raw customer rows, access tokens, or uploaded file contents in PostgreSQL.

### 2. Presign endpoint

The endpoint must:

1. Require normal authenticated workspace permissions and confirm the workspace is servable.
2. Validate operation metadata, file extension, declared MIME type, and size (1 byte through 20 MiB).
3. For append, verify that the audience belongs to the same workspace before issuing a URL.
4. Generate the storage key on the server; never accept a caller-provided key.
5. Create the staging record before returning a five-minute presigned PUT URL.
6. Return only the upload ID, upload URL, expiry and maximum size. Never return a public URL.
7. Use a private object path and no public-read ACL.

### 3. Finalize and process

The finalize action must accept only the upload ID plus operation metadata needed by the existing service. It must:

1. Re-authenticate and re-check workspace ownership and operation permissions.
2. Claim the staging record with a compare-and-set transition so duplicate submissions cannot process the same upload concurrently.
3. Verify the object with S3 HEAD: existence, ETag, actual content length, declared size and accepted file type.
4. Reject mismatches and never trust client-supplied storage paths or object metadata.
5. Read the verified object on the server and pass its bytes to the existing facebookMarketingMessageAudienceUploadService.create or uploadMore path. Preserve the existing tabular parser, row limits, hashing, partial-upload accounting and error mapping.
6. Never log file contents, customer identifiers, raw Graph request/response bodies, or access tokens.
7. Settle the staging record as success, validation failure, partial outcome or unknown outcome. Unknown outcomes must not be automatically replayed.
8. Delete the staged object on every terminal path. If deletion fails, retain a cleanup record and retry deletion without reprocessing the audience operation.

### 4. Expiry and cleanup

A scheduled worker must expire abandoned presigns and delete their objects after the signed URL and a late-PUT safety interval have passed. Cleanup must be idempotent, bounded and independent of the user returning to the page. A delete before the late-PUT guard is not final: a late PUT can recreate the object, so the cleanup sweep must delete it again after the guard.

### 5. UI flow

The browser must:
- Request a presign using metadata only.
- PUT the file directly to the returned URL.
- Call finalize with the upload ID and create/append metadata.
- Show the existing success, invalid, partial and uncertain feedback states.
- Keep create mode locked after a partial or unknown outcome, as it does today.
- Never send the File object through a Server Action.

## Validation requirements

- Unauthorized user, wrong workspace, non-member and deleted workspace are rejected before a URL is issued.
- Append cannot target an audience in another workspace.
- 0-byte, over-20-MiB, wrong-extension, wrong-type and malformed files are rejected.
- Oversized objects and declared/actual size mismatches are rejected after HEAD verification.
- A caller cannot replace the storage key, replay a completed upload, or finalize another user's upload.
- Concurrent finalize requests result in one processing claim.
- Object deletion succeeds after success, parse failure, Graph rejection, partial upload and unknown outcome; failed deletes are retried without replaying Meta operations.
- Abandoned presigns are cleaned after URL expiry plus the late-PUT guard.
- Create/append behavior preserves existing partial-upload and uncertain-outcome guarantees.
- No customer PII or tokens appear in logs.
- The browser-to-Vercel request contains metadata only; file bytes travel directly to private object storage.

## Scope and safety

This is a source-code/database change only. Do not apply migrations to the connected live Supabase project and do not deploy as part of implementation. The migration must be validated against a disposable PostgreSQL 17 database before any production rollout.
