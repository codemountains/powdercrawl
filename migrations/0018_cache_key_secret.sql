-- MCP cache keys carry a keyed digest of the tool arguments, because Workers Traces record cache key URLs.
-- Each database draws its own key. It is read with the publication generation and never logged.
ALTER TABLE web_revision ADD COLUMN cache_secret TEXT NOT NULL DEFAULT '';
UPDATE web_revision SET cache_secret = lower(hex(randomblob(32))) WHERE id = 1;
