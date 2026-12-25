-- One snapshot per anomalous publication. Retain quarantined source fields
-- after a correction without leaving the repaired observation in the retry queue.
CREATE TABLE jma_issues (
  id INTEGER PRIMARY KEY,
  dataset TEXT NOT NULL,
  target INTEGER NOT NULL,
  detected_at INTEGER NOT NULL,
  partial INTEGER NOT NULL,
  part INTEGER NOT NULL DEFAULT 0,
  details TEXT NOT NULL,
  resolved_at INTEGER
);
CREATE UNIQUE INDEX jma_active ON jma_issues(dataset,target,part) WHERE resolved_at IS NULL;
CREATE INDEX jma_recent ON jma_issues(detected_at);
