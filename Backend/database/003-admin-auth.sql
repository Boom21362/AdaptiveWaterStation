BEGIN;

CREATE TABLE dashboard_admin (
    admin_id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email text NOT NULL UNIQUE CHECK (email = lower(btrim(email))),
    enabled boolean NOT NULL DEFAULT true,
    password_hash text NOT NULL CHECK (password_hash ~ '^[0-9a-f]{32}:[0-9a-f]{128}$')
);

CREATE TABLE dashboard_admin_station (
    admin_id integer NOT NULL REFERENCES dashboard_admin(admin_id) ON DELETE CASCADE,
    dispenser_id integer NOT NULL REFERENCES dispenser(dispenser_id) ON DELETE CASCADE,
    PRIMARY KEY (admin_id, dispenser_id)
);
CREATE INDEX dashboard_admin_station_dispenser_idx
    ON dashboard_admin_station (dispenser_id);

CREATE TABLE dashboard_admin_session (
    token_hash text PRIMARY KEY,
    admin_id integer NOT NULL REFERENCES dashboard_admin(admin_id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX dashboard_admin_session_admin_idx ON dashboard_admin_session (admin_id);
CREATE INDEX dashboard_admin_session_expiry_idx ON dashboard_admin_session (expires_at);

COMMIT;
