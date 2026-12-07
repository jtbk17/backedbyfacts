// User metrics for the admin page: totals and percentages only, never a list of
// people. Admin accounts are left out so the owner's own testing doesn't count.
// "Active" means the person signed in or did something the app logs (import,
// add a fact, tailor, download, tracker...) that day. Opening the app without
// doing anything isn't logged, so active counts are a slight undercount.

const DAY = 86400000;
const dayOf = (iso) => String(iso).slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** Actions shown under "Feature use (last 30 days)", in display order. */
export const FEATURE_EVENTS = [
  ["import_completed", "Imported a resume"],
  ["fact_added", "Added a fact by hand"],
  ["tailor_completed", "Tailored a resume"],
  ["job_link_read", "Pasted a job link"],
  ["known_gap_added", "Marked a skill as a gap"],
  ["line_override", "Kept a flagged line anyway"],
  ["resume_exported", "Downloaded a resume"],
  ["cover_letter_created", "Wrote a cover letter"],
  ["application_created", "Added a job to the tracker"],
  ["outcome_reported", "Reported an outcome"],
];

/**
 * @param {object} input
 * @param {{id:string, created_at:string, last_seen_at?:string}[]} input.users  non-admin users
 * @param {{user_id:string, day:string}[]} input.activity  distinct (user, UTC day) pairs from the event log
 * @param {{facts:Set<string>, tailored:Set<string>, downloaded:Set<string>, tracker:Set<string>}} input.reached
 * @param {Record<string, number>} input.featureUsers  distinct users per event name, last 30 days
 * @param {string} input.today  UTC day, YYYY-MM-DD
 */
export function computeUserMetrics({ users, activity, reached, featureUsers, today }) {
  const ids = new Set(users.map((u) => u.id));
  const signupDay = new Map(users.map((u) => [u.id, dayOf(u.created_at)]));

  // Days each person was active: logged actions plus their last sign-in.
  const activeDays = new Map();
  const mark = (id, day) => { if (!ids.has(id)) return; if (!activeDays.has(id)) activeDays.set(id, new Set()); activeDays.get(id).add(day); };
  for (const a of activity) mark(a.user_id, a.day);
  for (const u of users) { mark(u.id, signupDay.get(u.id)); if (u.last_seen_at) mark(u.id, dayOf(u.last_seen_at)); }

  const since = (n) => addDays(today, -(n - 1)); // last n days including today
  const signedUpWithin = (n) => users.filter((u) => signupDay.get(u.id) >= since(n)).length;
  const activeWithin = (n) => [...activeDays.values()].filter((days) => [...days].some((d) => d >= since(n) && d <= today)).length;

  // Funnel, all time and for people who signed up in the last 30 days.
  const funnel = (pool) => {
    const n = (set) => pool.filter((id) => set.has(id)).length;
    return [
      { step: "Signed up", users: pool.length },
      { step: "Added facts", users: n(reached.facts) },
      { step: "Tailored a resume", users: n(reached.tailored) },
      { step: "Downloaded a resume", users: n(reached.downloaded) },
      { step: "Used the job tracker", users: n(reached.tracker) },
    ];
  };
  const recent = users.filter((u) => signupDay.get(u.id) >= since(30)).map((u) => u.id);

  // Came back: of people who signed up in a given week (Mon to Sun, UTC), how many
  // were active again on a later day within 7 days of signing up. Only weeks whose
  // 7-day window has fully passed are shown.
  const weekStart = (day) => { const d = new Date(`${day}T00:00:00Z`); return addDays(day, -((d.getUTCDay() + 6) % 7)); };
  const cohorts = new Map();
  for (const u of users) {
    const s = signupDay.get(u.id);
    if (addDays(s, 7) > today) continue; // window not finished yet
    const w = weekStart(s);
    if (w < addDays(weekStart(today), -7 * 4)) continue; // last 4 full weeks only
    if (!cohorts.has(w)) cohorts.set(w, { week: w, signed_up: 0, came_back: 0 });
    const c = cohorts.get(w);
    c.signed_up++;
    const days = activeDays.get(u.id) || new Set();
    if ([...days].some((d) => d > s && d <= addDays(s, 7))) c.came_back++;
  }

  return {
    total: users.length,
    signups: { today: signedUpWithin(1), last7: signedUpWithin(7), last30: signedUpWithin(30) },
    active: { today: activeWithin(1), last7: activeWithin(7), last30: activeWithin(30) },
    funnel: { all: funnel([...ids]), last30: funnel(recent) },
    returning: [...cohorts.values()].sort((a, b) => b.week.localeCompare(a.week)),
    features: FEATURE_EVENTS.map(([name, label]) => ({ name, label, users: featureUsers[name] || 0 })),
  };
}
