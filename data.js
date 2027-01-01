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

/**
 * Initial bus seats map keyed by seat ID (e.g. "r2-lw").
 * Transcribed directly from the seating chart & weekly clubs whiteboard photos.
 * clubDays: array of JS weekday numbers (0=ראשון, 1=שני, 2=שלישי, 3=רביעי, 4=חמישי)
 */
export function createDefaultSeats() {
  const list = [
    // Row 2
    { id: 'r2-lw', row: 2, col: 'lw', name: 'יואב ל', type: 'child', clubDays: [] },
    { id: 'r2-la', row: 2, col: 'la', name: 'ניר', type: 'child', clubDays: [] },
    { id: 'r2-ra', row: 2, col: 'ra', name: 'מדריך', type: 'staff', clubDays: [] },
    { id: 'r2-rw', row: 2, col: 'rw', name: 'מדריך', type: 'staff', clubDays: [] },

    // Row 3
    { id: 'r3-lw', row: 3, col: 'lw', name: 'יונתן', type: 'child', clubDays: [] },
    { id: 'r3-la', row: 3, col: 'la', name: 'יובל', type: 'child', clubDays: [] },
    { id: 'r3-ra', row: 3, col: 'ra', name: 'אפק', type: 'child', clubDays: [] },
    { id: 'r3-rw', row: 3, col: 'rw', name: 'נויה ג', type: 'child', clubDays: [] },

    // Row 4
    { id: 'r4-lw', row: 4, col: 'lw', name: 'יותם', type: 'child', clubDays: [] },
    { id: 'r4-la', row: 4, col: 'la', name: 'אסיף', type: 'child', clubDays: [] },
    { id: 'r4-ra', row: 4, col: 'ra', name: 'ארבל ס', type: 'child', clubDays: [] },
    { id: 'r4-rw', row: 4, col: 'rw', name: 'ליאל', type: 'child', clubDays: [] },

    // Row 5
    { id: 'r5-lw', row: 5, col: 'lw', name: 'רז', type: 'child', clubDays: [] },
    { id: 'r5-la', row: 5, col: 'la', name: 'אורי', type: 'child', clubDays: [] },
    { id: 'r5-ra', row: 5, col: 'ra', name: 'איתן', type: 'child', clubDays: [] },
    { id: 'r5-rw', row: 5, col: 'rw', name: 'יאיר', type: 'child', clubDays: [] },

    // Row 6
    { id: 'r6-lw', row: 6, col: 'lw', name: 'נויה ע', type: 'child', clubDays: [] },
    { id: 'r6-la', row: 6, col: 'la', name: 'ליאם', type: 'child', clubDays: [] },
    { id: 'r6-ra', row: 6, col: 'ra', name: 'שירה', type: 'child', clubDays: [] },
    { id: 'r6-rw', row: 6, col: 'rw', name: 'גאיה', type: 'child', clubDays: [] },

    // Row 7
    { id: 'r7-lw', row: 7, col: 'lw', name: 'יואב ש', type: 'child', clubDays: [] },
    { id: 'r7-la', row: 7, col: 'la', name: 'איתי', type: 'child', clubDays: [] },
    { id: 'r7-ra', row: 7, col: 'ra', name: 'אביאל', type: 'child', clubDays: [] },
    { id: 'r7-rw', row: 7, col: 'rw', name: 'ארבל ק', type: 'child', clubDays: [] },

    // Row 8
    { id: 'r8-lw', row: 8, col: 'lw', name: 'הילה', type: 'child', clubDays: [] },
    { id: 'r8-la', row: 8, col: 'la', name: 'תמרה', type: 'child', clubDays: [] },
    { id: 'r8-ra', row: 8, col: 'ra', name: 'מרק', type: 'child', clubDays: [] },
    { id: 'r8-rw', row: 8, col: 'rw', name: 'עומר', type: 'child', clubDays: [] },

    // Row 9 (Right side is middle bus door)
    { id: 'r9-lw', row: 9, col: 'lw', name: 'דר', type: 'child', clubDays: [] },
    { id: 'r9-la', row: 9, col: 'la', name: 'אביגיל', type: 'child', clubDays: [0, 3, 4] },

    // Row 10
    { id: 'r10-lw', row: 10, col: 'lw', name: 'עידו', type: 'child', clubDays: [] },
    { id: 'r10-la', row: 10, col: 'la', name: 'פלג', type: 'child', clubDays: [1, 3, 4] },
    { id: 'r10-ra', row: 10, col: 'ra', name: 'יואל', type: 'child', clubDays: [] },
    { id: 'r10-rw', row: 10, col: 'rw', name: 'אביתר', type: 'child', clubDays: [0, 1] },

    // Row 11
    { id: 'r11-lw', row: 11, col: 'lw', name: 'מיה', type: 'child', clubDays: [] },
    { id: 'r11-la', row: 11, col: 'la', name: 'עופרי', type: 'child', clubDays: [0] },
    { id: 'r11-ra', row: 11, col: 'ra', name: 'יותם', type: 'child', clubDays: [4] },
    { id: 'r11-rw', row: 11, col: 'rw', name: 'ענבר', type: 'child', clubDays: [0, 1, 3] },

    // Row 12
    { id: 'r12-lw', row: 12, col: 'lw', name: 'איילה', type: 'child', clubDays: [4] },
    { id: 'r12-la', row: 12, col: 'la', name: 'זיו', type: 'child', clubDays: [] },
    { id: 'r12-ra', row: 12, col: 'ra', name: 'טליה', type: 'child', clubDays: [] },
    { id: 'r12-rw', row: 12, col: 'rw', name: 'עמליה', type: 'child', clubDays: [0] },

    // Row 13
    { id: 'r13-lw', row: 13, col: 'lw', name: 'ארד', type: 'child', clubDays: [] },
    { id: 'r13-la', row: 13, col: 'la', name: 'שירה', type: 'child', clubDays: [0, 3, 4] },
    { id: 'r13-ra', row: 13, col: 'ra', name: 'אריאל', type: 'child', clubDays: [0, 1, 3] },
    { id: 'r13-rw', row: 13, col: 'rw', name: '', type: 'empty', clubDays: [] },

    // Row 14 (Back bench — 5 seats)
    { id: 'r14-lw', row: 14, col: 'lw', name: 'אלה', type: 'child', clubDays: [1, 3] },
    { id: 'r14-la', row: 14, col: 'la', name: 'אנה', type: 'child', clubDays: [1, 3] },
    { id: 'r14-mid', row: 14, col: 'mid', name: '', type: 'empty', clubDays: [] },
    { id: 'r14-ra', row: 14, col: 'ra', name: 'און', type: 'child', clubDays: [] },
    { id: 'r14-rw', row: 14, col: 'rw', name: 'נתן', type: 'child', clubDays: [] },
  ];

  const map = {};
  for (const seat of list) {
    map[seat.id] = seat;
  }
  return map;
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

// Default quick-pick team names from the existing Excel (merged dynamically with approved Firebase staff)
export const DEFAULT_ESCORT_NAMES = [
  'אדר',
  'מיקה',
  'גיל',
  'סהר',
  'שקד',
  'ארבל',
  'חן',
  'חן ב.',
  'זהר',
  'מאיר',
];

