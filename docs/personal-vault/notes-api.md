# OS4.1E — Notes editor and attachments

## API

All routes require the VaultFlow bearer token and validate the current user session. Responses use `Cache-Control: no-store`.

- `GET /api/notes?status=active&page=1&limit=25` — owner-scoped, paginated notes. Status may be active, archived, or trashed. Maximum limit is 100.
- `POST /api/notes` — create a note with title, content, category, color, tags, optional folderId, and attachment IDs.
- `GET /api/notes/:id` — read one owned note.
- `PATCH /api/notes/:id` — update supported fields including title, content, category, color, tags, pinned, folderId, attachments, and status.
- `DELETE /api/notes/:id` — move an owned note to trashed; attached files are not deleted.
- `DELETE /api/notes/:id?permanent=true` — permanently delete only an owned note already in Trash. The response confirms attachments are preserved.

## Attachment rules

An attachment must reference a VaultFile owned by the authenticated user with status `available`. Pending, quarantined, trashed, failed, deleted, unknown, or other users' files are rejected. At most 20 attachment IDs may be submitted. The API stores file IDs only; it does not expose R2 object keys or download URLs.

## Limits and lifecycle

- Title: required, 1–160 characters.
- Content: up to 100,000 characters.
- Category: up to 60 characters.
- Color: one of `default`, `red`, `orange`, `yellow`, `green`, `blue`, or `purple`; invalid values are rejected.
- Tags: up to 20 unique tags, 40 characters each.
- Notes list page size: 1–100.
- Notes are soft-trashed. Trashing a note never deletes attachments.
- Archived notes can be restored to Active. Trashed notes can be restored to Active or permanently deleted after explicit confirmation.
- Permanent deletion is owner-scoped and only accepts notes whose status is already `trashed`.
- Folder and attachment references are revalidated on create and update.
- Encryption mode remains the model's existing `provider_managed` default. This is not end-to-end encryption.

## UI

The Personal Vault page includes Active, Archive, and Trash views, plus a small note-color palette. Active notes can be pinned, archived, or trashed. Archived notes can be unarchived or trashed. Trashed notes can be restored or permanently deleted. The editor supports title, content, category, note color, tags, autosave, and attachment selection from the first 100 available files. Note cards use subtle theme-aware color tints. Supported image attachments (JPEG, PNG, WebP, GIF) can show inline thumbnails through an owner-authenticated endpoint that issues a 60-second, inline-disposition presigned URL. Other file types remain represented by filename chips; no document contents are embedded in note cards. File upload and file verification are not part of this phase, so quarantined files cannot be attached.
