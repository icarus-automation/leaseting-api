-- Trigram similarity, for finding a tenant or user by a misspelled name
-- (src/core/database/close-names.ts). pg_trgm ships with Postgres and is a trusted
-- extension, so the database owner that runs migrations in production can create it.
--
-- No trigram indexes: similarity() and LIKE are not leakproof, so under row level
-- security Postgres checks the tenant policy first and never uses such an index.
CREATE EXTENSION IF NOT EXISTS "pg_trgm";
