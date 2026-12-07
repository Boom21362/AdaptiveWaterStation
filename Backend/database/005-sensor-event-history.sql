-- AdaptiveWaterStation: Flow, environment and camera-event history.
-- Prepared for the user to run; NOT applied or tested against RDS.
-- Run ONCE on the existing database with psql ON_ERROR_STOP enabled.
-- Requires the six-table baseline; does not require proposals/002 or auth/003/004.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
    IF current_database() <> 'embedded' THEN
        RAISE EXCEPTION 'Expected embedded database; got %', current_database();
    END IF;
    IF to_regclass('public.telemetry_sample') IS NULL
       OR to_regclass('public.fill_session') IS NULL
       OR to_regclass('public.device') IS NULL THEN
        RAISE EXCEPTION 'Baseline tables missing; stop and inspect';
    END IF;
END;
$$;

-- Fail rather than wait indefinitely while the application is busy.
LOCK TABLE public.device, public.telemetry_sample, public.fill_session
    IN ACCESS EXCLUSIVE MODE;

-- No IF NOT EXISTS: an already-applied or different schema must be inspected.
ALTER TABLE public.telemetry_sample
    ADD COLUMN dispenser_id integer REFERENCES public.dispenser(dispenser_id),
    ADD COLUMN boot_id text,
    ADD COLUMN seq bigint,
    ADD CONSTRAINT telemetry_source_identity_check CHECK (
        (boot_id IS NULL AND seq IS NULL)
        OR (boot_id IS NOT NULL AND btrim(boot_id) <> '' AND length(boot_id) <= 128
            AND seq IS NOT NULL AND seq BETWEEN 0 AND 4294967295)
    );

-- Backfill only valid identities from old raw payloads. Keep all raw JSON unchanged.
-- Eight-hex firmware boot IDs normalize to lowercase; legacy nonhex demo IDs
-- retain case. No boot identity is invented for messages that do not carry one.
UPDATE public.telemetry_sample
SET boot_id = CASE WHEN raw_payload->>'boot_id' ~ '^[0-9A-Fa-f]{8}$'
                   THEN lower(raw_payload->>'boot_id') ELSE raw_payload->>'boot_id' END,
    seq = (raw_payload->>'seq')::numeric::bigint
WHERE jsonb_typeof(raw_payload->'boot_id') = 'string'
  AND btrim(raw_payload->>'boot_id') <> ''
  AND length(raw_payload->>'boot_id') <= 128
  AND CASE WHEN jsonb_typeof(raw_payload->'seq') = 'number'
      THEN (raw_payload->>'seq')::numeric BETWEEN 0 AND 4294967295
           AND (raw_payload->>'seq')::numeric = trunc((raw_payload->>'seq')::numeric)
      ELSE false END
  AND (NOT (raw_payload ? 'node_id') OR raw_payload->>'node_id' = device_id);

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.telemetry_sample WHERE boot_id IS NOT NULL
        GROUP BY device_id, boot_id, seq HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'Duplicate historical device/boot/seq found. Nothing will be committed; inspect duplicates before retrying. No rows were deleted.';
    END IF;
END;
$$;

CREATE UNIQUE INDEX telemetry_source_identity_idx
    ON public.telemetry_sample(device_id, boot_id, seq)
    WHERE boot_id IS NOT NULL AND seq IS NOT NULL;
CREATE INDEX telemetry_station_received_idx
    ON public.telemetry_sample(dispenser_id, received_at DESC, sample_id DESC);

-- Existing station ownership cannot be reconstructed reliably. Leave the new
-- dispenser_id NULL on old records; history views explicitly label the fallback.
-- Future inserts snapshot station ownership using the trusted device registry.
CREATE FUNCTION public.telemetry_set_source_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE raw_boot text; raw_seq numeric;
BEGIN
    SELECT d.dispenser_id INTO STRICT NEW.dispenser_id
    FROM public.device d WHERE d.device_id = NEW.device_id;

    IF NEW.raw_payload ? 'boot_id' OR NEW.raw_payload ? 'seq' THEN
        IF jsonb_typeof(NEW.raw_payload->'boot_id') IS DISTINCT FROM 'string'
           OR jsonb_typeof(NEW.raw_payload->'seq') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'Source identity requires boot_id string and numeric seq together';
        END IF;
        raw_boot := NEW.raw_payload->>'boot_id';
        raw_seq := (NEW.raw_payload->>'seq')::numeric;
        IF btrim(raw_boot) = '' OR length(raw_boot) > 128
           OR raw_seq < 0 OR raw_seq > 4294967295 OR raw_seq <> trunc(raw_seq) THEN
            RAISE EXCEPTION 'Invalid source boot_id or seq';
        END IF;
        IF NEW.raw_payload ? 'node_id'
           AND NEW.raw_payload->>'node_id' IS DISTINCT FROM NEW.device_id THEN
            RAISE EXCEPTION 'Payload node_id does not match registered device';
        END IF;
        NEW.boot_id := CASE WHEN raw_boot ~ '^[0-9A-Fa-f]{8}$' THEN lower(raw_boot) ELSE raw_boot END;
        NEW.seq := raw_seq::bigint;
    ELSE
        -- Generic/demo readings without firmware identity remain supported.
        NEW.boot_id := NULL;
        NEW.seq := NULL;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER telemetry_source_identity
    BEFORE INSERT ON public.telemetry_sample
    FOR EACH ROW EXECUTE FUNCTION public.telemetry_set_source_identity();

ALTER TABLE public.fill_session
    ADD COLUMN device_id text REFERENCES public.device(device_id),
    ADD COLUMN boot_id text,
    ADD COLUMN session_no bigint,
    ADD COLUMN volume_source text CHECK (volume_source IN ('FLOW','TIMER','MASS')),
    ADD COLUMN summary_sample_id bigint UNIQUE REFERENCES public.telemetry_sample(sample_id),
    ALTER COLUMN started_at DROP NOT NULL,
    ADD CONSTRAINT fill_source_identity_check CHECK (
        (device_id IS NULL AND boot_id IS NULL AND session_no IS NULL)
        OR (device_id IS NOT NULL AND boot_id IS NOT NULL
            AND btrim(boot_id) <> '' AND length(boot_id) <= 128
            AND session_no IS NOT NULL AND session_no BETWEEN 1 AND 4294967295)
    ),
    ADD CONSTRAINT fill_summary_identity_check CHECK (
        summary_sample_id IS NULL
        OR (device_id IS NOT NULL AND boot_id IS NOT NULL AND session_no IS NOT NULL)
    );
CREATE UNIQUE INDEX fill_source_identity_idx
    ON public.fill_session(device_id, boot_id, session_no)
    WHERE device_id IS NOT NULL AND boot_id IS NOT NULL AND session_no IS NOT NULL;

-- Safe numeric extraction: invalid/missing values become NULL, never fabricated 0.
-- These views are for backend queries; all station authorization stays mandatory.
CREATE VIEW public.sensor_reading_history WITH (security_invoker = true) AS
SELECT t.sample_id, t.device_id,
       coalesce(t.dispenser_id, d.dispenser_id) AS dispenser_id,
       CASE WHEN t.dispenser_id IS NULL THEN 'current_device_mapping'
            ELSE 'ingest_snapshot' END AS station_attribution,
       d.is_simulated, t.boot_id, t.seq, t.measured_at, t.received_at,
       CASE WHEN jsonb_typeof(t.raw_payload #> '{readings,temp_c}') = 'number'
            THEN (t.raw_payload #>> '{readings,temp_c}')::numeric END AS temp_c,
       CASE WHEN jsonb_typeof(t.raw_payload #> '{readings,humidity_pct}') = 'number'
            THEN (t.raw_payload #>> '{readings,humidity_pct}')::numeric END AS humidity_pct,
       CASE WHEN jsonb_typeof(t.raw_payload #> '{readings,flow_pulse_count}') = 'number'
            THEN (t.raw_payload #>> '{readings,flow_pulse_count}')::numeric END AS flow_pulse_count,
       CASE
         WHEN jsonb_typeof(t.raw_payload #> '{readings,spill_detected}') = 'boolean'
         THEN (t.raw_payload #>> '{readings,spill_detected}')::boolean
       END AS spill_detected,
       coalesce(
         (t.raw_payload->'readings') ? 'spill_detected',
         false
       ) AS spill_reported
FROM public.telemetry_sample t JOIN public.device d USING (device_id);

CREATE VIEW public.camera_event_history WITH (security_invoker = true) AS
SELECT t.sample_id, t.device_id,
       coalesce(t.dispenser_id, d.dispenser_id) AS dispenser_id,
       CASE WHEN t.dispenser_id IS NULL THEN 'current_device_mapping'
            ELSE 'ingest_snapshot' END AS station_attribution,
       d.is_simulated, t.boot_id, t.seq, t.measured_at, t.received_at,
       t.raw_payload #>> '{event,type}' AS event_type,
       t.raw_payload #>> '{event,fault_code}' AS fault_code,
       t.raw_payload->'event' AS event
FROM public.telemetry_sample t JOIN public.device d USING (device_id)
WHERE t.raw_payload #>> '{event,fault_code}' = 'CAM_FAULT'
  AND t.raw_payload #>> '{event,type}' IN ('FAULT','FAULT_CLEARED');

COMMIT;
