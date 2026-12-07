-- Restore the tables and initializer before restoring the earlier backend release.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

LOCK TABLE public.dispenser, retired_tank.system_status, retired_tank.tank_refill
    IN ACCESS EXCLUSIVE MODE;

ALTER TABLE retired_tank.system_status SET SCHEMA public;
ALTER TABLE retired_tank.tank_refill SET SCHEMA public;

-- Create a status row for any station added after retirement. A stale balance is
-- unknown if the station recorded a consumption event since it was archived.
INSERT INTO public.system_status (dispenser_id)
SELECT dispenser_id FROM public.dispenser
ON CONFLICT (dispenser_id) DO NOTHING;
UPDATE public.system_status s
SET remaining_water_ml = NULL, water_updated_at = NULL
WHERE s.remaining_water_ml IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM public.fill_session f
    JOIN public.telemetry_sample t ON t.sample_id = f.summary_sample_id
    WHERE f.dispenser_id = s.dispenser_id
      AND t.received_at >= (SELECT retired_at FROM retired_tank.cutover)
      AND f.volume_ml IS DISTINCT FROM 0
  );

CREATE TRIGGER dispenser_initialize_status
AFTER INSERT ON public.dispenser
FOR EACH ROW EXECUTE FUNCTION public.initialize_dispenser_status();

DROP TABLE retired_tank.cutover;
DROP SCHEMA retired_tank;
COMMIT;