-- Existing reports retain decoder_version 1 until their immutable BUFR
-- is read again. A missing identifier must never imply a first release.
ALTER TABLE upper_air_reports ADD COLUMN serial_number TEXT;
ALTER TABLE upper_air_reports ADD COLUMN ascension_number INTEGER;
ALTER TABLE upper_air_reports ADD COLUMN release_number INTEGER;
