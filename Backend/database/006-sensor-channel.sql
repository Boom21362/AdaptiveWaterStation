BEGIN;

CREATE TABLE sensor_channel (
    device_id text NOT NULL REFERENCES device(device_id),
    channel_key text NOT NULL,
    name text NOT NULL CHECK (btrim(name) <> ''),
    status text NOT NULL DEFAULT 'unknown'
        CHECK (status IN ('online', 'offline', 'unknown')),
    reported_at timestamptz,
    PRIMARY KEY (device_id, channel_key)
);

INSERT INTO sensor_channel (device_id, channel_key, name)
SELECT DISTINCT t.device_id, channel.key, channel.name
FROM telemetry_sample AS t
CROSS JOIN (VALUES
    ('temp_c',           'Temperature',          'number'),
    ('humidity_pct',     'Relative Humidity',    'number'),
    ('distance_mm',      'Distance',             'number'),
    ('flow_pulse_count', 'Cumulative Pulse Count', 'number')
) AS channel(key, name, value_type)
WHERE jsonb_typeof(t.raw_payload -> 'readings' -> channel.key)
    = channel.value_type
ON CONFLICT (device_id, channel_key) DO NOTHING;

COMMIT;