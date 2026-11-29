-- Publish the new edge cache generation in the same transaction as its data.
CREATE TABLE web_revision (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  version INTEGER NOT NULL
);
INSERT INTO web_revision VALUES (1, 1);

CREATE TRIGGER web_hour_added AFTER INSERT ON ingest_hours BEGIN
  UPDATE web_revision SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER web_hour_revised AFTER UPDATE ON ingest_hours BEGIN
  UPDATE web_revision SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER web_hour_removed AFTER DELETE ON ingest_hours BEGIN
  UPDATE web_revision SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER web_master_added AFTER INSERT ON station_master BEGIN
  UPDATE web_revision SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER web_master_revised AFTER UPDATE ON station_master BEGIN
  UPDATE web_revision SET version = version + 1 WHERE id = 1;
END;
