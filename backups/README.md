# Production source backups

Daily production source snapshots for all storefronts. Restore archive contents only after review; do not deploy the older main branch over production.

Includes storefront HTML/JS and PocketBase hooks/migrations. Excludes databases, customer records, uploaded media, private API settings and purchase invoices/ledgers. Each manifest includes SHA-256 checksums.

2026-12-16 snapshot: 306 source files. The cost section source is included; its private financial ledger remains on the production server.
