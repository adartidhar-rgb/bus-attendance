// Admin email — only this Google account can edit seating, clubs, and approve team members.
export const ADMIN_EMAIL = 'adartidhar@gmail.com';

export const DAY_NAMES_HE = [
  'ראשון',
  'שני',
  'שלישי',
  'רביעי',
  'חמישי',
  'שישי',
  'שבת',
];

export const DAY_SHORT_HE = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];

// School bus active days (Sunday = 0 through Thursday = 4)
export const SCHOOL_DAYS = [0, 1, 2, 3, 4];

/**
 * Seat columns (top-down bus view facing forward, matching the seating chart):
 * - lw: Left Window (behind driver)
 * - la: Left Aisle
 * - mid: Center back seat (Row 14 only)
 * - ra: Right Aisle
 * - rw: Right Window (door side; Row 9 is the middle door)
 *
 * Visual rendering in RTL/LTR:
 * The bus layout itself uses `direction: ltr` inside the chassis so Left side (Driver)
 * stays physically on the LEFT and Right side (Doors) stays physically on the RIGHT,
 * matching the user's exact seating chart photo!
 */
export const DEFAULT_BUS_ROWS = [
  { row: 2, slots: ['lw', 'la', 'aisle', 'ra', 'rw'] },
  { row: 3, slots: ['lw', 'la', 'aisle', 'ra', 'rw'] },
  { row: 4, slots: ['lw', 'la', 'aisle', 'ra', 'rw'] },
  { row: 5, slots: ['lw', 'la', 'aisle', 'ra', 'rw'] },
  { row: 6, slots: ['lw', 'la', 'aisle', 'ra', 'rw'] },
  { row: 7, slots: ['lw', 'la', 'aisle', 'ra', 'rw'] },
  { row: 8, slots: ['lw', 'la', 'aisle', 'ra', 'rw'] },
  { row: 9, slots: ['lw', 'la', 'aisle', 'door'] }, // Middle door on right side
  { row: 10, slots: ['lw', 'la', 'aisle', 'ra', 'rw'] },
  { row: 11, slots: ['lw', 'la', 'aisle', 'ra', 'rw'] },
  { row: 12, slots: ['lw', 'la', 'aisle', 'ra', 'rw'] },
  { row: 13, slots: ['lw', 'la', 'aisle', 'ra', 'rw'] },
  { row: 14, slots: ['lw', 'la', 'mid', 'ra', 'rw'] }, // 5-seat back bench
];

export const HOUSES = {
  snunit: { id: 'snunit', label: 'סנונית', grades: 'א׳–ג׳', fullLabel: 'סנונית (א׳–ג׳)' },
  shahaf: { id: 'shahaf', label: 'שחף', grades: 'ד׳–ו׳', fullLabel: 'שחף (ד׳–ו׳)' },
};

export const STAFF_HOUSE_OPTIONS = [
  { id: 'shahaf', label: 'שחף (ד׳–ו׳)' },
  { id: 'snunit', label: 'סנונית (א׳–ג׳)' },
  { id: 'both', label: 'שניהם / כללי' },
];

export const STAFF_ROLE_OPTIONS = [
  { id: 'staff', label: 'מדריך/ה' },
  { id: 'leader', label: 'מוביל/ה' },
];

/**
 * Initial bus seats map keyed by seat ID (e.g. "r2-lw").
 * Transcribed directly from the seating chart & weekly clubs whiteboard photos.
 * clubDays: array of JS weekday numbers (0=ראשון, 1=שני, 2=שלישי, 3=רביעי, 4=חמישי)
 * house: 'snunit' (א׳–ג׳) | 'shahaf' (ד׳–ו׳) | ''
 * Split confirmed by Admin:
 * - Left side (lw, la): rows 2–7 = snunit, rows 8–14 (from הילה & תמרה back) = shahaf
 * - Right side (ra, rw): rows 3–8 = snunit, rows 10–14 (from יואל & אביתר back) = shahaf
 */
export function createDefaultSeats() {
  const list = [
    // Row 2
    { id: 'r2-lw', row: 2, col: 'lw', name: 'יואב ל', type: 'child', house: 'snunit', clubDays: [0, 3] },
    { id: 'r2-la', row: 2, col: 'la', name: 'ניר', type: 'child', house: 'snunit', clubDays: [0, 1] },
    { id: 'r2-ra', row: 2, col: 'ra', name: 'מדריך', type: 'staff', house: '', clubDays: [] },
    { id: 'r2-rw', row: 2, col: 'rw', name: 'מדריך', type: 'staff', house: '', clubDays: [] },

    // Row 3
    { id: 'r3-lw', row: 3, col: 'lw', name: 'יונתן', type: 'child', house: 'snunit', clubDays: [3] },
    { id: 'r3-la', row: 3, col: 'la', name: 'יובל', type: 'child', house: 'snunit', clubDays: [0, 1] },
    { id: 'r3-ra', row: 3, col: 'ra', name: 'אפק', type: 'child', house: 'snunit', clubDays: [0, 3] },
    { id: 'r3-rw', row: 3, col: 'rw', name: 'נויה ג', type: 'child', house: 'snunit', clubDays: [] },

    // Row 4
    { id: 'r4-lw', row: 4, col: 'lw', name: 'יותם', type: 'child', house: 'snunit', clubDays: [0, 3] },
    { id: 'r4-la', row: 4, col: 'la', name: 'אסיף', type: 'child', house: 'snunit', clubDays: [0, 3] },
    { id: 'r4-ra', row: 4, col: 'ra', name: 'ארבל ס', type: 'child', house: 'snunit', clubDays: [] },
    { id: 'r4-rw', row: 4, col: 'rw', name: 'ליאל', type: 'child', house: 'snunit', clubDays: [3] },

    // Row 5
    { id: 'r5-lw', row: 5, col: 'lw', name: 'רז', type: 'child', house: 'snunit', clubDays: [] },
    { id: 'r5-la', row: 5, col: 'la', name: 'אורי', type: 'child', house: 'snunit', clubDays: [3, 4] },
    { id: 'r5-ra', row: 5, col: 'ra', name: 'איתן', type: 'child', house: 'snunit', clubDays: [0, 3] },
    { id: 'r5-rw', row: 5, col: 'rw', name: 'יאיר', type: 'child', house: 'snunit', clubDays: [1] },

    // Row 6
    { id: 'r6-lw', row: 6, col: 'lw', name: 'נויה ע', type: 'child', house: 'snunit', clubDays: [0, 1] },
    { id: 'r6-la', row: 6, col: 'la', name: 'ליאם', type: 'child', house: 'snunit', clubDays: [] },
    { id: 'r6-ra', row: 6, col: 'ra', name: 'שירה', type: 'child', house: 'snunit', clubDays: [] },
    { id: 'r6-rw', row: 6, col: 'rw', name: 'גאיה', type: 'child', house: 'snunit', clubDays: [0, 1, 4] },

    // Row 7
    { id: 'r7-lw', row: 7, col: 'lw', name: 'יואב ש', type: 'child', house: 'snunit', clubDays: [1, 4] },
    { id: 'r7-la', row: 7, col: 'la', name: 'איתי', type: 'child', house: 'snunit', clubDays: [] },
    { id: 'r7-ra', row: 7, col: 'ra', name: 'אביאל', type: 'child', house: 'snunit', clubDays: [] },
    { id: 'r7-rw', row: 7, col: 'rw', name: 'ארבל ק', type: 'child', house: 'snunit', clubDays: [] },

    // Row 8 (הילה & תמרה start Shahaf on left; מרק & עומר finish Snunit on right)
    { id: 'r8-lw', row: 8, col: 'lw', name: 'הילה', type: 'child', house: 'shahaf', clubDays: [] },
    { id: 'r8-la', row: 8, col: 'la', name: 'תמרה', type: 'child', house: 'shahaf', clubDays: [] },
    { id: 'r8-ra', row: 8, col: 'ra', name: 'מרק', type: 'child', house: 'snunit', clubDays: [4] },
    { id: 'r8-rw', row: 8, col: 'rw', name: 'עומר', type: 'child', house: 'snunit', clubDays: [1, 4] },

    // Row 9 (Right side is middle bus door)
    { id: 'r9-lw', row: 9, col: 'lw', name: 'דר', type: 'child', house: 'shahaf', clubDays: [] },
    { id: 'r9-la', row: 9, col: 'la', name: 'אביגיל', type: 'child', house: 'shahaf', clubDays: [0, 3, 4] },

    // Row 10 (יואל & אביתר start Shahaf on right)
    { id: 'r10-lw', row: 10, col: 'lw', name: 'עידו', type: 'child', house: 'shahaf', clubDays: [] },
    { id: 'r10-la', row: 10, col: 'la', name: 'פלג', type: 'child', house: 'shahaf', clubDays: [1, 3, 4] },
    { id: 'r10-ra', row: 10, col: 'ra', name: 'יואל', type: 'child', house: 'shahaf', clubDays: [] },
    { id: 'r10-rw', row: 10, col: 'rw', name: 'אביתר', type: 'child', house: 'shahaf', clubDays: [0, 1] },

    // Row 11
    { id: 'r11-lw', row: 11, col: 'lw', name: 'מיה', type: 'child', house: 'shahaf', clubDays: [] },
    { id: 'r11-la', row: 11, col: 'la', name: 'עופרי', type: 'child', house: 'shahaf', clubDays: [0] },
    { id: 'r11-ra', row: 11, col: 'ra', name: 'יותם', type: 'child', house: 'shahaf', clubDays: [4] },
    { id: 'r11-rw', row: 11, col: 'rw', name: 'ענבר', type: 'child', house: 'shahaf', clubDays: [0, 1, 3] },

    // Row 12
    { id: 'r12-lw', row: 12, col: 'lw', name: 'איילה', type: 'child', house: 'shahaf', clubDays: [4] },
    { id: 'r12-la', row: 12, col: 'la', name: 'זיו', type: 'child', house: 'shahaf', clubDays: [] },
    { id: 'r12-ra', row: 12, col: 'ra', name: 'טליה', type: 'child', house: 'shahaf', clubDays: [] },
    { id: 'r12-rw', row: 12, col: 'rw', name: 'עמליה', type: 'child', house: 'shahaf', clubDays: [0] },

    // Row 13
    { id: 'r13-lw', row: 13, col: 'lw', name: 'ארד', type: 'child', house: 'shahaf', clubDays: [] },
    { id: 'r13-la', row: 13, col: 'la', name: 'שירה', type: 'child', house: 'shahaf', clubDays: [0, 3, 4] },
    { id: 'r13-ra', row: 13, col: 'ra', name: 'אריאל', type: 'child', house: 'shahaf', clubDays: [0, 1, 3] },
    { id: 'r13-rw', row: 13, col: 'rw', name: '', type: 'empty', house: '', clubDays: [] },

    // Row 14 (Back bench — 5 seats)
    { id: 'r14-lw', row: 14, col: 'lw', name: 'אלה', type: 'child', house: 'shahaf', clubDays: [1, 3] },
    { id: 'r14-la', row: 14, col: 'la', name: 'אנה', type: 'child', house: 'shahaf', clubDays: [1, 3] },
    { id: 'r14-mid', row: 14, col: 'mid', name: '', type: 'empty', house: '', clubDays: [] },
    { id: 'r14-ra', row: 14, col: 'ra', name: 'און', type: 'child', house: 'shahaf', clubDays: [] },
    { id: 'r14-rw', row: 14, col: 'rw', name: 'נתן', type: 'child', house: 'shahaf', clubDays: [] },
  ];

  const map = {};
  for (const seat of list) {
    map[seat.id] = seat;
  }
  return map;
}

export const DEFAULT_SEAT_HOUSES = Object.fromEntries(
  Object.values(createDefaultSeats()).map((seat) => [seat.id, seat.house || ''])
);

export function getSeatHouse(seat) {
  if (!seat || seat.type !== 'child') return '';
  if (seat.house === 'snunit' || seat.house === 'shahaf') return seat.house;
  return DEFAULT_SEAT_HOUSES[seat.id] || '';
}

export const QUICK_ABSENCE_NOTES = [
  'הורה הודיע בבוקר',
  'חולה',
  'איסוף פרטי',
  'חופשה / אירוע',
];

export const BUS_SHIFTS = {
  morning: { id: 'morning', label: 'בוקר', fullLabel: 'הסעת בוקר', hasClubs: false },
  afternoon: { id: 'afternoon', label: 'צהריים', fullLabel: 'הסעת צהריים', hasClubs: true },
};

// Rows in the weekly escort roster table (matching the team's Excel)
export const ESCORT_ROWS = [
  { id: 'morning', label: 'הסעת בוקר', timeHint: '07:15' },
  { id: 'afternoon', label: 'הסעת צהריים', timeHint: '' },
  { id: 'magen', label: 'הסעה למגן', timeHint: '' },
];

function parseDateKeyLocal(dateKey) {
  const [y, m, d] = String(dateKey || '').split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function formatShortDate(dateKey) {
  const parts = String(dateKey || '').split('-');
  if (parts.length !== 3) return String(dateKey || '');
  return `${parts[2]}/${parts[1]}`;
}

/**
 * Formats an absence alert message matching the user's exact Hebrew phrasing:
 * - Today: "[ילד] לא מגיע בהסעת [צהריים/בוקר] היום (יום X DD/MM)"
 * - Other date: "[ילד] לא מגיע בהסעת [צהריים/בוקר] בתאריך DD/MM ביום X"
 * - Multi-day range: "[ילד] לא מגיע בהסעות בוקר וצהריים מתאריך DD/MM (יום X) עד תאריך DD/MM (יום Y)"
 */
export function formatAbsenceAlertMessage(alert, todayKey) {
  const childName = String(alert?.childName || '').trim() || 'ילד';
  const shiftPhrase =
    alert?.shift === 'both'
      ? 'בהסעות בוקר וצהריים'
      : alert?.shift === 'morning'
        ? 'בהסעת בוקר'
        : 'בהסעת צהריים';

  const startKey = alert?.dateKey || todayKey || '';
  const endKey = alert?.endDateKey || '';
  const startDay = DAY_NAMES_HE[parseDateKeyLocal(startKey).getDay()] || '';
  const startShort = formatShortDate(startKey);

  let text = '';
  if (endKey && endKey !== startKey) {
    const endDay = DAY_NAMES_HE[parseDateKeyLocal(endKey).getDay()] || '';
    const endShort = formatShortDate(endKey);
    text = `${childName} לא מגיע ${shiftPhrase} מתאריך ${startShort} (יום ${startDay}) עד תאריך ${endShort} (יום ${endDay})`;
  } else if (startKey === todayKey) {
    text = `${childName} לא מגיע ${shiftPhrase} היום (יום ${startDay} ${startShort})`;
  } else {
    text = `${childName} לא מגיע ${shiftPhrase} בתאריך ${startShort} ביום ${startDay}`;
  }

  const note = String(alert?.note || '').trim();
  if (note && !note.startsWith('נעדר (')) {
    text += ` (${note})`;
  }
  return text;
}

/**
 * Determines whether a logged-in team member should receive a given absence alert.
 * - Sender does NOT receive their own alert.
 * - When the leader/admin has an explicit targetEmails list, ONLY those exact emails receive it.
 * - Otherwise falls back to targetHouse ('shahaf' -> Shahaf only, 'snunit' -> Snunit only).
 */
export function shouldReceiveAbsenceAlert(alert, viewerEmail, viewerHouse) {
  if (!alert || !alert.childName) return false;
  const sender = String(alert.createdByEmail || '').trim().toLowerCase();
  const viewer = String(viewerEmail || '').trim().toLowerCase();
  if (!viewer || (sender && sender === viewer)) return false;

  if (Array.isArray(alert.targetEmails)) {
    const cleanTargets = alert.targetEmails.map((e) => String(e || '').trim().toLowerCase());
    return cleanTargets.includes(viewer);
  }

  const target = alert.targetHouse || 'all';
  if (target === 'all') return true;
  if (viewerHouse === 'both') return true;
  return viewerHouse === target;
}



