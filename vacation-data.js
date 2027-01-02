import { DAY_NAMES_HE, HOUSES, SCHOOL_DAYS, getSeatHouse } from './data.js';

export const VACATION_STATES = {
  arrived: { id: 'arrived', label: 'הגיע', shortLabel: 'הגיע ✓', icon: '✓' },
  absent: { id: 'absent', label: 'לא מגיע', shortLabel: 'לא מגיע', icon: '✕' },
  vacation: { id: 'vacation', label: 'בחופש / טיסה', shortLabel: 'בחופש', icon: '🏖️' },
  pending: { id: 'pending', label: 'טרם הגיע', shortLabel: 'טרם סומן', icon: '○' },
};

export const VACATION_QUICK_NOTES = [
  'הולך הביתה ב-14:00',
  'הולך הביתה ב-13:00',
  'איסוף מוקדם ע״י הורה',
  'חולה',
  'בחופשה משפחתית',
];

export const VACATION_PLAN_TYPES = {
  activity: { id: 'activity', label: 'פעילות', icon: '🎨' },
  task: { id: 'task', label: 'משימה', icon: '✅' },
};

export const VACATION_PLAN_QUICK_ITEMS = [
  { type: 'activity', title: 'ארוחת בוקר', time: '09:00' },
  { type: 'activity', title: 'יצירה / סדנה', time: '10:30' },
  { type: 'activity', title: 'פעילות חצר', time: '11:30' },
  { type: 'activity', title: 'ארוחת צהריים', time: '12:30' },
  { type: 'task', title: 'הכנת חומרים לפעילות', time: '' },
  { type: 'task', title: 'סידור וניקיון בסוף היום', time: '15:30' },
];

export function sortVacationPlanItems(itemsMap, houseFilter = 'all') {
  const list = Object.entries(itemsMap || {})
    .filter(([, item]) => item && typeof item === 'object' && item.title)
    .map(([id, item]) => ({
      id: item.id || id,
      type: item.type === 'task' ? 'task' : 'activity',
      time: String(item.time || ''),
      title: String(item.title || ''),
      details: String(item.details || ''),
      house: item.house === 'shahaf' || item.house === 'snunit' ? item.house : 'all',
      assignee: String(item.assignee || ''),
      done: Boolean(item.done),
      updatedBy: String(item.updatedBy || ''),
      updatedAt: Number(item.updatedAt || 0),
    }))
    .filter((item) => {
      if (houseFilter === 'shahaf' || houseFilter === 'snunit') {
        return item.house === 'all' || item.house === houseFilter;
      }
      return true;
    });

  return list.sort((a, b) => {
    const aHasTime = Boolean(a.time);
    const bHasTime = Boolean(b.time);
    if (aHasTime && bHasTime) {
      const cmp = a.time.localeCompare(b.time);
      if (cmp !== 0) return cmp;
    } else if (aHasTime !== bHasTime) {
      return aHasTime ? -1 : 1;
    }
    return (a.updatedAt || 0) - (b.updatedAt || 0) || a.title.localeCompare(b.title, 'he');
  });
}

export const POST_VACATION_KEEP_DAYS = 5;

function parseDateKeyUTC(dateKey) {
  const [y, m, d] = String(dateKey || '').split('-').map(Number);
  return new Date(Date.UTC(y || 2027, (m || 1) - 1, d || 1, 12, 0, 0));
}

function formatDateKeyUTC(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatShortDateHe(dateKey) {
  const parts = String(dateKey || '').split('-');
  if (parts.length !== 3) return String(dateKey || '');
  return `${parts[2]}/${parts[1]}`;
}

export function getWeekdayUTC(dateKey) {
  return parseDateKeyUTC(dateKey).getUTCDay();
}

export function diffDaysDateKey(fromKey, toKey) {
  if (!fromKey || !toKey) return 0;
  const ms = parseDateKeyUTC(toKey).getTime() - parseDateKeyUTC(fromKey).getTime();
  return Math.round(ms / (24 * 60 * 60 * 1000));
}

/**
 * Generates vacation working dates (Sun-Thu by default, max 31 days) between startDate and endDate inclusive.
 */
export function buildVacationDates(startDate, endDate, includeWeekend = false) {
  if (!startDate || !endDate || startDate > endDate) return [];
  const out = [];
  let cursor = parseDateKeyUTC(startDate);
  const end = parseDateKeyUTC(endDate);
  while (cursor.getTime() <= end.getTime() && out.length < 31) {
    const wd = cursor.getUTCDay();
    if (includeWeekend || SCHOOL_DAYS.includes(wd)) {
      out.push(formatDateKeyUTC(cursor));
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/**
 * Groups sorted vacation date keys (YYYY-MM-DD) into Sunday-based calendar weeks.
 * Example: 10 working days across 2 weeks -> [{ weekIndex: 1, startDate, endDate, dates: [...] }, { weekIndex: 2, ... }]
 */
export function groupVacationDatesByWeek(dates) {
  const sorted = Array.isArray(dates) ? [...dates].filter(Boolean).sort() : [];
  if (sorted.length === 0) return [];

  const weeksMap = new Map();
  for (const dateKey of sorted) {
    const dt = parseDateKeyUTC(dateKey);
    const wd = dt.getUTCDay(); // 0=Sun..6=Sat
    dt.setUTCDate(dt.getUTCDate() - wd);
    const weekKey = formatDateKeyUTC(dt);
    if (!weeksMap.has(weekKey)) {
      weeksMap.set(weekKey, { weekKey, dates: [] });
    }
    weeksMap.get(weekKey).dates.push(dateKey);
  }

  return Array.from(weeksMap.values()).map((w, idx) => ({
    weekIndex: idx + 1,
    weekKey: w.weekKey,
    startDate: w.dates[0],
    endDate: w.dates[w.dates.length - 1],
    dates: w.dates,
  }));
}

/**
 * Determines the current lifecycle phase of a configured vacation:
 * - 'none': no vacation configured or active == false
 * - 'upcoming': today < startDate (roster & setup ready in advance)
 * - 'active': startDate <= today <= endDate (attendance, roster, 09:45 & early-pickup reminders active)
 * - 'post_summary': 1..POST_VACATION_KEEP_DAYS days after endDate (roster auto-cleared, analytics viewable & email sent)
 * - 'expired': > POST_VACATION_KEEP_DAYS days after endDate (auto-cleared, waiting for next vacation)
 */
export function getVacationLifecycle(vacConfig, todayKey) {
  if (!vacConfig || !vacConfig.active || !vacConfig.startDate || !vacConfig.endDate) {
    return { phase: 'none', daysAfterEnd: 0, daysUntilDelete: 0 };
  }
  if (todayKey < vacConfig.startDate) {
    return { phase: 'upcoming', daysAfterEnd: 0, daysUntilDelete: 0 };
  }
  if (todayKey <= vacConfig.endDate) {
    return { phase: 'active', daysAfterEnd: 0, daysUntilDelete: 0 };
  }
  const daysAfterEnd = diffDaysDateKey(vacConfig.endDate, todayKey);
  if (daysAfterEnd <= POST_VACATION_KEEP_DAYS) {
    return {
      phase: 'post_summary',
      daysAfterEnd,
      daysUntilDelete: Math.max(0, POST_VACATION_KEEP_DAYS - daysAfterEnd + 1),
    };
  }
  return { phase: 'expired', daysAfterEnd, daysUntilDelete: 0 };
}

/**
 * Subtracts `deltaMinutes` from an "HH:MM" string and returns "HH:MM" (clamped within same day).
 * Example: subtractMinutesHHMM("14:00", 10) -> "13:50"
 */
export function subtractMinutesHHMM(hhmm, deltaMinutes = 10) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || '').trim());
  if (!m) return '';
  const total = Number(m[1]) * 60 + Number(m[2]) - Number(deltaMinutes || 0);
  if (total < 0) return '00:00';
  const hh = String(Math.floor(total / 60)).padStart(2, '0');
  const mm = String(total % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function hhmmToMinutes(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || '').trim());
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Finds all children with a timed note (e.g. "14:00") whose 10-minute-before trigger falls
 * inside the current check window [nowMin - windowMin + 1 .. nowMin].
 */
export function findDueTimedReminders(dayStatuses, seats, nowHHMM, leadMinutes = 10, windowMinutes = 5) {
  const nowMin = hhmmToMinutes(nowHHMM);
  if (nowMin < 0 || !dayStatuses) return [];
  const due = [];

  for (const [seatId, entry] of Object.entries(dayStatuses)) {
    if (!entry?.reminderTime) continue;
    // Skip kids who didn't arrive / marked absent or on vacation
    if (entry.state === 'absent' || entry.state === 'vacation') continue;
    const triggerHHMM = subtractMinutesHHMM(entry.reminderTime, leadMinutes);
    const triggerMin = hhmmToMinutes(triggerHHMM);
    if (triggerMin < 0) continue;
    if (nowMin >= triggerMin && nowMin < triggerMin + windowMinutes) {
      const seat = seats?.[seatId];
      if (!seat || seat.type !== 'child') continue;
      due.push({
        seatId,
        childName: seat.name || 'ילד',
        house: getSeatHouse(seat) || 'both',
        reminderTime: entry.reminderTime,
        triggerTime: triggerHHMM,
        note: String(entry.note || '').trim(),
      });
    }
  }
  return due;
}

/**
 * Computes comprehensive Vacation Attendance analytics across all vacation dates.
 */
export function computeVacationAnalytics(seats, dates, attendanceByDate, houseFilter = 'all') {
  const allChildren = Object.values(seats || {})
    .filter((s) => s && s.type === 'child' && s.name)
    .map((s) => ({
      id: s.id,
      name: s.name,
      house: getSeatHouse(s) || 'snunit',
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'he'));

  const filteredChildren =
    houseFilter === 'shahaf' || houseFilter === 'snunit'
      ? allChildren.filter((c) => c.house === houseFilter)
      : allChildren;

  const cleanDates = Array.isArray(dates) ? [...dates].sort() : [];
  const totalDays = cleanDates.length;

  const perChildMap = new Map();
  for (const child of filteredChildren) {
    perChildMap.set(child.id, {
      id: child.id,
      name: child.name,
      house: child.house,
      arrived: 0,
      absent: 0,
      vacation: 0,
      pending: 0,
      totalDays,
      attendanceRate: 0,
    });
  }

  const houseTotals = {
    shahaf: { children: 0, arrived: 0, absent: 0, vacation: 0, pending: 0, rate: 0 },
    snunit: { children: 0, arrived: 0, absent: 0, vacation: 0, pending: 0, rate: 0 },
  };
  for (const child of allChildren) {
    if (houseTotals[child.house]) houseTotals[child.house].children++;
  }

  const byDay = [];
  let totalArrived = 0;
  let totalAbsent = 0;
  let totalVacation = 0;
  let totalPending = 0;
  let trackedDays = 0;

  for (const dateKey of cleanDates) {
    const statuses = attendanceByDate?.[dateKey] || {};
    let dayArrived = 0;
    let dayAbsent = 0;
    let dayVacation = 0;
    let dayPending = 0;
    let anyMarkedOnDay = false;

    for (const child of allChildren) {
      const st = statuses[child.id]?.state || 'pending';
      if (st !== 'pending') anyMarkedOnDay = true;
      if (houseTotals[child.house]) {
        houseTotals[child.house][st] = (houseTotals[child.house][st] || 0) + 1;
      }
    }

    for (const child of filteredChildren) {
      const st = statuses[child.id]?.state || 'pending';
      const rec = perChildMap.get(child.id);
      if (st === 'arrived') {
        dayArrived++;
        totalArrived++;
        rec.arrived++;
      } else if (st === 'absent') {
        dayAbsent++;
        totalAbsent++;
        rec.absent++;
      } else if (st === 'vacation') {
        dayVacation++;
        totalVacation++;
        rec.vacation++;
      } else {
        dayPending++;
        totalPending++;
        rec.pending++;
      }
    }

    if (anyMarkedOnDay) trackedDays++;
    const denom = filteredChildren.length || 1;
    byDay.push({
      dateKey,
      shortDate: formatShortDateHe(dateKey),
      dayName: DAY_NAMES_HE[getWeekdayUTC(dateKey)] || '',
      arrived: dayArrived,
      absent: dayAbsent,
      vacation: dayVacation,
      pending: dayPending,
      totalChildren: filteredChildren.length,
      rate: Math.round((dayArrived / denom) * 100),
      hasData: anyMarkedOnDay,
    });
  }

  for (const h of ['shahaf', 'snunit']) {
    const denom = houseTotals[h].children * (totalDays || 1);
    houseTotals[h].rate = denom > 0 ? Math.round((houseTotals[h].arrived / denom) * 100) : 0;
  }

  const perChild = Array.from(perChildMap.values()).map((c) => ({
    ...c,
    missedTotal: c.absent + c.vacation + c.pending,
    attendanceRate: totalDays > 0 ? Math.round((c.arrived / totalDays) * 100) : 0,
  }));

  const mostAbsent = [...perChild]
    .filter((c) => c.absent + c.vacation > 0 || (trackedDays > 0 && c.arrived === 0))
    .sort((a, b) => b.missedTotal - a.missedTotal || a.arrived - b.arrived || a.name.localeCompare(b.name, 'he'));

  const neverArrived = perChild.filter((c) => trackedDays > 0 && c.arrived === 0);
  const fullAttendance = perChild.filter((c) => totalDays > 0 && c.arrived === totalDays);

  const totalSlots = filteredChildren.length * totalDays;
  const overallRate = totalSlots > 0 ? Math.round((totalArrived / totalSlots) * 100) : 0;
  const avgDailyArrived = trackedDays > 0 ? Number((totalArrived / trackedDays).toFixed(1)) : 0;

  return {
    totalChildren: filteredChildren.length,
    totalDays,
    trackedDays,
    totalArrived,
    totalAbsent,
    totalVacation,
    totalPending,
    overallRate,
    avgDailyArrived,
    houseTotals,
    byDay,
    perChild,
    mostAbsent,
    neverArrived,
    fullAttendance,
  };
}

/**
 * Formats a clean Hebrew summary report for Email or WhatsApp sharing.
 */
export function formatVacationSummaryText(vacConfig, analytics) {
  const name = vacConfig?.name || 'ימי חופש';
  const range =
    vacConfig?.startDate && vacConfig?.endDate
      ? `${formatShortDateHe(vacConfig.startDate)}–${formatShortDateHe(vacConfig.endDate)}`
      : '';

  const lines = [
    `📊 סיכום נוכחות — ${name}${range ? ` (${range})` : ''}`,
    `• נוכחות כללית: ${analytics.overallRate}% (${analytics.totalArrived} הגעות מתוך ${analytics.totalChildren * analytics.totalDays} אפשריות)`,
    `• ממוצע ילדים ביום פעיל: ${analytics.avgDailyArrived}`,
    `• ${HOUSES.shahaf.fullLabel}: ${analytics.houseTotals.shahaf.rate}% | ${HOUSES.snunit.fullLabel}: ${analytics.houseTotals.snunit.rate}%`,
    '',
    'פירוט לפי ימים:',
  ];

  for (const d of analytics.byDay) {
    lines.push(
      `• יום ${d.dayName} (${d.shortDate}): ${d.arrived} הגיעו (${d.rate}%), ${d.absent} לא הגיעו, ${d.vacation} בחופש`
    );
  }

  if (analytics.neverArrived.length > 0) {
    lines.push('');
    lines.push(`לא הגיעו כלל בחופש (${analytics.neverArrived.length}):`);
    lines.push(analytics.neverArrived.map((c) => `• ${c.name}`).join('\n'));
  }

  const topMissed = analytics.mostAbsent.filter((c) => c.arrived > 0).slice(0, 10);
  if (topMissed.length > 0) {
    lines.push('');
    lines.push('היעדרויות לפי ילד:');
    for (const c of topMissed) {
      lines.push(`• ${c.name}: הגיע ${c.arrived}/${c.totalDays} ימים (לא הגיע: ${c.absent}, חופש: ${c.vacation})`);
    }
  }

  return lines.join('\n');
}
