# Customer care integration API, v1

All source endpoints require a dedicated read-only Bearer token. Never expose it in browser code or URLs. The source stores only its SHA-256 hash in auxiliary.db/care_integration_access (name erpget, enabled=1). Provision the integration separately; an unconfigured endpoint fails closed with 401.

- GET /api/integrations/care/reviews?limit=100&after=ID
- GET /api/integrations/care/reviews/{reviewId}/messages?after=ID

List response: {version:1,items:[],next:ID|null,scan:"full_by_id",generated_at:ISO8601}. Follow next until null. This is a complete keyset scan, not an update cursor. Reconcile complete scans periodically to include updated order context. Do not infer deletion after an incomplete scan. A record inserted before the scan cursor is picked up by the next complete scan.

Reviews include immutable source ID, creation/update timestamps, NPS and component ratings, text, callback/handling fields, and a whitelisted order snapshot. The order includes its exact MoySklad ID for joining to the CRM. It never includes authentication codes or payment secrets. The feed contains all reviews; is_complaint marks callback requests or NPS 1–6. Resolved complaints remain visible.

Conversations are client-wide, not complaint-specific. Fetch all pages and sort by created/id for chronological display. Saved photo links are relative to the source site. No chat access token is exported. Files are the existing source photo resources; this API does not change their access policy.

Receiver contract: POST /api/integrations/website/reviews, protected by a different ingest Bearer token. Upsert on source ID and reject stale source timestamps. Local CRM decisions should be stored separately from source snapshots. A missing/unimported CRM order must not prevent storing a review, and order links must use exact MoySklad IDs rather than fuzzy display numbers.
