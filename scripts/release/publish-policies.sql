-- The successful deployment makes the new texts available. This write opens the notice period.
INSERT INTO policy_publications (revision, announced_on)
VALUES (2, date('now', '+9 hours'))
ON CONFLICT (revision) DO NOTHING;
