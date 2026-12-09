-- History and expiry use the (station_id, observed_at) primary key.
DROP INDEX hourly_snowfall_hour;

-- Match the latitude prefilter in nearby station queries, including relocated sensors.
CREATE INDEX stations_active_latitude ON stations(latitude) WHERE is_active=1;
CREATE INDEX stations_active_temperature_latitude
  ON stations(coalesce(json_extract(sensor_sites,'$.temperature.latitude'),latitude)) WHERE is_active=1;
CREATE INDEX stations_active_wind_latitude
  ON stations(coalesce(json_extract(sensor_sites,'$.wind.latitude'),latitude)) WHERE is_active=1;
