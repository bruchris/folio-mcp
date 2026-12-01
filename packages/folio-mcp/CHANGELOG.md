# Changelog

## Unreleased

- `folio_upload_attachment` accepts `url` (server-side HTTPS download with SSRF guards, redirect re-validation, size cap and content sniffing) and `contentBase64`, so receipts can be attached from a remote MCP deployment. Local `path` remains stdio-only.
- Duplicate uploads (same file name and size on the event) are skipped unless `allowDuplicate` is set, making scheduled runs safe to repeat.
- New `folio_list_categories` tool collects the ledger categories used by events, since Folio has no list endpoint.
- Upload `Content-Disposition` now carries a UTF-8 `filename*` so Norwegian characters survive.
- `FOLIO_UPLOAD_URL_ALLOWED_HOSTS` and `FOLIO_UPLOAD_URL_FETCH` configure URL fetching.

## 0.1.0

- Initial release candidate with typed client, CLI, stdio MCP and private-bearer HTTP.
- Add origin validation, remote filesystem restrictions, safe errors and release smoke coverage.

Npm publication is pending.
