# Facebook Marketing Messages audience import staging

## Decision and implementation

Audience imports do not send file bytes through a Next.js Server Action. The browser uploads directly to the existing private S3-compatible object store using a short-lived presigned PUT URL. Server actions receive only file metadata and the staged upload ID.

The implementation reuses the existing TemporaryFile table with a dedicated facebookMarketingMessageAudienceImport purpose, workspace-scoped admission, private storage path, verified ETag, compare-and-set status transitions and the existing late-PUT-aware cleanup sweeper. The row metadata contains only create/append operation parameters; customer rows and access tokens are never stored in PostgreSQL.

The existing 20 MiB application limit is preserved. No public URL is returned for staged objects. The audience purpose is deliberately not delivered by the ordinary worker queue: its registered worker destination fails closed and classifies any accidental queue delivery as maybeApplied, so it cannot replay customer rows.

## Why the ordinary worker delivery is not used

Audience imports have two important differences from ordinary temporary-file delivery:

- Audience creation can succeed at Meta before the local row or upload is fully persisted.
- Appending rows can partially apply, and Meta does not expose a stable per-file destination identifier that can reconcile every uncertain append.

The builder finalizer claims an awaitingUpload row with a compare-and-set transition, verifies the object with S3 HEAD, then reads it with IfMatch against the verified ETag. It calls the existing audience service synchronously. A partial or uncertain Meta outcome is settled as outcomeUnknown and is never enqueued or replayed.

The worker destination is registered only so the existing expiry, lease-recovery and storage-cleanup sweeps can manage the new purpose. If an accidental queue submission occurs, the destination fails closed and settles maybeApplied; it never sends the rows.

## Upload flow

1. The authenticated builder action validates the workspace grant and operation metadata. Create also checks accepted ad-account terms and the connected Page; append verifies the audience belongs to the workspace.
2. The server creates a workspace-scoped TemporaryFile record and a five-minute private S3 presigned PUT URL. It returns the upload ID, URL, expiry and 20 MiB maximum.
3. The browser sends the file directly to S3. The file body never passes through Vercel ingress or a Server Action.
4. The finalize action accepts only the upload ID. It reads operation metadata from the workspace-owned staging row, verifies S3 object existence, exact declared size and ETag, then claims the row once.
5. The server reads the object using IfMatch and passes the bytes to the existing facebookMarketingMessageAudienceUploadService create or uploadMore method. Existing parsing, row limits, hashing, partial-upload accounting and error mapping remain in place.
6. Success marks the staging row removed and schedules object cleanup. Validation failures are terminal. Partial or uncertain Meta outcomes become outcomeUnknown and are never replayed.
7. Abandoned presigns and late PUTs are handled by the existing TemporaryFile expiry and cleanup sweeps.

## Security and failure guarantees

- Every staging row is bound to one workspace and one purpose; finalization queries by both.
- The object key is generated server-side and remains private.
- The upload URL is short-lived and is not persisted in metadata or logs.
- The declared file size is bounded before presigning and verified again with S3 HEAD and after reading.
- The ETag is checked again on GET so an object replaced after HEAD is not processed.
- A compare-and-set transition prevents concurrent finalizers.
- The finalizer never queues a customer-row delivery. An uncertain Meta operation is not retried.
- No customer rows, access tokens, or file contents are logged.
- The existing late-PUT guard ensures an early delete is followed by another delete after the presigned URL can no longer be used.

## Migration and validation

The schema change is limited to adding facebookMarketingMessageAudienceImport to the existing TemporaryFilePurpose enum. It is a source migration only; do not apply it to the live database during this phase.

Validation should cover workspace isolation, file type/size checks, missing or replaced objects, concurrent finalization, successful create and append, definite rejection, partial upload, uncertain network outcome, accidental queue submission, and cleanup after abandoned or late uploads.
