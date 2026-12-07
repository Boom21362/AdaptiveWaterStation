BEGIN;

CREATE TABLE bottle_fill_notification (
    device_id text NOT NULL REFERENCES device(device_id) ON DELETE CASCADE,
    boot_id text NOT NULL CHECK (boot_id ~ '^[0-9a-f]{8}$'),
    session_no bigint NOT NULL CHECK (session_no > 0),
    PRIMARY KEY (device_id, boot_id, session_no)
);

COMMIT;
