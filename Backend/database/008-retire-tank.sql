-- Apply after deploying the backend that no longer uses the retired tank tables.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

LOCK TABLE public.dispenser, public.system_status, public.tank_refill
    IN ACCESS EXCLUSIVE MODE;

CREATE SCHEMA retired_tank;
CREATE TABLE retired_tank.cutover AS SELECT transaction_timestamp() AS retired_at;
DROP TRIGGER dispenser_initialize_status ON public.dispenser;
ALTER TABLE public.system_status SET SCHEMA retired_tank;
ALTER TABLE public.tank_refill SET SCHEMA retired_tank;

COMMIT;