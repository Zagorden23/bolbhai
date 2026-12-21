import { DateTime } from 'luxon';

export function isValidTimezone(tz) {
  if (!tz || typeof tz !== 'string' || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function normalizeTimezone(tz) {
  return isValidTimezone(tz) ? tz : 'UTC';
}

export function parseTime(value) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value || ''));
  if (!m) return { hour: 9, minute: 0 };
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

/**
 * Computes the next run time for a schedule using its IANA timezone.
 * Returns a JS Date, or null when a one-off schedule is in the past.
 */
export function computeNextRun(schedule, now = new Date()) {
  const tz = normalizeTimezone(schedule.timezone);
  const nowZ = DateTime.fromJSDate(now, { zone: 'utc' }).setZone(tz);
  const { hour, minute } = parseTime(schedule.time);

  if (schedule.type === 'once') {
    if (!schedule.runAt) return null;
    const at = DateTime.fromJSDate(new Date(schedule.runAt), { zone: 'utc' });
    return at.toMillis() > now.getTime() ? at.toUTC().toJSDate() : null;
  }

  if (schedule.type === 'hourly') {
    return nowZ.startOf('hour').plus({ hours: 1 }).toUTC().toJSDate();
  }

  const atTime = (dt) => dt.set({ hour, minute, second: 0, millisecond: 0 });

  if (schedule.type === 'daily') {
    let candidate = atTime(nowZ);
    if (candidate.toMillis() <= nowZ.toMillis()) candidate = candidate.plus({ days: 1 });
    return candidate.toUTC().toJSDate();
  }

  if (schedule.type === 'weekdays') {
    let candidate = atTime(nowZ);
    if (candidate.toMillis() <= nowZ.toMillis()) candidate = candidate.plus({ days: 1 });
    while (candidate.weekday > 5) candidate = candidate.plus({ days: 1 });
    return candidate.toUTC().toJSDate();
  }

  if (schedule.type === 'weekly') {
    // UI weekday: 0 = Sunday ... 6 = Saturday. Luxon: 1 = Monday ... 7 = Sunday.
    const target = Number(schedule.weekday) === 0 ? 7 : Number(schedule.weekday) || 1;
    let candidate = atTime(nowZ);
    if (candidate.weekday !== target || candidate.toMillis() <= nowZ.toMillis()) {
      let delta = (target - candidate.weekday + 7) % 7;
      if (delta === 0) delta = 7;
      if (candidate.toMillis() <= nowZ.toMillis() && candidate.weekday !== target) {
        // delta already points forward
      } else if (candidate.toMillis() <= nowZ.toMillis()) {
        delta = 7;
      }
      candidate = candidate.plus({ days: delta });
    }
    return candidate.toUTC().toJSDate();
  }

  return null;
}

export function describeSchedule(s) {
  const time = s.time || '09:00';
  switch (s.type) {
    case 'once':
      return s.runAt ? `Once at ${new Date(s.runAt).toLocaleString('en-US', { timeZone: s.timezone || 'UTC', dateStyle: 'medium', timeStyle: 'short' })}` : 'Once';
    case 'hourly':
      return 'Every hour';
    case 'daily':
      return `Every day at ${time}`;
    case 'weekdays':
      return `Weekdays at ${time}`;
    case 'weekly': {
      const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      return `Every ${days[Number(s.weekday) || 0]} at ${time}`;
    }
    default:
      return s.type;
  }
}
