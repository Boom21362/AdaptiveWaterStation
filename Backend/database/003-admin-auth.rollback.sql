-- Export these three tables first if the accounts or assignments must be retained.
BEGIN;
DROP TABLE dashboard_admin_session;
DROP TABLE dashboard_admin_station;
DROP TABLE dashboard_admin;
COMMIT;
