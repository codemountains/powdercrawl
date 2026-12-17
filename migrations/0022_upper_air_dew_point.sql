ALTER TABLE upper_air_levels ADD COLUMN dew_point_centi_k INTEGER;

CREATE TRIGGER upper_air_dew_point_changed AFTER UPDATE OF dew_point_centi_k ON upper_air_levels
WHEN OLD.dew_point_centi_k IS NOT NEW.dew_point_centi_k
  AND EXISTS (SELECT 1 FROM upper_air_current WHERE report_id = NEW.report_id)
BEGIN
  UPDATE web_revision SET upper_air_version = upper_air_version + 1 WHERE id = 1;
END;
