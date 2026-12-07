'use strict';

const MAX_ATTEMPTS = 5;

exports.recordEvent = async (client, sample, event) => {
  if (sample.boot_id == null || sample.seq == null) {
    throw Object.assign(new Error('mail_event_requires_source_identity'), {
      status: 400,
    });
  }

  const key = [sample.device_id, sample.boot_id, event.sessionNo];

  await client.query(`
    INSERT INTO public.bottle_mail_visit
      (device_id,boot_id,session_no,dispenser_id)
    VALUES ($1,$2,$3,$4)
    ON CONFLICT (device_id,boot_id,session_no) DO NOTHING
  `, [...key, sample.dispenser_id]);

  // UPDATE locks the visit. Concurrent presence/removal events serialize here.
  const updated = await client.query(`
    UPDATE public.bottle_mail_visit
    SET presence_sample_id=CASE
          WHEN $5='PRESENCE'
          THEN coalesce(presence_sample_id,$6)
          ELSE presence_sample_id END,
        removal_sample_id=CASE
          WHEN $5='BOTTLE_REMOVED'
          THEN coalesce(removal_sample_id,$6)
          ELSE removal_sample_id END
    WHERE device_id=$1 AND boot_id=$2 AND session_no=$3
      AND dispenser_id=$4
  `, [
    ...key, sample.dispenser_id,
    event.type, sample.sample_id,
  ]);

  if (updated.rowCount !== 1) {
    throw Object.assign(new Error('bottle_visit_station_conflict'), {
      status: 409,
    });
  }

  // Queue only after both events exist in source sequence order.
  // Works even when removal uploads before presence.
  await client.query(`
    INSERT INTO public.bottle_mail_outbox (
      device_id,boot_id,session_no,admin_id,dispenser_id,
      recipient_email,station_name
    )
    SELECT
      v.device_id,v.boot_id,v.session_no,a.admin_id,v.dispenser_id,
      a.email,d.name
    FROM public.bottle_mail_visit v
    JOIN public.telemetry_sample p ON p.sample_id=v.presence_sample_id
    JOIN public.telemetry_sample r ON r.sample_id=v.removal_sample_id
    JOIN public.dispenser d ON d.dispenser_id=v.dispenser_id
    JOIN public.dashboard_admin_station assignment
      ON assignment.dispenser_id=v.dispenser_id
    JOIN public.dashboard_admin a ON a.admin_id=assignment.admin_id
    WHERE v.device_id=$1 AND v.boot_id=$2 AND v.session_no=$3
      AND p.seq < r.seq
      AND a.enabled
    ON CONFLICT (device_id,boot_id,session_no,admin_id) DO NOTHING
  `, key);
};

exports.claim = async (pool, token) => {
  const {rows} = await pool.query(`
    WITH expired_exhausted AS (
      SELECT mail_id
      FROM public.bottle_mail_outbox
      WHERE status='SENDING'
        AND locked_until <= now()
        AND attempts >= $2
      FOR UPDATE SKIP LOCKED
    ),
    mark_failed AS (
      UPDATE public.bottle_mail_outbox q
      SET status='FAILED',
          last_error_code=coalesce(q.last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
          locked_until=NULL,
          lock_token=NULL
      FROM expired_exhausted e
      WHERE q.mail_id=e.mail_id
    ),
    candidate AS (
      SELECT mail_id
      FROM public.bottle_mail_outbox
      WHERE attempts < $2
        AND (
          (status='PENDING' AND next_attempt_at <= now())
          OR (status='SENDING' AND locked_until <= now())
        )
      ORDER BY next_attempt_at, mail_id
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    UPDATE public.bottle_mail_outbox q
    SET status='SENDING',
        attempts=q.attempts+1,
        locked_until=now()+interval '2 minutes',
        lock_token=$1
    FROM candidate c
    WHERE q.mail_id=c.mail_id
    RETURNING q.*
  `, [token, MAX_ATTEMPTS]);

  return rows[0];
};

exports.recipientAllowed = async (pool, job) => {
  const {rows} = await pool.query(`
    SELECT 1
    FROM public.dashboard_admin a
    JOIN public.dashboard_admin_station assignment USING(admin_id)
    WHERE a.admin_id=$1
      AND a.enabled
      AND a.email=$2
      AND assignment.dispenser_id=$3
  `, [job.admin_id, job.recipient_email, job.dispenser_id]);

  return rows.length > 0;
};

exports.finish = async (pool, job, status, code = null) => {
  if (!['SENT', 'SKIPPED'].includes(status)) {
    throw new Error('Invalid mail status');
  }

  const result = await pool.query(`
    UPDATE public.bottle_mail_outbox
    SET status=$3,
        sent_at=CASE WHEN $3='SENT' THEN now() ELSE NULL END,
        last_error_code=$4,
        locked_until=NULL,
        lock_token=NULL
    WHERE mail_id=$1 AND lock_token=$2 AND status='SENDING'
  `, [job.mail_id, job.lock_token, status, code]);

  if (result.rowCount !== 1) {
    throw Object.assign(new Error('Mail lease lost'), {
      code: 'MAIL_LEASE_LOST',
    });
  }
};

exports.retry = async (pool, job, code) => {
  await pool.query(`
    UPDATE public.bottle_mail_outbox
    SET status=CASE
          WHEN attempts >= $4 THEN 'FAILED'
          ELSE 'PENDING'
        END,
        next_attempt_at=CASE
          WHEN attempts >= $4 THEN next_attempt_at
          ELSE now() + (
            least(
              3600::double precision,
              30 * power(2::double precision, least(attempts - 1, 7))
            ) * interval '1 second'
          )
        END,
        last_error_code=$3,
        locked_until=NULL,
        lock_token=NULL
    WHERE mail_id=$1 AND lock_token=$2 AND status='SENDING'
  `, [job.mail_id, job.lock_token, code, MAX_ATTEMPTS]);
};