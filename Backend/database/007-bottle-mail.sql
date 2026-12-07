-- Reproduce the delivery tables already used by the deployed mail worker.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $migration$
BEGIN
    IF to_regclass('public.bottle_mail_visit') IS NOT NULL
       AND to_regclass('public.bottle_mail_outbox') IS NOT NULL THEN
        RETURN;
    END IF;
    IF to_regclass('public.bottle_mail_visit') IS NOT NULL
       OR to_regclass('public.bottle_mail_outbox') IS NOT NULL THEN
        RAISE EXCEPTION 'Only one bottle-mail table exists. Inspect schema before migration.';
    END IF;
    CREATE TABLE public.bottle_mail_outbox (
        mail_id bigint NOT NULL,
        device_id text NOT NULL,
        boot_id text NOT NULL,
        session_no bigint NOT NULL,
        admin_id integer NOT NULL,
        dispenser_id integer NOT NULL,
        recipient_email text NOT NULL,
        station_name text NOT NULL,
        status text DEFAULT 'PENDING'::text NOT NULL,
        attempts integer DEFAULT 0 NOT NULL,
        next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
        locked_until timestamp with time zone,
        lock_token text,
        sent_at timestamp with time zone,
        last_error_code character varying(64),
        created_at timestamp with time zone DEFAULT now() NOT NULL,
        CONSTRAINT bottle_mail_outbox_attempts_check CHECK ((attempts >= 0)),
        CONSTRAINT bottle_mail_outbox_status_check CHECK ((status = ANY (ARRAY['PENDING'::text, 'SENDING'::text, 'SENT'::text, 'SKIPPED'::text, 'FAILED'::text])))
    );

    ALTER TABLE public.bottle_mail_outbox ALTER COLUMN mail_id ADD GENERATED ALWAYS AS IDENTITY (
        SEQUENCE NAME public.bottle_mail_outbox_mail_id_seq
        START WITH 1
        INCREMENT BY 1
        NO MINVALUE
        NO MAXVALUE
        CACHE 1
    );

    CREATE TABLE public.bottle_mail_visit (
        device_id text NOT NULL,
        boot_id text NOT NULL,
        session_no bigint NOT NULL,
        dispenser_id integer NOT NULL,
        presence_sample_id bigint,
        removal_sample_id bigint,
        CONSTRAINT bottle_mail_visit_session_no_check CHECK ((session_no > 0))
    );

    ALTER TABLE ONLY public.bottle_mail_outbox
        ADD CONSTRAINT bottle_mail_outbox_device_id_boot_id_session_no_admin_id_key UNIQUE (device_id, boot_id, session_no, admin_id);

    ALTER TABLE ONLY public.bottle_mail_outbox
        ADD CONSTRAINT bottle_mail_outbox_pkey PRIMARY KEY (mail_id);

    ALTER TABLE ONLY public.bottle_mail_visit
        ADD CONSTRAINT bottle_mail_visit_pkey PRIMARY KEY (device_id, boot_id, session_no);

    CREATE INDEX bottle_mail_pending_idx ON public.bottle_mail_outbox USING btree (next_attempt_at, mail_id) WHERE (status = 'PENDING'::text);

    CREATE INDEX bottle_mail_sending_idx ON public.bottle_mail_outbox USING btree (locked_until, mail_id) WHERE (status = 'SENDING'::text);

    ALTER TABLE ONLY public.bottle_mail_outbox
        ADD CONSTRAINT bottle_mail_outbox_admin_id_fkey FOREIGN KEY (admin_id) REFERENCES public.dashboard_admin(admin_id);

    ALTER TABLE ONLY public.bottle_mail_outbox
        ADD CONSTRAINT bottle_mail_outbox_device_id_boot_id_session_no_fkey FOREIGN KEY (device_id, boot_id, session_no) REFERENCES public.bottle_mail_visit(device_id, boot_id, session_no);

    ALTER TABLE ONLY public.bottle_mail_outbox
        ADD CONSTRAINT bottle_mail_outbox_dispenser_id_fkey FOREIGN KEY (dispenser_id) REFERENCES public.dispenser(dispenser_id);

    ALTER TABLE ONLY public.bottle_mail_visit
        ADD CONSTRAINT bottle_mail_visit_device_id_fkey FOREIGN KEY (device_id) REFERENCES public.device(device_id);

    ALTER TABLE ONLY public.bottle_mail_visit
        ADD CONSTRAINT bottle_mail_visit_dispenser_id_fkey FOREIGN KEY (dispenser_id) REFERENCES public.dispenser(dispenser_id);

    ALTER TABLE ONLY public.bottle_mail_visit
        ADD CONSTRAINT bottle_mail_visit_presence_sample_id_fkey FOREIGN KEY (presence_sample_id) REFERENCES public.telemetry_sample(sample_id);

    ALTER TABLE ONLY public.bottle_mail_visit
        ADD CONSTRAINT bottle_mail_visit_removal_sample_id_fkey FOREIGN KEY (removal_sample_id) REFERENCES public.telemetry_sample(sample_id);
END
$migration$;
COMMIT;