import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ADMIN_EMAIL,
  BUS_SHIFTS,
  DEFAULT_BUS_ROWS,
  ESCORT_ROWS,
  createDefaultSeats,
  formatAbsenceAlertMessage,
  getSeatHouse,
  shouldReceiveAbsenceAlert,
} from '../data.js';
import { getAttendanceKey, isAdminEmail, normalizeEmail } from '../store.js';
import {
  buildMorningCalendarUrl,
  buildMorningIcs,
  collectPushTokensForRecipients,
  filterActiveRecipients,
  getWeekSundayKey,
  groupTomorrowRecipients,
  resolveScheduledAction,
  shiftDateKey,
} from '../scripts/send-reminders.mjs';
import {
  buildAbsencePushPayload,
  evaluateQuotaCircuitBreaker,
  extractAlertIdFromEvent,
  resolveAlertRecipientEmails,
} from '../functions/lib/absence-push.mjs';
import {
  buildVacationDates,
  computeVacationAnalytics,
  findDueTimedReminders,
  formatVacationSummaryText,
  getVacationLifecycle,
  groupVacationDatesByWeek,
  sortVacationPlanItems,
  subtractMinutesHHMM,
} from '../vacation-data.js';
import {
  isMorning0945Window,
  resolveWorkingEmailsForHouse,
} from '../scripts/vacation-reminders.mjs';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

console.log('\n🚌 Bus Attendance Automated Test Suite\n');

/* 1. Bus Layout & Seating Integrity */
test('Bus layout has exactly 13 passenger rows (rows 2–14) with middle door on row 9 and 5-seat back bench on row 14', () => {
  assert.equal(DEFAULT_BUS_ROWS.length, 13);
  assert.equal(DEFAULT_BUS_ROWS[0].row, 2);
  assert.equal(DEFAULT_BUS_ROWS[12].row, 14);
  assert.deepEqual(DEFAULT_BUS_ROWS[7].slots, ['lw', 'la', 'aisle', 'door']);
  assert.deepEqual(DEFAULT_BUS_ROWS[12].slots, ['lw', 'la', 'mid', 'ra', 'rw']);
});

test('Default seats map has 51 seats: 47 children, 2 staff, 2 empty', () => {
  const seats = createDefaultSeats();
  const values = Object.values(seats);
  assert.equal(values.length, 51);
  assert.equal(values.filter((s) => s.type === 'child').length, 47);
  assert.equal(values.filter((s) => s.type === 'staff').length, 2);
  assert.equal(values.filter((s) => s.type === 'empty').length, 2);
});

test('Every non-aisle/non-door slot in DEFAULT_BUS_ROWS exists in createDefaultSeats()', () => {
  const seats = createDefaultSeats();
  for (const rowDef of DEFAULT_BUS_ROWS) {
    for (const slot of rowDef.slots) {
      if (slot === 'aisle' || slot === 'door') continue;
      const id = `r${rowDef.row}-${slot}`;
      assert.ok(seats[id], `Missing seat ${id}`);
    }
  }
});

test('Snunit (א׳–ג׳) and Shahaf (ד׳–ו׳) split matches exact admin seating boundaries (24 Snunit + 23 Shahaf = 47)', () => {
  const seats = createDefaultSeats();
  const children = Object.values(seats).filter((s) => s.type === 'child');
  const snunit = children.filter((s) => getSeatHouse(s) === 'snunit');
  const shahaf = children.filter((s) => getSeatHouse(s) === 'shahaf');
  assert.equal(snunit.length, 24);
  assert.equal(shahaf.length, 23);

  // Boundary verification: הילה/תמרה start Shahaf on left; יואל/אביתר start Shahaf on right
  assert.equal(getSeatHouse(seats['r7-lw']), 'snunit'); // יואב ש
  assert.equal(getSeatHouse(seats['r7-la']), 'snunit'); // איתי
  assert.equal(getSeatHouse(seats['r8-lw']), 'shahaf'); // הילה
  assert.equal(getSeatHouse(seats['r8-la']), 'shahaf'); // תמרה
  assert.equal(getSeatHouse(seats['r8-ra']), 'snunit'); // מרק
  assert.equal(getSeatHouse(seats['r8-rw']), 'snunit'); // עומר
  assert.equal(getSeatHouse(seats['r10-ra']), 'shahaf'); // יואל
  assert.equal(getSeatHouse(seats['r10-rw']), 'shahaf'); // אביתר

  // Backwards compatibility: legacy Firestore seat without house field inherits default house
  assert.equal(getSeatHouse({ id: 'r8-lw', type: 'child', name: 'הילה' }), 'shahaf');
  assert.equal(getSeatHouse({ id: 'r8-ra', type: 'child', name: 'מרק' }), 'snunit');
});

test('Weekly clubs schedule counts include Shahaf + Snunit permanently (Sun=16, Mon=13, Tue=0, Wed=15, Thu=10)', () => {
  const seats = Object.values(createDefaultSeats()).filter((s) => s.type === 'child');
  const counts = [0, 1, 2, 3, 4].map(
    (d) => seats.filter((s) => s.clubDays.includes(d)).length
  );
  assert.deepEqual(counts, [16, 13, 0, 15, 10]);
});

/* 2. Shifts & Permissions */
test('Morning and afternoon attendance keys are strictly separated and backwards-compatible', () => {
  assert.equal(getAttendanceKey('2027-01-03', 'morning'), '2027-01-03_morning');
  assert.equal(getAttendanceKey('2027-01-03', 'afternoon'), '2027-01-03');
  assert.equal(BUS_SHIFTS.morning.hasClubs, false);
  assert.equal(BUS_SHIFTS.afternoon.hasClubs, true);
});

test('Admin email check is case-insensitive and rejects all non-admin emails', () => {
  assert.equal(ADMIN_EMAIL, 'adartidhar@gmail.com');
  assert.equal(isAdminEmail('adartidhar@gmail.com'), true);
  assert.equal(isAdminEmail('  AdarTidhar@GMAIL.COM '), true);
  assert.equal(isAdminEmail('other@gmail.com'), false);
  assert.equal(isAdminEmail(''), false);
  assert.equal(normalizeEmail(' Gil@Gmail.com '), 'gil@gmail.com');
});

test('Escort roster defines exactly the 3 rows from the team Excel', () => {
  assert.deepEqual(
    ESCORT_ROWS.map((r) => r.label),
    ['הסעת בוקר', 'הסעת צהריים', 'הסעה למגן']
  );
});

/* 3. Date & Week Arithmetic */
test('getWeekSundayKey maps every Sun–Sat date to its week Sunday', () => {
  assert.equal(getWeekSundayKey('2027-01-03'), '2027-01-03'); // Sunday
  assert.equal(getWeekSundayKey('2027-01-07'), '2027-01-03'); // Thursday
  assert.equal(getWeekSundayKey('2027-01-09'), '2027-01-03'); // Saturday
  assert.equal(shiftDateKey('2027-01-03', 7), '2027-01-10');
});

/* 4. Email & Push Reminder Scheduling & Grouping */
test('resolveScheduledAction fires Thursday 16:00-17:00 and Sat-Wed 19:00-20:00, skips Fri & other hours', () => {
  assert.equal(resolveScheduledAction(4, 16), 'thursday'); // Thu 16:00
  assert.equal(resolveScheduledAction(4, 17), 'thursday'); // Thu 17:00 (jitter window)
  assert.equal(resolveScheduledAction(4, 19), null); // Thu night -> Fri is weekend, no tomorrow bus!
  assert.equal(resolveScheduledAction(5, 19), null); // Fri night -> Sat is weekend!
  assert.equal(resolveScheduledAction(6, 19), 'tomorrow'); // Sat night -> Sun bus!
  assert.equal(resolveScheduledAction(0, 19), 'tomorrow'); // Sun night -> Mon bus!
  assert.equal(resolveScheduledAction(3, 20), 'tomorrow'); // Wed night -> Thu bus!
  assert.equal(resolveScheduledAction(1, 18), null); // Wrong UTC DST hour -> skip!
});

test('groupTomorrowRecipients notifies ONLY morning shift escorts (ignores afternoon & magen) and resolves missing emails by name', () => {
  const team = [
    { name: 'אדר', email: 'adartidhar@gmail.com' },
    { name: 'גיל', email: 'gil@gmail.com' },
    { name: 'סהר', email: 'sahar@gmail.com' },
    { name: 'שקד', email: 'shaked@gmail.com' },
  ];
  const cells = {
    '1_morning': {
      cancelled: false,
      people: [
        { name: 'גיל', email: 'gil@gmail.com' },
        { name: 'סהר', email: '' }, // resolved by name lookup!
      ],
    },
    '1_afternoon': {
      cancelled: false,
      people: [{ name: 'שקד', email: 'shaked@gmail.com' }],
    },
    '1_magen': {
      cancelled: false,
      people: [{ name: 'אדר', email: 'adartidhar@gmail.com' }],
    },
  };

  const recipients = groupTomorrowRecipients(cells, 1, team);
  assert.equal(recipients.length, 2);
  assert.deepEqual(
    recipients.map((r) => r.email).sort(),
    ['gil@gmail.com', 'sahar@gmail.com']
  );

  // Cancelled morning shift sends zero emails
  const cancelledCells = {
    '1_morning': { cancelled: true, people: [{ name: 'גיל', email: 'gil@gmail.com' }] },
  };
  assert.equal(groupTomorrowRecipients(cancelledCells, 1, team).length, 0);
});

test('Morning calendar link & .ics attachment include 07:15 Israel time and 06:30/07:00 VALARM triggers', () => {
  const url = buildMorningCalendarUrl('2027-01-04');
  assert.ok(url.includes('20270104T071500/20270104T074500'));
  assert.ok(url.includes('Asia/Jerusalem'));

  const ics = buildMorningIcs('2027-01-04', 'גיל');
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('DTSTART;TZID=Asia/Jerusalem:20270104T071500'));
  assert.ok(ics.includes('TRIGGER:-PT45M'));
  assert.ok(ics.includes('TRIGGER:-PT15M'));
  assert.ok(ics.includes('גיל יקר'));
});

test('Opted-out users receive zero emails (morning & Thursday) until they turn notifications back on', () => {
  const team = [
    { name: 'אדר', email: 'adartidhar@gmail.com' },
    { name: 'גיל', email: 'gil@gmail.com' },
    { name: 'סהר', email: 'sahar@gmail.com' },
  ];
  const cells = {
    '1_morning': {
      cancelled: false,
      people: [
        { name: 'גיל', email: 'gil@gmail.com' },
        { name: 'סהר', email: 'sahar@gmail.com' },
      ],
    },
  };
  const optedOut = new Set(['gil@gmail.com']);

  const morningRecs = groupTomorrowRecipients(cells, 1, team, optedOut);
  assert.deepEqual(morningRecs.map((r) => r.email), ['sahar@gmail.com']);

  const thuRecs = filterActiveRecipients(team, optedOut);
  assert.deepEqual(thuRecs.map((r) => r.email).sort(), ['adartidhar@gmail.com', 'sahar@gmail.com']);

  // Turning back on restores them
  optedOut.delete('gil@gmail.com');
  assert.equal(groupTomorrowRecipients(cells, 1, team, optedOut).length, 2);
  assert.equal(filterActiveRecipients(team, optedOut).length, 3);
});

test('Push notifications only target opted-in devices and operate independently from email opt-out', () => {
  const recipients = [
    { name: 'גיל', email: 'gil@gmail.com' },
    { name: 'סהר', email: 'sahar@gmail.com' },
    { name: 'אדר', email: 'adartidhar@gmail.com' },
  ];
  const prefsByEmail = new Map([
    ['gil@gmail.com', { emailNotifications: false, pushNotifications: true, fcmTokens: ['fcm_token_gil_device_1'] }],
    ['sahar@gmail.com', { emailNotifications: true, pushNotifications: false, fcmTokens: ['fcm_token_sahar_ignored'] }],
    ['adartidhar@gmail.com', { emailNotifications: true, pushNotifications: true, fcmTokens: ['fcm_token_adar_1', 'fcm_token_adar_2'] }],
  ]);

  const targets = collectPushTokensForRecipients(recipients, prefsByEmail);
  assert.equal(targets.length, 3);
  assert.deepEqual(
    targets.map((t) => `${t.email}:${t.token}`),
    [
      'gil@gmail.com:fcm_token_gil_device_1',
      'adartidhar@gmail.com:fcm_token_adar_1',
      'adartidhar@gmail.com:fcm_token_adar_2',
    ]
  );
});

/* 5. Security Rules & Production Config Sanity */
test('firestore.rules enforces email_verified, Leader role, self-only staff rename, absence lock, house & push schemas', () => {
  const rules = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.ok(rules.includes("userEmail() == 'adartidhar@gmail.com'"));
  assert.ok(rules.includes("get('email_verified', false) == true"));
  assert.ok(rules.includes("function isLeader()"));
  assert.ok(rules.includes("function isLeaderOrAdmin()"));
  assert.ok(rules.includes("entry.state in ['arrived', 'pending'] || isLeaderOrAdmin()"));
  assert.ok(rules.includes("function isValidSelfStaffNameUpdate("));
  assert.ok(rules.includes("data.role in ['staff', 'leader']"));
  assert.ok(rules.includes("validHouses = ['', 'snunit', 'shahaf']"));
  assert.ok(rules.includes("data.house in ['', 'snunit', 'shahaf', 'both']"));
  assert.ok(rules.includes('pushNotifications'));
  assert.ok(rules.includes('fcmTokens'));
  assert.ok(rules.includes('alertRecipients'));
  assert.ok(rules.includes('alertRecipientsCustom'));
  assert.ok(rules.includes('isValidAbsenceAlert'));
  assert.ok(rules.includes('isValidEmailList15'));
  assert.ok(/match \/config\/busLayout[\s\S]*allow create: if isAdmin\(\)/.test(rules));
  assert.ok(/match \/config\/busLayout[\s\S]*allow update: if isLeaderOrAdmin\(\)/.test(rules));
  assert.ok(/match \/staff\/\{emailId\}[\s\S]*allow create: if isAdmin\(\)/.test(rules));
  assert.ok(/match \/staff\/\{emailId\}[\s\S]*isValidSelfStaffNameUpdate/.test(rules));
  assert.ok(/match \/schedules\/\{weekId\}[\s\S]*allow create: if isAuthorized\(\)/.test(rules));
  assert.ok(/match \/userPrefs\/\{emailId\}[\s\S]*allow delete: if isAuthorized\(\) && userEmail\(\) == emailId;/.test(rules));
  assert.ok(/match \/absenceAlerts\/\{alertId\}[\s\S]*allow create: if isLeaderOrAdmin\(\)/.test(rules));
  assert.ok(/match \/absenceAlerts\/\{alertId\}[\s\S]*allow update: if false;/.test(rules));
  assert.ok(/match \/reminderLogs\/\{logId\}[\s\S]*allow read, write: if false;/.test(rules));
});

test('formatAbsenceAlertMessage formats today, future date, and multi-day range in exact Hebrew', () => {
  // Today (Sunday 2027-01-03) afternoon
  const todayMsg = formatAbsenceAlertMessage(
    { childName: 'אביגיל', shift: 'afternoon', dateKey: '2027-01-03', note: '' },
    '2027-01-03'
  );
  assert.equal(todayMsg, 'אביגיל לא מגיע בהסעת צהריים היום (יום ראשון 03/01)');

  // Future date (Tuesday 2027-01-05) morning with parent note
  const futureMsg = formatAbsenceAlertMessage(
    { childName: 'אדם', shift: 'morning', dateKey: '2027-01-05', note: 'חולה' },
    '2027-01-03'
  );
  assert.equal(futureMsg, 'אדם לא מגיע בהסעת בוקר בתאריך 05/01 ביום שלישי (חולה)');

  // Multi-day range (Sun 03/01 -> Tue 05/01) both shifts
  const rangeMsg = formatAbsenceAlertMessage(
    {
      childName: 'הילה',
      shift: 'both',
      dateKey: '2027-01-03',
      endDateKey: '2027-01-05',
      note: 'נעדר (03/01–05/01)',
    },
    '2027-01-03'
  );
  assert.equal(
    rangeMsg,
    'הילה לא מגיע בהסעות בוקר וצהריים מתאריך 03/01 (יום ראשון) עד תאריך 05/01 (יום שלישי)'
  );
});

test('shouldReceiveAbsenceAlert respects exact targetEmails list and excludes sender & unselected staff', () => {
  const targetedAlert = {
    childName: 'אביגיל',
    targetHouse: 'shahaf',
    targetEmails: ['gil@gmail.com'],
    createdByEmail: 'adartidhar@gmail.com',
  };
  // Selected recipient receives alert
  assert.equal(shouldReceiveAbsenceAlert(targetedAlert, 'gil@gmail.com', 'shahaf'), true);
  // Sender NEVER receives own alert
  assert.equal(shouldReceiveAbsenceAlert(targetedAlert, 'adartidhar@gmail.com', 'shahaf'), false);
  // Unselected colleague (even in same house or 'both') does NOT receive alert
  assert.equal(shouldReceiveAbsenceAlert(targetedAlert, 'shaked@gmail.com', 'shahaf'), false);
  assert.equal(shouldReceiveAbsenceAlert(targetedAlert, 'sahar@gmail.com', 'snunit'), false);

  // Empty targetEmails list sends to nobody
  const mutedAlert = { ...targetedAlert, targetEmails: [] };
  assert.equal(shouldReceiveAbsenceAlert(mutedAlert, 'gil@gmail.com', 'shahaf'), false);

  // Legacy fallback without targetEmails uses targetHouse
  const houseOnlyAlert = {
    childName: 'אביגיל',
    targetHouse: 'snunit',
    createdByEmail: 'sahar@gmail.com',
  };
  assert.equal(shouldReceiveAbsenceAlert(houseOnlyAlert, 'noa@gmail.com', 'snunit'), true);
  assert.equal(shouldReceiveAbsenceAlert(houseOnlyAlert, 'gil@gmail.com', 'shahaf'), false);
  assert.equal(shouldReceiveAbsenceAlert(houseOnlyAlert, 'shaked@gmail.com', 'both'), true);
});

test('sendAbsencePush extracts alertId cleanly from Eventarc Firestore CloudEvent subject', () => {
  assert.equal(
    extractAlertIdFromEvent({ subject: 'documents/absenceAlerts/abc_123' }),
    'abc_123'
  );
  assert.equal(
    extractAlertIdFromEvent({ document: 'projects/nirim-bus-7e96a/databases/(default)/documents/absenceAlerts/xyz999' }),
    'xyz999'
  );
  assert.equal(extractAlertIdFromEvent({ subject: 'documents/other/foo' }), '');
});

test('90% quota circuit breaker allows normal traffic, trips automatically at 90% daily/monthly, and stays paused', () => {
  const day1 = new Date('2027-01-03T10:00:00Z');
  const day2 = new Date('2027-01-04T10:00:00Z');
  const cfg = { dailyLimit: 100, monthlyLimit: 500, shutoffRatio: 0.9 }; // 90/day, 450/month

  // Normal usage under 90%
  const ok = evaluateQuotaCircuitBreaker(
    { dayKey: '2027-01-03', monthKey: '2027-01', dailyCount: 88, monthlyCount: 88, paused: false },
    day1,
    cfg
  );
  assert.equal(ok.allowed, true);
  assert.equal(ok.justTripped, false);
  assert.equal(ok.nextState.dailyCount, 89);

  // Hits 90% daily threshold -> automatically pauses!
  const dailyTrip = evaluateQuotaCircuitBreaker(ok.nextState, day1, cfg);
  assert.equal(dailyTrip.allowed, false);
  assert.equal(dailyTrip.justTripped, true);
  assert.equal(dailyTrip.nextState.paused, true);
  assert.ok(dailyTrip.reason.includes('daily_90_percent'));

  // Subsequent calls remain permanently paused (no duplicate admin warning)
  const stillPaused = evaluateQuotaCircuitBreaker(dailyTrip.nextState, day2, cfg);
  assert.equal(stillPaused.allowed, false);
  assert.equal(stillPaused.justTripped, false);

  // Monthly 90% threshold across a new day -> automatically pauses!
  const monthlyTrip = evaluateQuotaCircuitBreaker(
    { dayKey: '2027-01-03', monthKey: '2027-01', dailyCount: 50, monthlyCount: 449, paused: false },
    day2,
    cfg
  );
  assert.equal(monthlyTrip.allowed, false);
  assert.equal(monthlyTrip.justTripped, true);
  assert.equal(monthlyTrip.nextState.paused, true);
  assert.equal(monthlyTrip.nextState.dailyCount, 1); // rolled over to day2
  assert.equal(monthlyTrip.nextState.monthlyCount, 450);
  assert.ok(monthlyTrip.reason.includes('monthly_90_percent'));
});

test('sendAbsencePush resolves exact recipients (excluding sender) and builds valid OS Web Push payload', () => {
  const recipients = resolveAlertRecipientEmails({
    createdByEmail: 'adartidhar@gmail.com',
    targetEmails: ['gil@gmail.com', 'adartidhar@gmail.com', 'GIL@gmail.com'],
  });
  assert.deepEqual(recipients, ['gil@gmail.com']);

  // Empty explicit targetEmails sends to nobody
  assert.deepEqual(
    resolveAlertRecipientEmails({ createdByEmail: 'adartidhar@gmail.com', targetEmails: [] }),
    []
  );

  const payload = buildAbsencePushPayload({
    alertId: 'a123',
    alert: { childName: 'אביגיל', shift: 'afternoon', dateKey: '2027-01-03', note: '' },
    tokens: ['tok_1234567890'],
    todayKey: '2027-01-03',
  });
  assert.equal(payload.notification.body, 'אביגיל לא מגיע בהסעת צהריים היום (יום ראשון 03/01)');
  assert.equal(payload.data.tag, 'bus-absence-a123');
  assert.equal(payload.webpush.notification.tag, 'bus-absence-a123');
  assert.ok(payload.webpush.notification.icon.endsWith('/icons/icon-192.png'));
});

test('Vacation dates generator builds Sun-Thu working days and lifecycle handles active, 5-day post_summary, and expired', () => {
  // Sun 2027-04-11 to Sun 2027-04-18 -> excludes Fri 16 & Sat 17 -> 6 working days
  const dates = buildVacationDates('2027-04-11', '2027-04-18', false);
  assert.deepEqual(dates, [
    '2027-04-11',
    '2027-04-12',
    '2027-04-13',
    '2027-04-14',
    '2027-04-15',
    '2027-04-18',
  ]);
  const weeks = groupVacationDatesByWeek(dates);
  assert.equal(weeks.length, 2);
  assert.equal(weeks[0].weekIndex, 1);
  assert.equal(weeks[0].dates.length, 5);
  assert.equal(weeks[1].weekIndex, 2);
  assert.deepEqual(weeks[1].dates, ['2027-04-18']);

  const cfg = { active: true, id: 'vac_pesach', name: 'חופשת פסח', startDate: '2027-04-11', endDate: '2027-04-15', dates: dates.slice(0, 5) };
  assert.equal(getVacationLifecycle(cfg, '2027-04-10').phase, 'upcoming');
  assert.equal(getVacationLifecycle(cfg, '2027-04-11').phase, 'active');
  assert.equal(getVacationLifecycle(cfg, '2027-04-15').phase, 'active');
  assert.equal(getVacationLifecycle(cfg, '2027-04-16').phase, 'post_summary');
  assert.equal(getVacationLifecycle(cfg, '2027-04-20').phase, 'post_summary');
  assert.equal(getVacationLifecycle(cfg, '2027-04-21').phase, 'expired');
});

test('Vacation timed reminders fire 10 minutes before reminderTime and skip absent/vacation children', () => {
  assert.equal(subtractMinutesHHMM('14:00', 10), '13:50');
  assert.equal(subtractMinutesHHMM('09:05', 10), '08:55');

  const seats = createDefaultSeats();
  const statuses = {
    'r8-lw': { state: 'arrived', note: 'הולכת הביתה ב-14:00', reminderTime: '14:00' }, // הילה (shahaf)
    'r2-lw': { state: 'absent', note: 'חולה', reminderTime: '14:00' }, // skipped because absent
    'r3-lw': { state: 'arrived', note: 'יוצא ב-12:30', reminderTime: '12:30' }, // not due at 13:50
  };
  const dueAt1350 = findDueTimedReminders(statuses, seats, '13:50', 10, 12);
  assert.equal(dueAt1350.length, 1);
  assert.equal(dueAt1350[0].childName, 'הילה');
  assert.equal(dueAt1350[0].house, 'shahaf');
  assert.equal(dueAt1350[0].triggerTime, '13:50');

  assert.equal(isMorning0945Window('09:45', 15), true);
  assert.equal(isMorning0945Window('09:55', 15), true);
  assert.equal(isMorning0945Window('09:40', 15), false);
  assert.equal(isMorning0945Window('10:05', 15), false);

  const shahafWorkers = resolveWorkingEmailsForHouse(
    { shahaf: [{ name: 'גיל', email: 'gil@gmail.com' }], snunit: [{ name: 'מאיר', email: 'meir@gmail.com' }] },
    'shahaf',
    []
  );
  assert.deepEqual(shahafWorkers, ['gil@gmail.com']);
});

test('Vacation analytics calculates overall rate, house split, per-day bars, never-arrived, and summary text', () => {
  const seats = createDefaultSeats();
  const dates = ['2027-04-11', '2027-04-12'];
  const att = {
    '2027-04-11': {
      'r8-lw': { state: 'arrived', note: '', reminderTime: '' },
      'r2-lw': { state: 'absent', note: 'חולה', reminderTime: '' },
    },
    '2027-04-12': {
      'r8-lw': { state: 'arrived', note: '', reminderTime: '' },
      'r2-lw': { state: 'vacation', note: 'חו״ל', reminderTime: '' },
    },
  };
  const an = computeVacationAnalytics(seats, dates, att, 'all');
  assert.equal(an.totalChildren, 47);
  assert.equal(an.totalDays, 2);
  assert.equal(an.totalArrived, 2);
  assert.equal(an.totalAbsent, 1);
  assert.equal(an.totalVacation, 1);
  assert.equal(an.fullAttendance.length, 1);
  assert.equal(an.fullAttendance[0].name, 'הילה');
  assert.equal(an.byDay.length, 2);

  const text = formatVacationSummaryText({ name: 'חופשת פסח', startDate: '2027-04-11', endDate: '2027-04-12' }, an);
  assert.ok(text.includes('חופשת פסח'));
  assert.ok(text.includes('שחף'));
  assert.ok(text.includes('סנונית'));
});

test('Vacation daily schedule sorts activities/tasks by time (undated last) and filters by house + all', () => {
  const items = {
    a1: { id: 'a1', type: 'activity', time: '12:30', title: 'ארוחת צהריים', house: 'all', updatedAt: 10 },
    a2: { id: 'a2', type: 'activity', time: '09:00', title: 'ארוחת בוקר', house: 'all', updatedAt: 20 },
    t1: { id: 't1', type: 'task', time: '', title: 'להכין חומרים ליצירה', house: 'shahaf', updatedAt: 5 },
    t2: { id: 't2', type: 'activity', time: '10:30', title: 'משחקי מים', house: 'snunit', updatedAt: 15 },
  };
  const shahafList = sortVacationPlanItems(items, 'shahaf');
  assert.deepEqual(
    shahafList.map((i) => i.id),
    ['a2', 'a1', 't1']
  );
  const snunitList = sortVacationPlanItems(items, 'snunit');
  assert.deepEqual(
    snunitList.map((i) => i.id),
    ['a2', 't2', 'a1']
  );
});

test('firestore.rules secures /config/vacationConfig, /vacationRosterDays, /vacationAttendance, and /vacationSchedule', () => {
  const rules = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.ok(/match \/config\/vacationConfig[\s\S]*allow create, update: if isLeaderOrAdmin\(\)/.test(rules));
  assert.ok(/match \/vacationRosterDays\/\{docId\}[\s\S]*isValidVacationRosterUpdate/.test(rules));
  assert.ok(/match \/vacationAttendance\/\{docId\}[\s\S]*isValidVacationAttendanceUpdate/.test(rules));
  assert.ok(/match \/vacationSchedule\/\{docId\}[\s\S]*isValidVacationScheduleUpdate/.test(rules));
  assert.ok(rules.includes('isActiveVacationDate(data.vacationId, data.dateKey)'));
  assert.ok(rules.includes("entry.state in ['arrived', 'absent', 'vacation', 'pending']"));
  assert.ok(rules.includes('reminderTime'));
  assert.ok(rules.includes("data.type in ['activity', 'task']"));
});

test('firebase-config.js points to live project nirim-bus-7e96a with live Web Push VAPID key', () => {
  const cfg = fs.readFileSync(new URL('../firebase-config.js', import.meta.url), 'utf8');
  assert.ok(cfg.includes('nirim-bus-7e96a'));
  assert.ok(!cfg.includes("apiKey: 'PASTE_YOUR_"));
  assert.ok(!cfg.includes("fcmVapidKey = 'PASTE_YOUR_"));
});

console.log(`\nResults: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

