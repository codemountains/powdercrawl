-- Humidity, sunshine, present weather and visibility now arrive with temperature and wind
-- in the hourly AMeDAS map. The historical hourly download is no longer collected.
DROP TABLE obsdl_station_days;
DROP TABLE obsdl_days;

-- Stored weather groups predate those elements. Without a digest, the scheduled recovery
-- and the AMeDAS backfill fetch the map for each of those hours again.
DELETE FROM hourly_weather_ingests;
