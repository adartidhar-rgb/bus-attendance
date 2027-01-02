import {
  ADMIN_EMAIL,
  BUS_SHIFTS,
  DAY_NAMES_HE,
  DAY_SHORT_HE,
  DEFAULT_BUS_ROWS,
  ESCORT_ROWS,
  HOUSES,
  QUICK_ABSENCE_NOTES,
  SCHOOL_DAYS,
  STAFF_HOUSE_OPTIONS,
  STAFF_ROLE_OPTIONS,
  formatAbsenceAlertMessage,
  getSeatHouse,
  shouldReceiveAbsenceAlert,
} from './data.js';
import { BusStore, getAttendanceKey, normalizeEmail } from './store.js';
import { createVacationController } from './vacation-ui.js';

const COL_LABELS = {
  lw: 'שמאל חלון',
  la: 'שמאל מעבר',
  mid: 'אמצע אחורי',
  ra: 'ימין מעבר',
  rw: 'ימין חלון',
};

const APP_PUBLIC_URL = 'https://adartidhar-rgb.github.io/bus-attendance/';
const FIT_MODE_KEY = 'bus_app_fit_mode_v1';
const VAC_FIT_MODE_KEY = 'bus_app_vac_fit_mode_v1';
const APP_MODE_KEY = 'bus_app_mode_v1';
const DISMISSED_ALERTS_KEY = 'bus_app_dismissed_alerts_v1';

const appBootTime = Date.now();
const notifiedAlertIds = new Set();
let lastAbsenceWaMessage = '';

const store = new BusStore();

/* ==================== DATE & SHIFT HELPERS (ISRAEL TIME) ==================== */
function getTodayIsraelKey() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jerusalem',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
}

function getIsraelHour() {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jerusalem',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const h = Number(parts.find((p) => p.type === 'hour')?.value);
    return Number.isNaN(h) ? new Date().getHours() : h;
  } catch {
    return new Date().getHours();
  }
}

// Before 08:00 Israel time -> morning; from 08:00 onward -> afternoon
function getDefaultShiftIsrael() {
  return getIsraelHour() < 8 ? 'morning' : 'afternoon';
}

function parseDateKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function formatDateKey(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftDateKey(dateKey, deltaDays) {
  const dt = parseDateKey(dateKey);
  dt.setDate(dt.getDate() + deltaDays);
  return formatDateKey(dt);
}

function getWeekday(dateKey) {
  return parseDateKey(dateKey).getDay(); // 0=Sun..6=Sat
}

function getWeekSundayKey(dateKey) {
  const day = getWeekday(dateKey);
  return shiftDateKey(dateKey, -day);
}

function formatDateShort(dateKey) {
  const [, m, d] = dateKey.split('-');
  return `${d}/${m}`;
}

function formatTimeHe(ts) {
  if (!ts) return '';
  try {
    return new Intl.DateTimeFormat('he-IL', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

function buildMorningCalendarUrl(dateKey) {
  const compact = dateKey.replace(/-/g, '');
  const title = encodeURIComponent('הסעת בוקר — להיות בתחנה ב-07:15 🚌');
  const details = encodeURIComponent(
    'תזכורת להסעת בוקר! יש להיות בתחנת ההסעה ב-07:15. לא לשכוח לקום, שיהיה בהצלחה!\n' +
      APP_PUBLIC_URL
  );
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${compact}T071500/${compact}T074500&ctz=Asia/Jerusalem&details=${details}`;
}

/* ==================== UI STATE ==================== */
const initialDate = getTodayIsraelKey();
const initialWeekday = getWeekday(initialDate);
const initialHashTab = window.location.hash === '#schedule' ? 'schedule' : 'bus';
// On Fri/Sat (or Thursday deep-link #schedule), default to the upcoming Sun-Thu week
const initialScheduleWeek =
  initialWeekday >= 5 || (initialHashTab === 'schedule' && initialWeekday === 4)
    ? shiftDateKey(getWeekSundayKey(initialDate), 7)
    : getWeekSundayKey(initialDate);

const ui = {
  appMode: (() => {
    if (window.location.hash === '#vacation') return 'vacation';
    try {
      return localStorage.getItem(APP_MODE_KEY) === 'vacation' ? 'vacation' : 'bus';
    } catch {
      return 'bus';
    }
  })(), // 'bus' | 'vacation'
  vacTab: 'vac-attendance', // 'vac-attendance' | 'vac-roster' | 'vac-analytics' | 'team'
  activeTab: initialHashTab, // 'bus' | 'clubs' | 'schedule' | 'team'
  dateKey: initialDate,
  shift: getDefaultShiftIsrael(), // 'morning' | 'afternoon'
  scheduleWeekId: initialScheduleWeek,
  filter: 'all', // 'all' | 'missing' | 'club' | 'absent'
  missingHouseFilter: 'all', // 'shahaf' | 'snunit' | 'all'
  search: '',
  fitMode: (() => {
    try {
      return localStorage.getItem(FIT_MODE_KEY) === '1';
    } catch {
      return false;
    }
  })(),
  vacFitMode: (() => {
    try {
      return localStorage.getItem(VAC_FIT_MODE_KEY) === '1';
    } catch {
      return false;
    }
  })(),
  editMode: false,
  swapSourceId: null,
  activeChildSeatId: null,
  editingSeatId: null,
  selectedClubDay: SCHOOL_DAYS.includes(initialWeekday) ? initialWeekday : 0,
  // Escort shift picker modal draft state
  editingSchedCell: null, // { weekId, dayIdx, rowId, dateKey, people: [{name, email}], cancelled: bool }
};

/* ==================== DOM REFERENCES ==================== */
const $ = (id) => document.getElementById(id);

const els = {
  authScreen: $('auth-screen'),
  pendingScreen: $('pending-screen'),
  pendingEmail: $('pending-email'),
  authError: $('auth-error'),
  appShell: $('app-shell'),
  demoBanner: $('demo-banner'),
  demoRoleToggle: $('demo-role-toggle'),
  syncDot: $('sync-dot'),
  syncLabel: $('sync-label'),

  fitModeBtn: $('fit-mode-btn'),
  fitModeLabel: $('fit-mode-label'),
  searchBar: $('search-bar'),
  searchInput: $('search-input'),
  busControls: $('bus-controls'),

  dateDayName: $('date-day-name'),
  dateFormatted: $('date-formatted'),
  todayBadge: $('today-badge'),
  shiftMorningBtn: $('shift-morning-btn'),
  shiftAfternoonBtn: $('shift-afternoon-btn'),

  statArrived: $('stat-arrived'),
  statMissing: $('stat-missing'),
  statClub: $('stat-club'),
  statClubChip: $('stat-club-chip'),
  statAbsent: $('stat-absent'),

  editSeatsBtn: $('edit-seats-btn'),
  editModeBanner: $('edit-mode-banner'),
  editModeTitle: $('edit-mode-title'),
  editModeDesc: $('edit-mode-desc'),
  weekendNotice: $('weekend-notice'),
  busEscortsStrip: $('bus-escorts-strip'),
  busEscortsNames: $('bus-escorts-names'),
  absenceAlertsStack: $('absence-alerts-stack'),
  absenceWaBar: $('absence-wa-bar'),
  absenceWaBarTitle: $('absence-wa-bar-title'),
  absenceWaBarMsg: $('absence-wa-bar-msg'),
  absenceWaSendBtn: $('absence-wa-send-btn'),
  absenceWaCloseBtn: $('absence-wa-close-btn'),
  missingBarBtn: $('missing-bar-btn'),
  missingBarText: $('missing-bar-text'),
  legendClubItem: $('legend-club-item'),

  busSeatsGrid: $('bus-seats-grid'),

  tabBus: $('tab-bus'),
  tabClubs: $('tab-clubs'),
  tabSchedule: $('tab-schedule'),
  tabTeam: $('tab-team'),

  clubsDayTabs: $('clubs-day-tabs'),
  clubsListContainer: $('clubs-list-container'),
  clubsSelectedDayLabel: $('clubs-selected-day-label'),
  clubAddChildSelect: $('club-add-child-select'),

  // Escorts schedule tab
  scheduleRulesWarning: $('schedule-rules-warning'),
  weekRangeLabel: $('week-range-label'),
  weekRelPill: $('week-rel-pill'),
  scheduleBoard: $('schedule-board'),
  schedPushToggle: $('sched-push-toggle'),
  schedPushDesc: $('sched-push-desc'),
  schedNotifToggle: $('sched-notif-toggle'),
  schedNotifDesc: $('sched-notif-desc'),

  pendingRequestsSection: $('pending-requests-section'),
  pendingRequestsList: $('pending-requests-list'),
  approvedStaffList: $('approved-staff-list'),
  pendingCountBadge: $('pending-count-badge'),
  staffHouseSelect: $('staff-house-select'),
  staffRoleSelect: $('staff-role-select'),

  userMenuBtn: $('user-menu-btn'),

  // Child Status Sheet
  childSheetBackdrop: $('child-sheet-backdrop'),
  sheetChildName: $('sheet-child-name'),
  sheetChildMeta: $('sheet-child-meta'),
  sheetAutoClubHint: $('sheet-auto-club-hint'),
  sheetAbsentLockHint: $('sheet-absent-lock-hint'),
  sheetNoteInput: $('sheet-note-input'),
  quickNotesRow: $('quick-notes-row'),
  rangeDetails: $('range-details'),
  rangeStartInput: $('range-start-input'),
  rangeEndInput: $('range-end-input'),
  rangeBothShifts: $('range-both-shifts'),
  rangeApplyBtn: $('range-apply-btn'),
  sheetAudit: $('sheet-audit'),
  saveNoteBtn: $('save-note-btn'),

  // Missing Kids Sheet
  missingSheetBackdrop: $('missing-sheet-backdrop'),
  missingSheetMeta: $('missing-sheet-meta'),
  missingHouseTabs: $('missing-house-tabs'),
  missingList: $('missing-list'),
  missingWhatsappBtn: $('missing-whatsapp-btn'),

  // Seat Edit Sheet
  seatEditBackdrop: $('seat-edit-backdrop'),
  seatEditPos: $('seat-edit-pos'),
  editSeatType: $('edit-seat-type'),
  editNameField: $('edit-name-field'),
  editSeatName: $('edit-seat-name'),
  editHouseField: $('edit-house-field'),
  editSeatHouse: $('edit-seat-house'),
  editClubsField: $('edit-clubs-field'),
  editClubDays: $('edit-club-days'),

  // Escort Shift Picker Sheet
  scheduleSheetBackdrop: $('schedule-sheet-backdrop'),
  schedSheetTitle: $('sched-sheet-title'),
  schedSheetMeta: $('sched-sheet-meta'),
  schedSelfBtn: $('sched-self-btn'),
  schedAssignedList: $('sched-assigned-list'),
  schedTeamChips: $('sched-team-chips'),
  schedAlarmLink: $('sched-alarm-link'),
  schedCancelShiftBtn: $('sched-cancel-shift-btn'),

  // User & Setup Modals
  userModalBackdrop: $('user-modal-backdrop'),
  accountName: $('account-name'),
  editMyNameBtn: $('edit-my-name-btn'),
  accountEmail: $('account-email'),
  accountRolePill: $('account-role-pill'),
  accountPushToggle: $('account-push-toggle'),
  accountPushDesc: $('account-push-desc'),
  accountNotifToggle: $('account-notif-toggle'),
  accountNotifDesc: $('account-notif-desc'),
  accountAlertRecipientsBox: $('account-alert-recipients-box'),
  alertRecipientsSummary: $('alert-recipients-summary'),
  alertRecipientsChips: $('alert-recipients-chips'),
  signoutBtn: $('signout-btn'),
  setupModalBackdrop: $('setup-modal-backdrop'),

  toast: $('toast'),
};

let toastTimer = null;
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  const duration = String(msg || '').length > 55 ? 4800 : 2400;
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, duration);
}

/* ==================== EFFECTIVE CHILD STATUS ==================== */
function getEffectiveStatus(seat, dateKey, shift) {
  const attKey = getAttendanceKey(dateKey, shift);
  const dayAttendance = store.state.attendanceByKey[attKey] || {};
  const explicit = dayAttendance[seat.id];
  const weekday = getWeekday(dateKey);
  const shiftHasClubs = BUS_SHIFTS[shift]?.hasClubs ?? true;
  const hasAutoClub =
    shiftHasClubs && Array.isArray(seat.clubDays) && seat.clubDays.includes(weekday);

  if (explicit && explicit.state) {
    // In morning shift, ignore any club state if somehow present
    const resolvedState =
      !shiftHasClubs && explicit.state === 'club' ? 'pending' : explicit.state;
    return {
      state: resolvedState,
      auto: false,
      hasAutoClub,
      note: explicit.note || '',
      updatedBy: explicit.updatedBy || '',
      updatedAt: explicit.updatedAt || 0,
    };
  }

  if (hasAutoClub) {
    return {
      state: 'club',
      auto: true,
      hasAutoClub: true,
      note: '',
      updatedBy: '',
      updatedAt: 0,
    };
  }

  return {
    state: 'pending',
    auto: false,
    hasAutoClub: false,
    note: '',
    updatedBy: '',
    updatedAt: 0,
  };
}

function getCurrentUserRosterIdentity() {
  const u = store.state.user;
  if (!u) return { name: '', email: '' };
  const email = normalizeEmail(u.email);
  // Look up registered staff name if available
  const staffMatch = store.state.approvedStaff.find((s) => normalizeEmail(s.email) === email);
  const name =
    (staffMatch?.name || u.displayName || email.split('@')[0] || '').trim();
  return { name, email };
}

function isSamePerson(a, b) {
  const emailA = normalizeEmail(a?.email);
  const emailB = normalizeEmail(b?.email);
  if (emailA && emailB) return emailA === emailB;
  return (a?.name || '').trim() === (b?.name || '').trim();
}

function getAdminDisplayName() {
  const adminRec = store.state.approvedStaff.find(
    (s) => normalizeEmail(s.email) === normalizeEmail(ADMIN_EMAIL)
  );
  if (adminRec?.name) return adminRec.name.trim();
  if (store.state.user?.isAdmin && store.state.user?.displayName) {
    return store.state.user.displayName.trim();
  }
  return 'אדר';
}

function getStaffHouse(email) {
  const clean = normalizeEmail(email);
  if (!clean) return 'both';
  const rec = store.state.approvedStaff.find((s) => normalizeEmail(s.email) === clean);
  if (rec && ['snunit', 'shahaf', 'both'].includes(rec.house)) {
    return rec.house;
  }
  if (clean === normalizeEmail(ADMIN_EMAIL)) return 'shahaf';
  return 'both';
}

function getCurrentUserHouse() {
  return getStaffHouse(store.state.user?.email);
}

function getHouseShortLabel(house) {
  if (house === 'snunit') return 'סנונית';
  if (house === 'shahaf') return 'שחף';
  return 'כללי';
}

function getHouseFullLabel(house) {
  if (house === 'snunit') return HOUSES.snunit.fullLabel;
  if (house === 'shahaf') return HOUSES.shahaf.fullLabel;
  return 'שניהם / כללי';
}

function resolvePersonDisplayName(person) {
  const email = normalizeEmail(person?.email);
  if (email) {
    const rec = store.state.approvedStaff.find((s) => normalizeEmail(s.email) === email);
    if (rec?.name) return rec.name.trim();
    if (email === normalizeEmail(ADMIN_EMAIL)) return getAdminDisplayName();
  }
  return (person?.name || '').trim();
}

/* ==================== MAIN RENDER ==================== */
function render() {
  const { authStatus, mode, user, authError } = store.state;

  els.authScreen.classList.toggle('hidden', authStatus !== 'signed_out');
  els.pendingScreen.classList.toggle('hidden', authStatus !== 'pending_approval');
  els.appShell.classList.toggle('hidden', authStatus !== 'authorized');

  if (authStatus === 'signed_out') {
    const redirectBtn = $('google-redirect-btn');
    if (authError) {
      els.authError.textContent = authError;
      els.authError.classList.remove('hidden');
      if (redirectBtn) redirectBtn.classList.remove('hidden');
    } else {
      els.authError.classList.add('hidden');
      if (redirectBtn) redirectBtn.classList.add('hidden');
    }
    return;
  }

  if (authStatus === 'pending_approval') {
    els.pendingEmail.textContent = user?.email || '';
    return;
  }

  if (authStatus !== 'authorized') return;

  const isAdmin = Boolean(user?.isAdmin);
  const isLeaderOrAdmin = Boolean(user?.isLeaderOrAdmin);

  if (!isLeaderOrAdmin) {
    ui.editMode = false;
    ui.swapSourceId = null;
  }
  if (!isAdmin && ui.activeTab === 'team') {
    ui.activeTab = 'bus';
  }

  document.querySelectorAll('.admin-only').forEach((el) => {
    el.classList.toggle('hidden', !isAdmin);
  });
  document.querySelectorAll('.leader-or-admin-only').forEach((el) => {
    el.classList.toggle('hidden', !isLeaderOrAdmin);
  });

  const isLocal = mode === 'local';
  els.demoBanner.classList.toggle('hidden', !isLocal);
  els.syncDot.classList.toggle('local', isLocal);
  els.syncLabel.textContent = isLocal
    ? 'מצב הדגמה מקומי'
    : store.state.hasPendingSync
      ? 'מסנכרן עם הצוות...'
      : 'מסונכרן בזמן אמת';
  if (isLocal) {
    els.demoRoleToggle.textContent = isAdmin
      ? 'תצוגה: מנהל'
      : user?.isLeader
        ? 'תצוגה: מוביל'
        : 'תצוגה: מדריך';
  }

  if (user?.photoURL) {
    els.userMenuBtn.innerHTML = `<img src="${escapeHtml(user.photoURL)}" alt="" referrerpolicy="no-referrer" />`;
  } else {
    const initial = (user?.displayName || user?.email || 'א').trim().charAt(0).toUpperCase();
    els.userMenuBtn.innerHTML = `<span>${escapeHtml(initial)}</span>`;
  }

  const reqCount = store.state.accessRequests.length;
  els.pendingCountBadge.textContent = String(reqCount);
  els.pendingCountBadge.classList.toggle('hidden', reqCount === 0);

  const isVacMode = ui.appMode === 'vacation';
  if (!isAdmin && ui.vacTab === 'team') {
    ui.vacTab = 'vac-attendance';
  }

  // Header mode switcher & title
  const headerTitle = $('app-header-title');
  if (headerTitle) headerTitle.textContent = isVacMode ? 'נוכחות ימי חופש' : 'הסעת הילדים';
  $('mode-bus-btn')?.classList.toggle('active', !isVacMode);
  $('mode-bus-btn')?.setAttribute('aria-selected', String(!isVacMode));
  $('mode-vacation-btn')?.classList.toggle('active', isVacMode);
  $('mode-vacation-btn')?.setAttribute('aria-selected', String(isVacMode));

  // Bottom navs
  $('bus-bottom-nav')?.classList.toggle('hidden', isVacMode);
  $('vac-bottom-nav')?.classList.toggle('hidden', !isVacMode);

  // Bus-only controls completely hidden in Vacation Mode
  $('toggle-search-btn')?.classList.toggle('hidden', isVacMode);
  if (isVacMode) {
    els.searchBar.classList.add('hidden');
    els.editSeatsBtn.classList.add('hidden');
  }

  // Tabs visibility
  els.tabBus.classList.toggle('hidden', isVacMode || ui.activeTab !== 'bus');
  els.tabClubs.classList.toggle('hidden', isVacMode || ui.activeTab !== 'clubs');
  els.tabSchedule.classList.toggle('hidden', isVacMode || ui.activeTab !== 'schedule');
  els.busControls.classList.toggle('hidden', isVacMode || ui.activeTab !== 'bus');

  $('tab-vac-attendance')?.classList.toggle('hidden', !isVacMode || ui.vacTab !== 'vac-attendance');
  $('tab-vac-roster')?.classList.toggle('hidden', !isVacMode || ui.vacTab !== 'vac-roster');
  $('tab-vac-analytics')?.classList.toggle('hidden', !isVacMode || ui.vacTab !== 'vac-analytics');

  const showTeam = isAdmin && (isVacMode ? ui.vacTab === 'team' : ui.activeTab === 'team');
  els.tabTeam.classList.toggle('hidden', !showTeam);

  const isBusTab = !isVacMode && ui.activeTab === 'bus';
  const isVacAttTab = isVacMode && ui.vacTab === 'vac-attendance';
  const canUseFitMode = isBusTab || isVacAttTab;
  const fitActive = (isBusTab && ui.fitMode) || (isVacAttTab && ui.vacFitMode);
  els.appShell.classList.toggle('fit-mode', fitActive);
  els.fitModeBtn.classList.toggle('hidden', !canUseFitMode);
  els.fitModeBtn.classList.toggle('active', fitActive);
  els.fitModeBtn.setAttribute('aria-pressed', String(fitActive));
  els.fitModeLabel.textContent = fitActive ? 'רגיל' : 'מסך מלא';

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === ui.activeTab);
  });
  document.querySelectorAll('.vac-nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.vacTab === ui.vacTab);
  });

  els.editSeatsBtn.classList.toggle('active', ui.editMode);

  if (isVacMode) {
    if (ui.vacTab === 'vac-attendance') {
      vacationCtrl.renderAttendanceTab();
    } else if (ui.vacTab === 'vac-roster') {
      vacationCtrl.renderRosterTab();
    } else if (ui.vacTab === 'vac-analytics') {
      vacationCtrl.renderAnalyticsTab();
    } else if (ui.vacTab === 'team' && isAdmin) {
      renderTeamTab();
    }
  } else {
    if (ui.activeTab === 'bus') {
      renderDateHeader();
      renderBusGrid();
      renderAbsenceAlerts();
    } else if (ui.activeTab === 'clubs') {
      renderClubsTab();
    } else if (ui.activeTab === 'schedule') {
      renderScheduleTab();
    } else if (ui.activeTab === 'team' && isAdmin) {
      renderTeamTab();
    }
  }

  renderEmailNotifToggles();

  if (ui.activeChildSeatId && !els.childSheetBackdrop.classList.contains('hidden')) {
    populateChildSheet(ui.activeChildSeatId);
  }
  if (!els.missingSheetBackdrop.classList.contains('hidden')) {
    renderMissingSheet();
  }
  if (!els.userModalBackdrop.classList.contains('hidden') && isLeaderOrAdmin) {
    renderAlertRecipientsPicker();
  }
}

function getDismissedAlertIds(email) {
  const clean = normalizeEmail(email);
  if (!clean) return [];
  try {
    const raw = localStorage.getItem(DISMISSED_ALERTS_KEY);
    const map = raw ? JSON.parse(raw) : {};
    return Array.isArray(map[clean]) ? map[clean] : [];
  } catch {
    return [];
  }
}

function dismissAlertId(email, alertId) {
  const clean = normalizeEmail(email);
  if (!clean || !alertId) return;
  try {
    const raw = localStorage.getItem(DISMISSED_ALERTS_KEY);
    const map = raw ? JSON.parse(raw) : {};
    const prev = Array.isArray(map[clean]) ? map[clean] : [];
    if (!prev.includes(alertId)) {
      map[clean] = [...prev, alertId].slice(-50);
      localStorage.setItem(DISMISSED_ALERTS_KEY, JSON.stringify(map));
    }
  } catch {}
}

function getEffectiveAlertRecipientEmails() {
  const myEmail = normalizeEmail(store.state.user?.email);
  if (!myEmail) return [];

  if (store.state.alertRecipientsCustom) {
    return Array.from(
      new Set(
        (store.state.alertRecipients || [])
          .map((e) => normalizeEmail(e))
          .filter((e) => e && e !== myEmail)
      )
    );
  }

  // Default before first customization: all registered staff in my own house (or 'both')
  const myHouse = getCurrentUserHouse();
  const candidates = getTeamRosterCandidates().filter((c) => normalizeEmail(c.email) !== myEmail);
  return candidates
    .filter((c) => {
      if (myHouse !== 'shahaf' && myHouse !== 'snunit') return true;
      const cHouse = getStaffHouse(c.email);
      return cHouse === myHouse || cHouse === 'both';
    })
    .map((c) => normalizeEmail(c.email))
    .slice(0, 15);
}

function renderAlertRecipientsPicker() {
  if (!els.alertRecipientsChips || !store.state.user?.isLeaderOrAdmin) return;
  const myEmail = normalizeEmail(store.state.user.email);
  const myHouse = getCurrentUserHouse();
  const candidates = getTeamRosterCandidates()
    .filter((c) => normalizeEmail(c.email) !== myEmail)
    .sort((a, b) => {
      const rank = (email) => {
        const h = getStaffHouse(email);
        if (h === myHouse) return 0;
        if (h === 'both') return 1;
        return 2;
      };
      const diff = rank(a.email) - rank(b.email);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name, 'he');
    });

  const activeSet = new Set(getEffectiveAlertRecipientEmails());
  const selectedNames = candidates
    .filter((c) => activeSet.has(normalizeEmail(c.email)))
    .map((c) => c.name);

  if (els.alertRecipientsSummary) {
    if (candidates.length === 0) {
      els.alertRecipientsSummary.textContent = 'אין עדיין חברי צוות נוספים רשומים.';
    } else if (selectedNames.length === 0) {
      els.alertRecipientsSummary.textContent =
        'כבוי — אף אחד לא נבחר לקבל ממך התראת היעדרות (לחץ על שם להפעלה)';
    } else {
      els.alertRecipientsSummary.textContent =
        `נשלח אוטומטית אל: ${selectedNames.join(', ')} • נשמר לתמיד (לחץ לשינוי)`;
    }
  }

  const frag = document.createDocumentFragment();
  for (const cand of candidates) {
    const cleanEmail = normalizeEmail(cand.email);
    const isSelected = activeSet.has(cleanEmail);
    const h = getStaffHouse(cleanEmail);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `team-pick-chip${isSelected ? ' selected' : ''}`;
    btn.dataset.email = cleanEmail;
    btn.setAttribute('aria-pressed', String(isSelected));
    btn.innerHTML = `${isSelected ? '✓ ' : ''}${escapeHtml(cand.name)}<span class="chip-house-tag">(${escapeHtml(getHouseShortLabel(h))})</span>`;
    btn.addEventListener('click', async () => {
      const nextSet = new Set(getEffectiveAlertRecipientEmails());
      if (nextSet.has(cleanEmail)) {
        nextSet.delete(cleanEmail);
      } else {
        if (nextSet.size >= 15) {
          showToast('ניתן לבחור עד 15 מקבלי התראה');
          return;
        }
        nextSet.add(cleanEmail);
      }
      try {
        await store.setAlertRecipients(Array.from(nextSet));
        showToast('רשימת מקבלי ההתראה נשמרה לתמיד');
      } catch (err) {
        console.error('Failed saving alert recipients:', err);
        showToast('שגיאה בשמירת מקבלי ההתראה');
      }
    });
    frag.appendChild(btn);
  }
  els.alertRecipientsChips.innerHTML = '';
  els.alertRecipientsChips.appendChild(frag);
}

function fireLocalAlertNotification(title, body, alertId = '') {
  try {
    if (navigator.vibrate) navigator.vibrate([180, 80, 180]);
  } catch {}
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const tag = alertId ? `bus-absence-${alertId}` : `bus-absence-${Date.now()}`;
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready
        .then((reg) => {
          if (reg && typeof reg.showNotification === 'function') {
            return reg.showNotification(title, {
              body,
              icon: './icons/icon-192.png',
              badge: './icons/icon-192.png',
              dir: 'rtl',
              lang: 'he',
              tag,
            });
          }
          new Notification(title, { body, icon: './icons/icon-192.png', dir: 'rtl', lang: 'he', tag });
        })
        .catch(() => {
          try {
            new Notification(title, { body, icon: './icons/icon-192.png', dir: 'rtl', lang: 'he', tag });
          } catch {}
        });
    } else {
      new Notification(title, { body, icon: './icons/icon-192.png', dir: 'rtl', lang: 'he', tag });
    }
  } catch {}
}

function renderAbsenceAlerts() {
  if (!els.absenceAlertsStack) return;
  const myEmail = normalizeEmail(store.state.user?.email);
  const myHouse = getCurrentUserHouse();
  const dismissed = new Set(getDismissedAlertIds(myEmail));
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const todayKey = getTodayIsraelKey();

  const visible = (store.state.absenceAlerts || [])
    .filter(
      (a) =>
        a &&
        (a.createdAt || 0) >= cutoff &&
        !dismissed.has(a.id) &&
        shouldReceiveAbsenceAlert(a, myEmail, myHouse)
    )
    .slice(0, 5);

  if (visible.length === 0) {
    els.absenceAlertsStack.classList.add('hidden');
    els.absenceAlertsStack.innerHTML = '';
    return;
  }

  const frag = document.createDocumentFragment();
  for (const alert of visible) {
    const msg = formatAbsenceAlertMessage(alert, todayKey);
    const card = document.createElement('div');
    card.className = 'absence-alert-card';
    card.dataset.alertId = alert.id;
    card.innerHTML = `
      <div class="absence-alert-main">
        <span class="absence-alert-badge">🔔 עדכון היעדרות</span>
        <p class="absence-alert-text">${escapeHtml(msg)}</p>
        <span class="absence-alert-meta">סומן ע״י ${escapeHtml(alert.createdBy || 'מנהל')} • ${escapeHtml(formatTimeHe(alert.createdAt))}</span>
      </div>
      <button type="button" class="btn-alert-dismiss">הבנתי ✓</button>
    `;
    card.querySelector('.btn-alert-dismiss').addEventListener('click', () => {
      dismissAlertId(myEmail, alert.id);
      renderAbsenceAlerts();
    });
    frag.appendChild(card);

    if ((alert.createdAt || 0) >= appBootTime - 5000 && !notifiedAlertIds.has(alert.id)) {
      notifiedAlertIds.add(alert.id);
      fireLocalAlertNotification('עדכון היעדרות בהסעה 🚌', msg, alert.id);
    }
  }

  els.absenceAlertsStack.innerHTML = '';
  els.absenceAlertsStack.appendChild(frag);
  els.absenceAlertsStack.classList.remove('hidden');
}

async function triggerAbsenceAlertAfterMark({ seat, shift, dateKey, endDateKey = '', note = '' }) {
  if (!store.state.user?.isLeaderOrAdmin || !seat?.id || !seat?.name) return;

  const myHouse = getCurrentUserHouse();
  const targetHouse =
    myHouse === 'shahaf' || myHouse === 'snunit' ? myHouse : getSeatHouse(seat) || 'all';
  const targetEmails = getEffectiveAlertRecipientEmails();
  const cleanEnd = endDateKey && endDateKey !== dateKey ? endDateKey : '';

  let created = null;
  try {
    created = await store.createAbsenceAlert({
      seatId: seat.id,
      childName: seat.name,
      targetHouse,
      targetEmails,
      shift,
      dateKey,
      endDateKey: cleanEnd,
      note,
    });
  } catch (err) {
    console.warn('Could not broadcast absence alert:', err);
  }

  const msg = formatAbsenceAlertMessage(
    created || { childName: seat.name, shift, dateKey, endDateKey: cleanEnd, note },
    getTodayIsraelKey()
  );
  lastAbsenceWaMessage = msg;

  if (els.absenceWaBar && els.absenceWaBarTitle && els.absenceWaBarMsg) {
    const names = targetEmails.map((em) => resolvePersonDisplayName({ email: em }));
    els.absenceWaBarTitle.textContent =
      names.length > 0
        ? `🔔 התראה נשלחה אוטומטית אל: ${names.join(', ')}`
        : 'סומן ״לא מגיע״ (לא נבחרו מקבלי התראה בהגדרות החשבון)';
    els.absenceWaBarMsg.textContent = msg;
    els.absenceWaBar.classList.remove('hidden');
  }
}

function renderEmailNotifToggles() {
  const emailOn = store.state.emailNotifications !== false;
  for (const btn of [els.schedNotifToggle, els.accountNotifToggle]) {
    if (!btn) continue;
    btn.classList.toggle('on', emailOn);
    btn.setAttribute('aria-checked', String(emailOn));
  }
  if (els.schedNotifDesc) {
    els.schedNotifDesc.textContent = emailOn
      ? 'פעיל — תקבל תזכורת ב-19:00 לפני הסעת בוקר ובחמישי ב-16:00'
      : 'כבוי — לא יישלחו אליך התראות במייל עד שתדליק שוב';
  }
  if (els.accountNotifDesc) {
    els.accountNotifDesc.textContent = emailOn
      ? 'פעיל — תזכורות בוקר (19:00) ויום חמישי (16:00)'
      : 'כבוי — לא יישלחו אליך מיילים עד שתדליק שוב';
  }

  const pushOn = Boolean(store.state.pushNotifications);
  const pushMissingToken =
    pushOn && store.state.mode === 'firebase' && (store.state.fcmTokens || []).length === 0;
  for (const btn of [els.schedPushToggle, els.accountPushToggle]) {
    if (!btn) continue;
    btn.classList.toggle('on', pushOn);
    btn.setAttribute('aria-checked', String(pushOn));
  }
  if (els.schedPushDesc) {
    els.schedPushDesc.textContent = pushMissingToken
      ? '⚠️ המכשיר לא נרשם (ייתכן שחוסם פרסומות חוסם) — החרג את האתר, כבה והדלק שוב'
      : pushOn
        ? 'פעיל — תקבל התראת Push לטלפון ב-19:00 לפני הסעת בוקר ובחמישי ב-16:00'
        : 'כבוי — הדלק כדי לקבל תזכורת ישירות לטלפון מהאפליקציה';
  }
  if (els.accountPushDesc) {
    els.accountPushDesc.textContent = pushMissingToken
      ? '⚠️ המכשיר לא נרשם — בדוק חוסם פרסומות, כבה והדלק שוב'
      : pushOn
        ? 'פעיל — התראות ישירות לטלפון מהאפליקציה'
        : 'כבוי — הדלק לתזכורות ישירות בטלפון';
  }
}

function renderDateHeader() {
  const weekday = getWeekday(ui.dateKey);
  const isToday = ui.dateKey === getTodayIsraelKey();
  const isMorning = ui.shift === 'morning';

  els.dateDayName.textContent = `יום ${DAY_NAMES_HE[weekday]}`;
  els.dateFormatted.textContent = formatDateShort(ui.dateKey);
  els.todayBadge.classList.toggle('hidden', !isToday);

  els.shiftMorningBtn.classList.toggle('active', isMorning);
  els.shiftAfternoonBtn.classList.toggle('active', !isMorning);

  // In morning mode, disable club filter & hide club legend
  els.statClubChip.classList.toggle('club-disabled', isMorning);
  if (isMorning && ui.filter === 'club') {
    ui.filter = 'all';
  }
  els.legendClubItem.classList.toggle('hidden', isMorning);

  els.weekendNotice.classList.toggle('hidden', isMorning || SCHOOL_DAYS.includes(weekday));

  // Show assigned escorts for this date & shift if scheduled
  const weekId = getWeekSundayKey(ui.dateKey);
  const weekCells = store.state.schedulesByWeek[weekId] || {};
  const cellKey = `${weekday}_${ui.shift}`;
  const cell = weekCells[cellKey];
  const people = cell?.cancelled ? [] : cell?.people || [];

  if (SCHOOL_DAYS.includes(weekday) && people.length > 0) {
    els.busEscortsNames.textContent = people.map((p) => resolvePersonDisplayName(p)).join(', ');
    els.busEscortsStrip.classList.remove('hidden');
  } else {
    els.busEscortsStrip.classList.add('hidden');
  }

  // Edit mode banner
  els.editModeBanner.classList.toggle('hidden', !ui.editMode);
  if (ui.editMode) {
    if (ui.swapSourceId) {
      const src = store.state.seats[ui.swapSourceId];
      els.editModeTitle.textContent = `החלפת מקום ל-${src?.name || 'מושב פנוי'}`;
      els.editModeDesc.textContent = 'הקש עכשיו על המושב השני כדי להחליף ביניהם.';
    } else {
      els.editModeTitle.textContent = 'מצב עריכת מקומות ישיבה (מנהל / מוביל)';
      els.editModeDesc.textContent = 'הקש על מושב כדי לערוך שם, מרכזון, חוגים או להחליף מקום.';
    }
  }
}

function renderBusGrid() {
  const seats = store.state.seats;
  const searchNorm = ui.search.trim().toLowerCase();

  let arrived = 0;
  let missing = 0;
  let club = 0;
  let absent = 0;
  let expected = 0;

  const frag = document.createDocumentFragment();

  for (const rowDef of DEFAULT_BUS_ROWS) {
    const rowEl = document.createElement('div');
    rowEl.className = rowDef.row === 14 ? 'bus-row back-bench' : 'bus-row';

    for (const slot of rowDef.slots) {
      if (slot === 'aisle') {
        const aisleEl = document.createElement('div');
        aisleEl.className = 'aisle-cell';
        aisleEl.textContent = String(rowDef.row);
        rowEl.appendChild(aisleEl);
        continue;
      }

      if (slot === 'door') {
        const doorEl = document.createElement('div');
        doorEl.className = 'middle-door-cell';
        doorEl.innerHTML = '<span>דלת אמצעית</span><small>מדרגות</small>';
        rowEl.appendChild(doorEl);
        continue;
      }

      const seatId = `r${rowDef.row}-${slot}`;
      const seat = seats[seatId] || {
        id: seatId,
        row: rowDef.row,
        col: slot,
        name: '',
        type: 'empty',
        clubDays: [],
      };

      const card = document.createElement('div');
      card.className = 'seat-card';
      card.dataset.seatId = seatId;

      if (ui.editMode) {
        card.classList.add('edit-target');
        if (ui.swapSourceId === seatId) {
          card.classList.add('swap-selected');
        }
      }

      if (seat.type === 'staff') {
        card.classList.add('type-staff');
        card.innerHTML = `<span class="seat-staff-label">${escapeHtml(seat.name || 'מדריך')}</span>`;
        if (ui.editMode) {
          card.innerHTML += '<span class="seat-edit-pill">ערוך</span>';
        }
      } else if (seat.type === 'empty' || !seat.name) {
        card.classList.add('type-empty');
        card.innerHTML = `<span class="seat-empty-label">פנוי</span>`;
        if (ui.editMode) {
          card.innerHTML += '<span class="seat-edit-pill">+ הוסף</span>';
        }
      } else {
        const eff = getEffectiveStatus(seat, ui.dateKey, ui.shift);
        const seatHouse = getSeatHouse(seat);
        if (seatHouse) {
          card.dataset.house = seatHouse;
        }
        if (eff.state === 'arrived') {
          arrived++;
          expected++;
        } else if (eff.state === 'pending') {
          missing++;
          expected++;
        } else if (eff.state === 'club') {
          club++;
        } else if (eff.state === 'absent') {
          absent++;
        }

        card.classList.add(`state-${eff.state}`);

        const matchesSearch = !searchNorm || seat.name.toLowerCase().includes(searchNorm);
        let matchesFilter = true;
        if (ui.filter === 'missing') matchesFilter = eff.state === 'pending';
        else if (ui.filter === 'club') matchesFilter = eff.state === 'club';
        else if (ui.filter === 'absent') matchesFilter = eff.state === 'absent';

        if (!ui.editMode && (!matchesSearch || !matchesFilter)) {
          card.classList.add('dimmed');
        }

        if (eff.note) {
          const dot = document.createElement('span');
          dot.className = 'seat-note-dot';
          dot.title = eff.note;
          card.appendChild(dot);
        }

        const nameBtn = document.createElement('button');
        nameBtn.type = 'button';
        nameBtn.className = 'seat-name-btn';
        nameBtn.textContent = seat.name;
        nameBtn.dataset.action = 'open-details';
        nameBtn.dataset.seatId = seatId;
        card.appendChild(nameBtn);

        if (ui.editMode) {
          const editPill = document.createElement('span');
          editPill.className = 'seat-edit-pill';
          editPill.textContent = ui.swapSourceId === seatId ? 'נבחר להחלפה' : 'עריכה';
          card.appendChild(editPill);
        } else {
          const sqBtn = document.createElement('button');
          sqBtn.type = 'button';
          sqBtn.className = `check-square sq-${eff.state}`;
          sqBtn.dataset.action = 'toggle-check';
          sqBtn.dataset.seatId = seatId;
          sqBtn.setAttribute('aria-label', `${seat.name} — ${statusLabelHe(eff.state)}`);

          if (eff.state === 'arrived') {
            sqBtn.innerHTML = '<span class="sq-symbol">✓</span>';
          } else if (eff.state === 'club') {
            sqBtn.innerHTML = '<span class="sq-symbol">✕</span><span class="sq-sub">חוג</span>';
          } else if (eff.state === 'absent') {
            sqBtn.innerHTML = '<span class="sq-symbol">✕</span><span class="sq-sub">לא מגיע</span>';
          } else {
            sqBtn.innerHTML = '<span class="sq-symbol"></span>';
          }

          card.appendChild(sqBtn);
        }
      }

      rowEl.appendChild(card);
    }

    frag.appendChild(rowEl);
  }

  els.busSeatsGrid.innerHTML = '';
  els.busSeatsGrid.appendChild(frag);

  els.statArrived.textContent = `${arrived}/${expected}`;
  els.statMissing.textContent = String(missing);
  els.statClub.textContent = ui.shift === 'morning' ? '—' : String(club);
  els.statAbsent.textContent = String(absent);

  // Missing kids quick bar (only unmarked children, tailored to the guide's house!)
  if (missing > 0 && !ui.editMode) {
    const myHouse = getCurrentUserHouse();
    if (myHouse === 'shahaf' || myHouse === 'snunit') {
      const myMissing = getMissingKidsForActiveShift(myHouse).length;
      const otherHouse = myHouse === 'shahaf' ? 'snunit' : 'shahaf';
      const otherMissing = getMissingKidsForActiveShift(otherHouse).length;
      const myLabel = getHouseShortLabel(myHouse);
      const otherLabel = getHouseShortLabel(otherHouse);
      if (myMissing > 0) {
        els.missingBarText.textContent =
          myMissing === 1
            ? `ילד אחד מ${myLabel} טרם סומן`
            : `${myMissing} ילדים מ${myLabel} טרם סומנו`;
      } else {
        els.missingBarText.textContent = `כל ילדי ${myLabel} סומנו ✓ (${otherMissing} טרם סומנו ב${otherLabel})`;
      }
    } else {
      els.missingBarText.textContent =
        missing === 1 ? 'ילד אחד עדיין לא סומן' : `${missing} ילדים עדיין לא סומנו`;
    }
    els.missingBarBtn.classList.remove('hidden');
  } else {
    els.missingBarBtn.classList.add('hidden');
  }

  document.querySelectorAll('.stat-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.filter === ui.filter);
  });
}

function getMissingKidsForActiveShift(houseFilter = 'all') {
  return Object.values(store.state.seats)
    .filter((s) => s.type === 'child' && s.name)
    .filter((s) => getEffectiveStatus(s, ui.dateKey, ui.shift).state === 'pending')
    .filter((s) => {
      if (houseFilter === 'snunit' || houseFilter === 'shahaf') {
        return getSeatHouse(s) === houseFilter;
      }
      return true;
    })
    .sort((a, b) => a.row - b.row || a.name.localeCompare(b.name, 'he'));
}

function openMissingSheet() {
  const myHouse = getCurrentUserHouse();
  ui.missingHouseFilter = myHouse === 'shahaf' || myHouse === 'snunit' ? myHouse : 'all';
  renderMissingSheet();
  els.missingSheetBackdrop.classList.remove('hidden');
}

function closeMissingSheet() {
  els.missingSheetBackdrop.classList.add('hidden');
}

function renderMissingSheet() {
  const allMissing = getMissingKidsForActiveShift('all');
  const shahafMissing = allMissing.filter((s) => getSeatHouse(s) === 'shahaf');
  const snunitMissing = allMissing.filter((s) => getSeatHouse(s) === 'snunit');

  const activeHouse = ui.missingHouseFilter;
  const shownKids =
    activeHouse === 'shahaf'
      ? shahafMissing
      : activeHouse === 'snunit'
        ? snunitMissing
        : allMissing;

  const weekday = getWeekday(ui.dateKey);
  const shiftLabel = BUS_SHIFTS[ui.shift].fullLabel;
  const houseTag =
    activeHouse === 'shahaf'
      ? 'שחף (ד׳–ו׳)'
      : activeHouse === 'snunit'
        ? 'סנונית (א׳–ג׳)'
        : 'כל האוטובוס';
  els.missingSheetMeta.textContent = `${shiftLabel} • ${houseTag} • יום ${DAY_NAMES_HE[weekday]} ${formatDateShort(ui.dateKey)} • ${shownKids.length} טרם סומנו`;

  // House filter tabs (defaults to guide's own house, 1-tap switch if helping another house)
  const tabs = [
    { id: 'shahaf', label: `שחף (${shahafMissing.length})` },
    { id: 'snunit', label: `סנונית (${snunitMissing.length})` },
    { id: 'all', label: `כולם (${allMissing.length})` },
  ];
  els.missingHouseTabs.innerHTML = '';
  for (const t of tabs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `house-tab-btn${activeHouse === t.id ? ' active' : ''}`;
    btn.dataset.house = t.id;
    btn.textContent = t.label;
    btn.addEventListener('click', () => {
      ui.missingHouseFilter = t.id;
      renderMissingSheet();
    });
    els.missingHouseTabs.appendChild(btn);
  }

  // Contextual WhatsApp button label (zero phone numbers stored)
  if (activeHouse === 'shahaf') {
    els.missingWhatsappBtn.textContent = '💬 שלח חסרי שחף בוואטסאפ (למוביל שחף)';
  } else if (activeHouse === 'snunit') {
    els.missingWhatsappBtn.textContent = '💬 שלח חסרי סנונית בוואטסאפ (למובילת סנונית)';
  } else {
    els.missingWhatsappBtn.textContent = '💬 שלח בוואטסאפ את רשימת כל החסרים';
  }

  els.missingList.innerHTML = '';
  if (shownKids.length === 0) {
    const doneMsg =
      activeHouse === 'shahaf'
        ? 'כל ילדי שחף הצפויים כבר סומנו! ✓'
        : activeHouse === 'snunit'
          ? 'כל ילדי סנונית הצפויים כבר סומנו! ✓'
          : 'כל הילדים הצפויים כבר סומנו! ✓';
    els.missingList.innerHTML = `<div class="empty-state">${doneMsg}</div>`;
    els.missingWhatsappBtn.disabled = true;
    return;
  }

  els.missingWhatsappBtn.disabled = false;
  for (const seat of shownKids) {
    const seatHouse = getSeatHouse(seat);
    const houseBadge = seatHouse
      ? `<span class="house-pill house-${seatHouse}">${getHouseShortLabel(seatHouse)}</span>`
      : '';
    const row = document.createElement('div');
    row.className = 'missing-row';
    row.innerHTML = `
      <div class="missing-row-info">
        <strong>${escapeHtml(seat.name)} ${houseBadge}</strong>
        <span>שורה ${seat.row} • ${COL_LABELS[seat.col] || ''}</span>
      </div>
      <button type="button" class="btn-approve">✓ עלה</button>
    `;
    row.querySelector('.btn-approve').addEventListener('click', async () => {
      await store.setSeatAttendance(ui.dateKey, ui.shift, seat.id, 'arrived', '');
      showToast(`${seat.name} סומן שהגיע ✓`);
    });
    els.missingList.appendChild(row);
  }
}

function sendMissingKidsWhatsApp() {
  const activeHouse = ui.missingHouseFilter;
  const missingKids = getMissingKidsForActiveShift(activeHouse);
  const weekday = getWeekday(ui.dateKey);
  const shiftLabel = BUS_SHIFTS[ui.shift].fullLabel;
  if (missingKids.length === 0) {
    showToast('כל הילדים כבר סומנו ✓');
    return;
  }

  const lines = [];
  if (activeHouse === 'shahaf' || activeHouse === 'snunit') {
    const hLabel = getHouseFullLabel(activeHouse);
    lines.push(
      `חסרים כרגע מ${hLabel} ב${shiftLabel} (יום ${DAY_NAMES_HE[weekday]} ${formatDateShort(ui.dateKey)}):`
    );
    for (const s of missingKids) {
      lines.push(`• ${s.name}`);
    }
  } else {
    lines.push(
      `חסרים כרגע ב${shiftLabel} (יום ${DAY_NAMES_HE[weekday]} ${formatDateShort(ui.dateKey)}):`
    );
    const shahafKids = missingKids.filter((s) => getSeatHouse(s) === 'shahaf');
    const snunitKids = missingKids.filter((s) => getSeatHouse(s) === 'snunit');
    const otherKids = missingKids.filter((s) => !getSeatHouse(s));
    if (shahafKids.length > 0) {
      lines.push('\n*שחף (ד׳–ו׳):*');
      for (const s of shahafKids) lines.push(`• ${s.name}`);
    }
    if (snunitKids.length > 0) {
      lines.push('\n*סנונית (א׳–ג׳):*');
      for (const s of snunitKids) lines.push(`• ${s.name}`);
    }
    for (const s of otherKids) {
      lines.push(`• ${s.name}`);
    }
  }
  shareWhatsAppText(lines.join('\n'));
}

function statusLabelHe(state) {
  if (state === 'arrived') return 'הגיע';
  if (state === 'club') return 'חוג';
  if (state === 'absent') return 'לא מגיע';
  return 'טרם סומן';
}

/* ==================== CLUBS TAB ==================== */
function renderClubsTab() {
  const seats = Object.values(store.state.seats).filter((s) => s.type === 'child' && s.name);
  const canManage = Boolean(store.state.user?.isLeaderOrAdmin);

  els.clubsDayTabs.innerHTML = '';
  for (const dayIdx of SCHOOL_DAYS) {
    const count = seats.filter((s) => (s.clubDays || []).includes(dayIdx)).length;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `day-pill-btn${ui.selectedClubDay === dayIdx ? ' active' : ''}`;
    btn.innerHTML = `<span>${DAY_NAMES_HE[dayIdx]}</span><small>${count} ילדים</small>`;
    btn.addEventListener('click', () => {
      ui.selectedClubDay = dayIdx;
      renderClubsTab();
    });
    els.clubsDayTabs.appendChild(btn);
  }

  els.clubsSelectedDayLabel.textContent = DAY_NAMES_HE[ui.selectedClubDay];

  const dayKids = seats
    .filter((s) => (s.clubDays || []).includes(ui.selectedClubDay))
    .sort((a, b) => a.name.localeCompare(b.name, 'he'));

  els.clubsListContainer.innerHTML = '';
  if (dayKids.length === 0) {
    els.clubsListContainer.innerHTML = `<div class="empty-state">אין ילדים בחוג קבוע ביום ${DAY_NAMES_HE[ui.selectedClubDay]}.</div>`;
  } else {
    for (const child of dayKids) {
      const card = document.createElement('div');
      card.className = 'club-row-card';
      card.innerHTML = `
        <div class="club-row-info">
          <strong>${escapeHtml(child.name)}</strong>
          <span>שורה ${child.row} • ${COL_LABELS[child.col] || ''}</span>
        </div>
      `;

      if (canManage) {
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'btn-ghost-danger';
        rmBtn.textContent = 'הסר';
        rmBtn.addEventListener('click', async () => {
          const nextDays = (child.clubDays || []).filter((d) => d !== ui.selectedClubDay);
          await store.updateSeat(child.id, { clubDays: nextDays });
          showToast(`${child.name} הוסר/ה מחוג יום ${DAY_NAMES_HE[ui.selectedClubDay]}`);
        });
        card.appendChild(rmBtn);
      }

      els.clubsListContainer.appendChild(card);
    }
  }

  if (canManage) {
    const eligible = seats
      .filter((s) => !(s.clubDays || []).includes(ui.selectedClubDay))
      .sort((a, b) => a.name.localeCompare(b.name, 'he'));

    els.clubAddChildSelect.innerHTML = eligible.length
      ? eligible
          .map(
            (s) =>
              `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)} (שורה ${s.row})</option>`
          )
          .join('')
      : '<option value="">כל הילדים כבר רשומים ביום זה</option>';
  }
}

/* ==================== ESCORTS SCHEDULE TAB ==================== */
function renderScheduleTab() {
  const weekId = ui.scheduleWeekId;
  const thuDate = shiftDateKey(weekId, 4);
  const todayKey = getTodayIsraelKey();
  const thisWeekId = getWeekSundayKey(todayKey);
  const nextWeekId = shiftDateKey(thisWeekId, 7);

  els.scheduleRulesWarning.classList.toggle('hidden', !store.state.schedulePermissionError);
  els.weekRangeLabel.textContent = `${formatDateShort(weekId)} – ${formatDateShort(thuDate)}`;

  if (weekId === thisWeekId) {
    els.weekRelPill.textContent = 'השבוע';
    els.weekRelPill.classList.remove('hidden');
  } else if (weekId === nextWeekId) {
    els.weekRelPill.textContent = 'שבוע הבא';
    els.weekRelPill.classList.remove('hidden');
  } else {
    els.weekRelPill.classList.add('hidden');
  }

  const weekCells = store.state.schedulesByWeek[weekId] || {};
  const me = getCurrentUserRosterIdentity();

  const frag = document.createDocumentFragment();

  for (const dayIdx of SCHOOL_DAYS) {
    const dayDateKey = shiftDateKey(weekId, dayIdx);
    const isToday = dayDateKey === todayKey;

    const dayCard = document.createElement('div');
    dayCard.className = `schedule-day-card${isToday ? ' is-today' : ''}`;

    const head = document.createElement('div');
    head.className = `schedule-day-head day-color-${dayIdx}`;
    head.innerHTML = `
      <span>יום ${DAY_NAMES_HE[dayIdx]}${isToday ? ' • היום' : ''}</span>
      <span class="schedule-day-date">${formatDateShort(dayDateKey)}</span>
    `;
    dayCard.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'schedule-shifts-grid';

    for (const row of ESCORT_ROWS) {
      const cellKey = `${dayIdx}_${row.id}`;
      const cell = weekCells[cellKey] || { people: [], cancelled: false };
      const people = cell.cancelled ? [] : cell.people || [];
      const hasMe = people.some((p) => isSamePerson(p, me));

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `schedule-shift-cell${hasMe ? ' has-me' : ''}${cell.cancelled ? ' is-cancelled' : ''}`;
      btn.dataset.dayIdx = String(dayIdx);
      btn.dataset.rowId = row.id;

      let bodyHtml = '';
      if (cell.cancelled) {
        bodyHtml = '<span class="shift-cell-cancelled">אין הסעה</span>';
      } else if (people.length === 0) {
        bodyHtml = '<span class="shift-cell-empty">+ שבץ מלווים</span>';
      } else {
        bodyHtml = people
          .map(
            (p) =>
              `<span class="escort-pill${isSamePerson(p, me) ? ' is-me' : ''}">${escapeHtml(resolvePersonDisplayName(p))}</span>`
          )
          .join('');
      }

      btn.innerHTML = `
        <span class="shift-cell-title">
          <span>${escapeHtml(row.label)}</span>
        </span>
        <div class="shift-cell-people">${bodyHtml}</div>
      `;

      btn.addEventListener('click', () => openScheduleSheet(weekId, dayIdx, row.id));
      grid.appendChild(btn);
    }

    dayCard.appendChild(grid);
    frag.appendChild(dayCard);
  }

  els.scheduleBoard.innerHTML = '';
  els.scheduleBoard.appendChild(frag);
}

// Only registered & approved users with a real Google email appear in the roster picker
function getTeamRosterCandidates() {
  const map = new Map();
  const add = (name, email) => {
    const cleanEmail = normalizeEmail(email);
    const cleanName = (name || '').trim() || cleanEmail.split('@')[0];
    if (!cleanEmail || !cleanName) return;
    if (!map.has(cleanEmail)) {
      map.set(cleanEmail, { name: cleanName, email: cleanEmail });
    }
  };

  // Admin first
  add(getAdminDisplayName(), ADMIN_EMAIL);

  // Approved staff with real emails from Firebase
  for (const s of store.state.approvedStaff) {
    add(s.name || s.email.split('@')[0], s.email);
  }

  return Array.from(map.values());
}

function openScheduleSheet(weekId, dayIdx, rowId) {
  const rowDef = ESCORT_ROWS.find((r) => r.id === rowId);
  const dateKey = shiftDateKey(weekId, dayIdx);
  const weekCells = store.state.schedulesByWeek[weekId] || {};
  const existing = weekCells[`${dayIdx}_${rowId}`] || { people: [], cancelled: false };

  ui.editingSchedCell = {
    weekId,
    dayIdx,
    rowId,
    dateKey,
    people: (existing.people || []).map((p) => ({
      name: (p?.name || '').trim(),
      email: normalizeEmail(p?.email || ''),
    })),
    cancelled: Boolean(existing.cancelled),
  };

  els.schedSheetTitle.textContent = rowDef?.label || '';
  els.schedSheetMeta.textContent = `יום ${DAY_NAMES_HE[dayIdx]} • ${formatDateShort(dateKey)}${rowDef?.timeHint ? ` • התייצבות ${rowDef.timeHint}` : ''}`;

  renderScheduleSheetContent();
  els.scheduleSheetBackdrop.classList.remove('hidden');
}

function renderScheduleSheetContent() {
  const draft = ui.editingSchedCell;
  if (!draft) return;

  const canManageRoster = Boolean(store.state.user?.isLeaderOrAdmin);
  const me = getCurrentUserRosterIdentity();
  const amAssigned = !draft.cancelled && draft.people.some((p) => isSamePerson(p, me));

  // 1-tap Self Assign button (disabled for regular staff if shift was cancelled by admin/leader)
  const blockedCancelled = draft.cancelled && !canManageRoster;
  els.schedSelfBtn.disabled = blockedCancelled;
  els.schedSelfBtn.classList.toggle('assigned', amAssigned);
  if (blockedCancelled) {
    els.schedSelfBtn.textContent = 'המשמרת בוטלה ע״י מנהל/מוביל (אין הסעה)';
  } else {
    els.schedSelfBtn.textContent = amAssigned
      ? `✕ הסר אותי (${me.name}) מהמשמרת`
      : `+ שבץ אותי (${me.name})`;
  }

  // Assigned chips (Admin & Leaders can remove anyone; regular staff can only remove themselves)
  els.schedAssignedList.innerHTML = '';
  if (draft.cancelled) {
    els.schedAssignedList.innerHTML = '<span class="shift-cell-cancelled">מסומן: אין הסעה ביום זה</span>';
  } else if (draft.people.length === 0) {
    els.schedAssignedList.innerHTML = '<span class="shift-cell-empty">עדיין לא שובצו מלווים</span>';
  } else {
    draft.people.forEach((person, idx) => {
      const displayName = resolvePersonDisplayName(person);
      const canRemove = canManageRoster || isSamePerson(person, me);
      const chip = document.createElement('span');
      chip.className = 'assigned-chip';
      if (canRemove) {
        chip.innerHTML = `<span>${escapeHtml(displayName)}</span><button type="button" aria-label="הסר ${escapeHtml(displayName)}">✕</button>`;
        chip.querySelector('button').addEventListener('click', () => {
          draft.people.splice(idx, 1);
          renderScheduleSheetContent();
        });
      } else {
        chip.innerHTML = `<span>${escapeHtml(displayName)}</span>`;
      }
      els.schedAssignedList.appendChild(chip);
    });
  }

  // Team multi-pick chips (Admin & Leaders — only email-registered team members)
  if (canManageRoster) {
    const candidates = getTeamRosterCandidates();
    els.schedTeamChips.innerHTML = '';
    for (const cand of candidates) {
      const picked = !draft.cancelled && draft.people.some((p) => isSamePerson(p, cand));
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `team-pick-chip${picked ? ' picked' : ''}`;
      btn.textContent = picked ? `✓ ${cand.name}` : `+ ${cand.name}`;
      btn.addEventListener('click', () => {
        draft.cancelled = false;
        const idx = draft.people.findIndex((p) => isSamePerson(p, cand));
        if (idx >= 0) {
          draft.people.splice(idx, 1);
        } else {
          draft.people.push({ name: cand.name, email: cand.email });
        }
        renderScheduleSheetContent();
      });
      els.schedTeamChips.appendChild(btn);
    }
  }

  // Morning Calendar Alarm button
  const showAlarm = draft.rowId === 'morning' && !draft.cancelled;
  els.schedAlarmLink.classList.toggle('hidden', !showAlarm);
  if (showAlarm) {
    els.schedAlarmLink.href = buildMorningCalendarUrl(draft.dateKey);
  }

  // Cancel shift button state (Admin & Leaders)
  els.schedCancelShiftBtn.textContent = draft.cancelled
    ? 'בטל ״אין הסעה״'
    : 'סמן ״אין הסעה״ (---)';
}

function closeScheduleSheet() {
  ui.editingSchedCell = null;
  els.scheduleSheetBackdrop.classList.add('hidden');
}

function shareWhatsAppText(text) {
  const url = `https://wa.me/?text=${encodeURIComponent(text)}`;
  window.open(url, '_blank', 'noopener');
}

/* ==================== TEAM TAB (ADMIN ONLY) ==================== */
function buildHouseOptionsHtml(selectedHouse) {
  return STAFF_HOUSE_OPTIONS.map(
    (opt) =>
      `<option value="${opt.id}"${selectedHouse === opt.id ? ' selected' : ''}>${escapeHtml(opt.label)}</option>`
  ).join('');
}

function buildRoleOptionsHtml(selectedRole) {
  return STAFF_ROLE_OPTIONS.map(
    (opt) =>
      `<option value="${opt.id}"${selectedRole === opt.id ? ' selected' : ''}>${escapeHtml(opt.label)}</option>`
  ).join('');
}

function renderTeamTab() {
  const { accessRequests, approvedStaff } = store.state;
  const adminLower = normalizeEmail(ADMIN_EMAIL);

  els.pendingRequestsSection.classList.toggle('hidden', accessRequests.length === 0);
  els.pendingRequestsList.innerHTML = '';

  for (const req of accessRequests) {
    const row = document.createElement('div');
    row.className = 'team-row pending-row-col';
    row.innerHTML = `
      <div class="team-row-main">
        <strong>${escapeHtml(req.name || req.email)}</strong>
        <span dir="ltr">${escapeHtml(req.email)}</span>
      </div>
      <div class="pending-approve-bar">
        <input type="text" class="pending-name-input" value="${escapeHtml(req.name || '')}" placeholder="שם בעברית (למשל: גיל)" maxlength="50" />
        <select class="pending-house-select" aria-label="בית ילדים">${buildHouseOptionsHtml('shahaf')}</select>
        <select class="pending-role-select" aria-label="תפקיד">${buildRoleOptionsHtml('staff')}</select>
        <button type="button" class="btn-approve">אשר</button>
        <button type="button" class="btn-ghost-danger">דחה</button>
      </div>
    `;
    const nameInput = row.querySelector('.pending-name-input');
    const houseSelect = row.querySelector('.pending-house-select');
    const roleSelect = row.querySelector('.pending-role-select');
    row.querySelector('.btn-approve').addEventListener('click', async () => {
      const chosenName = nameInput.value.trim() || req.name || req.email.split('@')[0];
      const chosenHouse = houseSelect.value || 'both';
      const chosenRole = roleSelect.value === 'leader' ? 'leader' : 'staff';
      await store.approveStaff(req.email, chosenName, chosenHouse, chosenRole);
      showToast(
        `הגישה של ${chosenName} (${getHouseShortLabel(chosenHouse)}, ${chosenRole === 'leader' ? 'מוביל/ה' : 'מדריך/ה'}) אושרה`
      );
    });
    row.querySelector('.btn-ghost-danger').addEventListener('click', async () => {
      await store.rejectAccessRequest(req.email);
      showToast('הבקשה נדחתה');
    });
    els.pendingRequestsList.appendChild(row);
  }

  // Admin pinned row with Hebrew name editor + house classifier
  const adminDisplayName = getAdminDisplayName();
  const adminHouse = getStaffHouse(ADMIN_EMAIL);
  els.approvedStaffList.innerHTML = '';
  const adminRow = document.createElement('div');
  adminRow.className = 'team-row';
  adminRow.innerHTML = `
    <div class="team-row-main">
      <strong>
        ${escapeHtml(adminDisplayName)}
        <span class="admin-tag">מנהל</span>
        <span class="house-pill house-${adminHouse}">${getHouseShortLabel(adminHouse)}</span>
      </strong>
      <span dir="ltr">${escapeHtml(ADMIN_EMAIL)}</span>
    </div>
    <div class="team-row-actions">
      <select class="staff-house-select" aria-label="מרכזון למנהל">${buildHouseOptionsHtml(adminHouse)}</select>
      <button type="button" class="btn-ghost-edit">ערוך שם</button>
    </div>
  `;
  adminRow.querySelector('.staff-house-select').addEventListener('change', async (e) => {
    const nextHouse = e.target.value;
    await store.updateStaffHouse(ADMIN_EMAIL, nextHouse);
    showToast(`המרכזון של ${adminDisplayName} עודכן ל-${getHouseShortLabel(nextHouse)}`);
  });
  adminRow.querySelector('.btn-ghost-edit').addEventListener('click', async () => {
    const nextName = prompt('הכנס את השם שלך לתצוגה (בעברית):', adminDisplayName);
    if (!nextName || !nextName.trim()) return;
    await store.updateStaffName(ADMIN_EMAIL, nextName.trim());
    showToast(`השם עודכן ל-${nextName.trim()}`);
  });
  els.approvedStaffList.appendChild(adminRow);

  for (const member of approvedStaff) {
    if (normalizeEmail(member.email) === adminLower) continue;
    const currentName = member.name || member.email.split('@')[0];
    const currentHouse = getStaffHouse(member.email);
    const currentRole = member.role === 'leader' ? 'leader' : 'staff';
    const leaderBadge = currentRole === 'leader' ? '<span class="leader-tag">מוביל/ה</span>' : '';
    const row = document.createElement('div');
    row.className = 'team-row';
    row.innerHTML = `
      <div class="team-row-main">
        <strong>
          ${escapeHtml(currentName)}
          ${leaderBadge}
          <span class="house-pill house-${currentHouse}">${getHouseShortLabel(currentHouse)}</span>
        </strong>
        <span dir="ltr">${escapeHtml(member.email)}</span>
      </div>
      <div class="team-row-actions">
        <select class="staff-role-select" aria-label="תפקיד עבור ${escapeHtml(currentName)}">${buildRoleOptionsHtml(currentRole)}</select>
        <select class="staff-house-select" aria-label="מרכזון עבור ${escapeHtml(currentName)}">${buildHouseOptionsHtml(currentHouse)}</select>
        <button type="button" class="btn-ghost-edit">ערוך שם</button>
        <button type="button" class="btn-ghost-danger">הסר</button>
      </div>
    `;
    row.querySelector('.staff-role-select').addEventListener('change', async (e) => {
      const nextRole = e.target.value === 'leader' ? 'leader' : 'staff';
      await store.updateStaffRole(member.email, nextRole);
      showToast(`${currentName} הוגדר/ה כ-${nextRole === 'leader' ? 'מוביל/ה' : 'מדריך/ה'}`);
    });
    row.querySelector('.staff-house-select').addEventListener('change', async (e) => {
      const nextHouse = e.target.value;
      await store.updateStaffHouse(member.email, nextHouse);
      showToast(`${currentName} שויך ל-${getHouseShortLabel(nextHouse)}`);
    });
    row.querySelector('.btn-ghost-edit').addEventListener('click', async () => {
      const nextName = prompt(`שנה שם לתצוגה עבור ${member.email}:`, currentName);
      if (!nextName || !nextName.trim()) return;
      await store.updateStaffName(member.email, nextName.trim());
      showToast(`השם עודכן ל-${nextName.trim()}`);
    });
    row.querySelector('.btn-ghost-danger').addEventListener('click', async () => {
      await store.removeStaff(member.email);
      showToast(`הגישה של ${member.email} הוסרה`);
    });
    els.approvedStaffList.appendChild(row);
  }
}

/* ==================== CHILD STATUS SHEET ==================== */
function openChildSheet(seatId) {
  ui.activeChildSeatId = seatId;
  if (els.rangeDetails) els.rangeDetails.open = false;
  if (els.rangeStartInput) els.rangeStartInput.value = ui.dateKey;
  if (els.rangeEndInput) els.rangeEndInput.value = shiftDateKey(ui.dateKey, 4);
  if (els.rangeBothShifts) els.rangeBothShifts.checked = true;
  populateChildSheet(seatId);
  els.childSheetBackdrop.classList.remove('hidden');
}

function populateChildSheet(seatId) {
  const seat = store.state.seats[seatId];
  if (!seat) return;

  const isMorning = ui.shift === 'morning';
  const isLeaderOrAdmin = Boolean(store.state.user?.isLeaderOrAdmin);
  const eff = getEffectiveStatus(seat, ui.dateKey, ui.shift);
  const seatHouse = getSeatHouse(seat);
  const houseMeta = seatHouse ? ` • ${getHouseFullLabel(seatHouse)}` : '';

  els.sheetChildName.textContent = seat.name;
  els.sheetChildMeta.textContent = `${BUS_SHIFTS[ui.shift].fullLabel}${houseMeta} • שורה ${seat.row} • ${COL_LABELS[seat.col] || ''}`;
  els.sheetAutoClubHint.classList.toggle('hidden', isMorning || !eff.hasAutoClub);
  if (els.sheetAbsentLockHint) {
    els.sheetAbsentLockHint.classList.toggle('hidden', isLeaderOrAdmin || eff.state !== 'absent');
  }
  if (els.saveNoteBtn) {
    els.saveNoteBtn.disabled = !isLeaderOrAdmin && (eff.state === 'absent' || eff.state === 'club');
  }

  // Hide "חוג קבוע" during morning shift, Fri/Sat, OR for regular staff (Admin & Leaders only)
  const weekday = getWeekday(ui.dateKey);
  const isSchoolDay = SCHOOL_DAYS.includes(weekday);
  const clubOptBtn = document.querySelector('.status-opt[data-state="club"]');
  if (clubOptBtn) {
    clubOptBtn.classList.toggle('hidden', isMorning || !isLeaderOrAdmin || !isSchoolDay);
    const labelSpan = clubOptBtn.querySelector('span:last-child');
    if (labelSpan && isSchoolDay) {
      if (eff.hasAutoClub && eff.state === 'club') {
        labelSpan.textContent = `הסר חוג קבוע (יום ${DAY_NAMES_HE[weekday]})`;
      } else if (eff.hasAutoClub) {
        labelSpan.textContent = `החזר לחוג (יום ${DAY_NAMES_HE[weekday]})`;
      } else {
        labelSpan.textContent = `חוג קבוע (יום ${DAY_NAMES_HE[weekday]})`;
      }
    }
  }
  const absentOptBtn = document.querySelector('.status-opt[data-state="absent"]');
  if (absentOptBtn) absentOptBtn.classList.toggle('hidden', !isLeaderOrAdmin);

  if (document.activeElement !== els.sheetNoteInput) {
    els.sheetNoteInput.value = eff.note || '';
  }

  document.querySelectorAll('.status-opt').forEach((btn) => {
    btn.classList.toggle('selected', btn.dataset.state === eff.state);
  });

  if (eff.updatedBy && eff.updatedAt) {
    els.sheetAudit.textContent = `עודכן ע״י ${eff.updatedBy} בשעה ${formatTimeHe(eff.updatedAt)}`;
    els.sheetAudit.classList.remove('hidden');
  } else if (eff.auto) {
    els.sheetAudit.textContent = 'סומן אוטומטית לפי לוח החוגים השבועי';
    els.sheetAudit.classList.remove('hidden');
  } else {
    els.sheetAudit.classList.add('hidden');
  }
}

function closeChildSheet() {
  ui.activeChildSeatId = null;
  els.childSheetBackdrop.classList.add('hidden');
}

/* ==================== SEAT EDITOR SHEET (ADMIN & LEADERS) ==================== */
function openSeatEditor(seatId) {
  if (!store.state.user?.isLeaderOrAdmin) return;
  const seat = store.state.seats[seatId];
  if (!seat) return;

  ui.editingSeatId = seatId;
  els.seatEditPos.textContent = `שורה ${seat.row} • ${COL_LABELS[seat.col] || ''}`;
  els.editSeatType.value = seat.type || 'child';
  els.editSeatName.value = seat.name || '';
  if (els.editSeatHouse) {
    els.editSeatHouse.value = getSeatHouse(seat) || 'snunit';
  }

  const toggleFields = () => {
    const t = els.editSeatType.value;
    els.editNameField.classList.toggle('hidden', t === 'empty');
    if (els.editHouseField) els.editHouseField.classList.toggle('hidden', t !== 'child');
    els.editClubsField.classList.toggle('hidden', t !== 'child');
  };
  toggleFields();
  els.editSeatType.onchange = toggleFields;

  const selectedDays = new Set(seat.clubDays || []);
  els.editClubDays.innerHTML = '';
  for (const dayIdx of SCHOOL_DAYS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `day-toggle-btn${selectedDays.has(dayIdx) ? ' on' : ''}`;
    btn.dataset.day = String(dayIdx);
    btn.textContent = DAY_SHORT_HE[dayIdx];
    btn.addEventListener('click', () => {
      btn.classList.toggle('on');
    });
    els.editClubDays.appendChild(btn);
  }

  els.seatEditBackdrop.classList.remove('hidden');
}

function closeSeatEditor() {
  ui.editingSeatId = null;
  els.seatEditBackdrop.classList.add('hidden');
}

/* ==================== EVENT BINDINGS ==================== */
function bindEvents() {
  $('google-signin-btn').addEventListener('click', () => store.signInWithGoogle());
  $('google-redirect-btn')?.addEventListener('click', () => store.signInWithGoogleRedirect());
  $('pending-signout-btn').addEventListener('click', () => store.signOut());

  els.demoRoleToggle.addEventListener('click', () => {
    lastAbsenceWaMessage = '';
    els.absenceWaBar?.classList.add('hidden');
    store.toggleDemoRole();
    const u = store.state.user;
    showToast(
      u?.isAdmin
        ? 'עברת לתצוגת מנהל (אדר)'
        : u?.isLeader
          ? 'עברת לתצוגת מוביל/ה (סהר)'
          : 'עברת לתצוגת מדריך רגיל (גיל)'
    );
  });
  $('open-setup-guide-btn').addEventListener('click', () => {
    els.setupModalBackdrop.classList.remove('hidden');
  });

  // Fit-to-screen toggle (Bus view & Vacation Attendance view)
  els.fitModeBtn.addEventListener('click', () => {
    if (ui.appMode === 'vacation' && ui.vacTab === 'vac-attendance') {
      ui.vacFitMode = !ui.vacFitMode;
      try {
        localStorage.setItem(VAC_FIT_MODE_KEY, ui.vacFitMode ? '1' : '0');
      } catch {}
      render();
      showToast(ui.vacFitMode ? 'תצוגת כל הילדים במסך אחד' : 'חזרה לתצוגה רגילה');
      return;
    }
    ui.fitMode = !ui.fitMode;
    try {
      localStorage.setItem(FIT_MODE_KEY, ui.fitMode ? '1' : '0');
    } catch {}
    render();
    showToast(ui.fitMode ? 'תצוגת כל האוטובוס במסך אחד' : 'חזרה לתצוגה רגילה');
  });

  // Search
  $('toggle-search-btn').addEventListener('click', () => {
    const opening = els.searchBar.classList.contains('hidden');
    els.searchBar.classList.toggle('hidden', !opening);
    if (opening) {
      els.searchInput.focus();
    } else {
      ui.search = '';
      els.searchInput.value = '';
      render();
    }
  });

  els.searchInput.addEventListener('input', (e) => {
    ui.search = e.target.value;
    renderBusGrid();
  });

  $('clear-search-btn').addEventListener('click', () => {
    ui.search = '';
    els.searchInput.value = '';
    els.searchBar.classList.add('hidden');
    renderBusGrid();
  });

  // Date & Shift navigation
  const updateBusDate = (nextDateKey) => {
    ui.dateKey = nextDateKey;
    store.subscribeAttendance(ui.dateKey, ui.shift);
    store.subscribeBusWeek(getWeekSundayKey(ui.dateKey));
  };

  $('prev-day-btn').addEventListener('click', () => updateBusDate(shiftDateKey(ui.dateKey, -1)));
  $('next-day-btn').addEventListener('click', () => updateBusDate(shiftDateKey(ui.dateKey, 1)));
  $('today-btn').addEventListener('click', () => updateBusDate(getTodayIsraelKey()));

  els.shiftMorningBtn.addEventListener('click', () => {
    if (ui.shift === 'morning') return;
    ui.shift = 'morning';
    store.subscribeAttendance(ui.dateKey, ui.shift);
  });

  els.shiftAfternoonBtn.addEventListener('click', () => {
    if (ui.shift === 'afternoon') return;
    ui.shift = 'afternoon';
    store.subscribeAttendance(ui.dateKey, ui.shift);
  });

  els.busEscortsStrip.addEventListener('click', () => {
    ui.scheduleWeekId = getWeekSundayKey(ui.dateKey);
    ui.activeTab = 'schedule';
    store.subscribeScheduleWeek(ui.scheduleWeekId);
    render();
  });

  // Filter chips
  document.querySelectorAll('.stat-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const target = chip.dataset.filter;
      if (target === 'club' && ui.shift === 'morning') return;
      ui.filter = ui.filter === target ? 'all' : target;
      renderBusGrid();
    });
  });

  // Edit Seats Mode (Admin & Leaders)
  els.editSeatsBtn.addEventListener('click', () => {
    if (!store.state.user?.isLeaderOrAdmin) return;
    ui.editMode = !ui.editMode;
    ui.swapSourceId = null;
    if (ui.editMode) ui.activeTab = 'bus';
    render();
  });

  $('exit-edit-mode-btn').addEventListener('click', () => {
    ui.editMode = false;
    ui.swapSourceId = null;
    render();
  });

  // Bus grid interactions
  els.busSeatsGrid.addEventListener('click', async (e) => {
    const card = e.target.closest('.seat-card');
    if (!card) return;
    const seatId = card.dataset.seatId;
    const seat = store.state.seats[seatId];
    if (!seat) return;

    if (ui.editMode && store.state.user?.isLeaderOrAdmin) {
      if (ui.swapSourceId) {
        if (ui.swapSourceId === seatId) {
          ui.swapSourceId = null;
          render();
          return;
        }
        const sourceId = ui.swapSourceId;
        const nameA = store.state.seats[sourceId]?.name || 'פנוי';
        const nameB = seat.name || 'פנוי';
        ui.swapSourceId = null;
        try {
          await store.swapSeats(sourceId, seatId);
          render();
          showToast(`הוחלפו המקומות לצמיתות: ${nameA} ⇄ ${nameB}`);
        } catch (err) {
          console.error('Seat swap failed:', err);
          render();
          showToast(`שגיאה בהחלפת המקומות (${err?.code || 'בדוק חיבור'})`);
        }
        return;
      }
      openSeatEditor(seatId);
      return;
    }

    if (seat.type !== 'child' || !seat.name) return;

    const sqBtn = e.target.closest('[data-action="toggle-check"]');
    if (sqBtn) {
      const eff = getEffectiveStatus(seat, ui.dateKey, ui.shift);
      if (eff.state === 'pending') {
        await store.setSeatAttendance(ui.dateKey, ui.shift, seatId, 'arrived', eff.note);
        if (navigator.vibrate) navigator.vibrate(12);
      } else if (eff.state === 'arrived') {
        await store.setSeatAttendance(ui.dateKey, ui.shift, seatId, 'pending', eff.note);
      } else {
        openChildSheet(seatId);
      }
      return;
    }

    openChildSheet(seatId);
  });

  // Quick note chips
  els.quickNotesRow.innerHTML = QUICK_ABSENCE_NOTES.map(
    (note) => `<button type="button" class="quick-note-chip">${escapeHtml(note)}</button>`
  ).join('');
  els.quickNotesRow.addEventListener('click', (e) => {
    const chip = e.target.closest('.quick-note-chip');
    if (!chip) return;
    els.sheetNoteInput.value = chip.textContent;
  });

  // Child sheet status buttons
  document.querySelectorAll('.status-opt').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!ui.activeChildSeatId) return;
      const nextState = btn.dataset.state;
      if ((nextState === 'absent' || nextState === 'club') && !store.state.user?.isLeaderOrAdmin) {
        showToast('רק מנהל או מוביל יכולים לסמן ״לא מגיע״ או ״חוג״');
        return;
      }
      const note = els.sheetNoteInput.value;
      const seatId = ui.activeChildSeatId;
      const seat = store.state.seats[seatId];
      if (!seat) return;
      try {
        if (nextState === 'club') {
          const weekday = getWeekday(ui.dateKey);
          if (!SCHOOL_DAYS.includes(weekday) || ui.shift === 'morning') {
            showToast('ניתן להגדיר חוג קבוע בימים א׳–ה׳ בהסעת צהריים בלבד');
            return;
          }
          const eff = getEffectiveStatus(seat, ui.dateKey, ui.shift);
          const attKey = getAttendanceKey(ui.dateKey, ui.shift);
          const hasExplicitToday = Boolean((store.state.attendanceByKey[attKey] || {})[seatId]);
          const currDays = Array.isArray(seat.clubDays) ? seat.clubDays : [];

          if (eff.hasAutoClub && eff.state === 'club') {
            // Permanently remove this weekday from weekly club schedule
            const nextDays = currDays.filter((d) => d !== weekday);
            await store.updateSeat(seatId, { clubDays: nextDays });
            if (hasExplicitToday) {
              await store.setSeatAttendance(ui.dateKey, ui.shift, seatId, 'pending', note);
            }
            showToast(`${seat.name}: הוסר מחוג קבוע ביום ${DAY_NAMES_HE[weekday]}`);
          } else if (eff.hasAutoClub) {
            // Already a permanent club day — restore today back to club
            await store.setSeatAttendance(ui.dateKey, ui.shift, seatId, 'club', note);
            showToast(`${seat.name}: הוחזר לחוג היום`);
          } else {
            // Permanently add this weekday to weekly club schedule forever!
            const nextDays = Array.from(new Set([...currDays, weekday])).sort();
            await store.updateSeat(seatId, { clubDays: nextDays });
            if (hasExplicitToday) {
              await store.setSeatAttendance(ui.dateKey, ui.shift, seatId, 'club', note);
            }
            showToast(`${seat.name}: נוסף לחוג קבוע לכל יום ${DAY_NAMES_HE[weekday]} לתמיד`);
          }
          closeChildSheet();
          return;
        }

        await store.setSeatAttendance(ui.dateKey, ui.shift, seatId, nextState, note);
        if (nextState === 'absent') {
          await triggerAbsenceAlertAfterMark({
            seat,
            shift: ui.shift,
            dateKey: ui.dateKey,
            note,
          });
        }
        showToast(`${seat.name || ''}: ${statusLabelHe(nextState)}`);
        closeChildSheet();
      } catch (err) {
        console.error(err);
        showToast('שגיאה בשמירת הסטטוס');
      }
    });
  });

  $('save-note-btn').addEventListener('click', async () => {
    if (!ui.activeChildSeatId) return;
    const seat = store.state.seats[ui.activeChildSeatId];
    const eff = getEffectiveStatus(seat, ui.dateKey, ui.shift);
    if ((eff.state === 'absent' || eff.state === 'club') && !store.state.user?.isLeaderOrAdmin) {
      showToast('רק מנהל או מוביל יכולים לערוך סימון ״לא מגיע״ או ״חוג״');
      return;
    }
    try {
      await store.setSeatAttendance(
        ui.dateKey,
        ui.shift,
        ui.activeChildSeatId,
        eff.state,
        els.sheetNoteInput.value
      );
      showToast('ההערה נשמרה לכולם');
      closeChildSheet();
    } catch (err) {
      console.error(err);
      showToast('שגיאה בשמירת ההערה');
    }
  });

  // Multi-day absence range (Admin & Leaders only)
  els.rangeApplyBtn.addEventListener('click', async () => {
    if (!ui.activeChildSeatId) return;
    if (!store.state.user?.isLeaderOrAdmin) {
      showToast('רק מנהל או מוביל יכולים לסמן היעדרות למספר ימים');
      return;
    }
    const start = els.rangeStartInput?.value;
    const end = els.rangeEndInput?.value;
    if (!start || !end) {
      showToast('בחר תאריך התחלה ותאריך סיום');
      return;
    }
    if (start > end) {
      showToast('תאריך הסיום חייב להיות אחרי תאריך ההתחלה');
      return;
    }

    const allDates = [];
    let cursor = start;
    while (cursor <= end && allDates.length < 30) {
      allDates.push(cursor);
      cursor = shiftDateKey(cursor, 1);
    }
    const schoolOnly = allDates.filter((d) => SCHOOL_DAYS.includes(getWeekday(d)));
    const targetDates = schoolOnly.length > 0 ? schoolOnly : allDates;
    const shifts = els.rangeBothShifts?.checked ? ['morning', 'afternoon'] : [ui.shift];
    const seat = store.state.seats[ui.activeChildSeatId];
    const note = els.sheetNoteInput.value.trim() || `נעדר (${formatDateShort(start)}–${formatDateShort(end)})`;

    els.rangeApplyBtn.disabled = true;
    try {
      await store.setSeatAbsenceRange(ui.activeChildSeatId, targetDates, shifts, note);
      await triggerAbsenceAlertAfterMark({
        seat,
        shift: shifts.length === 2 ? 'both' : ui.shift,
        dateKey: start,
        endDateKey: end !== start ? end : '',
        note,
      });
      const shiftDesc = shifts.length === 2 ? 'בוקר וצהריים' : BUS_SHIFTS[ui.shift].label;
      showToast(`${seat?.name || ''}: סומן לא מגיע ל-${targetDates.length} ימים (${shiftDesc})`);
      closeChildSheet();
    } catch (err) {
      console.error(err);
      showToast('שגיאה בשמירת טווח ההיעדרות');
    } finally {
      els.rangeApplyBtn.disabled = false;
    }
  });

  $('close-child-sheet').addEventListener('click', closeChildSheet);
  els.childSheetBackdrop.addEventListener('click', (e) => {
    if (e.target === els.childSheetBackdrop) closeChildSheet();
  });

  // Absence WhatsApp backup bar
  els.absenceWaSendBtn?.addEventListener('click', () => {
    if (lastAbsenceWaMessage) {
      shareWhatsAppText(lastAbsenceWaMessage);
    }
  });
  els.absenceWaCloseBtn?.addEventListener('click', () => {
    els.absenceWaBar?.classList.add('hidden');
  });

  // Missing Kids quick bar & sheet
  els.missingBarBtn.addEventListener('click', openMissingSheet);
  $('close-missing-sheet').addEventListener('click', closeMissingSheet);
  els.missingSheetBackdrop.addEventListener('click', (e) => {
    if (e.target === els.missingSheetBackdrop) closeMissingSheet();
  });
  els.missingWhatsappBtn.addEventListener('click', sendMissingKidsWhatsApp);
  $('account-missing-btn').addEventListener('click', () => {
    els.userModalBackdrop.classList.add('hidden');
    openMissingSheet();
  });

  // Seat editor form (Admin & Leaders)
  $('seat-edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!ui.editingSeatId || !store.state.user?.isLeaderOrAdmin) return;
    const type = els.editSeatType.value;
    const name = type === 'empty' ? '' : els.editSeatName.value.trim();
    const house = type === 'child' ? els.editSeatHouse?.value || 'snunit' : '';
    const clubDays =
      type === 'child'
        ? Array.from(els.editClubDays.querySelectorAll('.day-toggle-btn.on')).map((b) =>
            Number(b.dataset.day)
          )
        : [];

    try {
      await store.updateSeat(ui.editingSeatId, { type, name, house, clubDays });
      showToast('המושב עודכן לצמיתות לכל הצוות');
      closeSeatEditor();
    } catch (err) {
      console.error('Seat update failed:', err);
      showToast(`שגיאה בשמירת המושב (${err?.code || 'בדוק חיבור'})`);
    }
  });

  $('start-swap-btn').addEventListener('click', () => {
    ui.swapSourceId = ui.editingSeatId;
    closeSeatEditor();
    render();
  });

  $('close-seat-edit').addEventListener('click', closeSeatEditor);
  els.seatEditBackdrop.addEventListener('click', (e) => {
    if (e.target === els.seatEditBackdrop) closeSeatEditor();
  });

  // Escorts schedule week navigation
  $('prev-week-btn').addEventListener('click', () => {
    ui.scheduleWeekId = shiftDateKey(ui.scheduleWeekId, -7);
    store.subscribeScheduleWeek(ui.scheduleWeekId);
  });

  $('next-week-btn').addEventListener('click', () => {
    ui.scheduleWeekId = shiftDateKey(ui.scheduleWeekId, 7);
    store.subscribeScheduleWeek(ui.scheduleWeekId);
  });

  $('current-week-btn').addEventListener('click', () => {
    ui.scheduleWeekId = getWeekSundayKey(getTodayIsraelKey());
    store.subscribeScheduleWeek(ui.scheduleWeekId);
  });

  // Escort shift picker sheet events
  els.schedSelfBtn.addEventListener('click', () => {
    const draft = ui.editingSchedCell;
    if (!draft) return;
    const canManageRoster = Boolean(store.state.user?.isLeaderOrAdmin);
    if (draft.cancelled && !canManageRoster) return;
    const me = getCurrentUserRosterIdentity();
    if (!me.name || !me.email) return;
    draft.cancelled = false;
    const idx = draft.people.findIndex((p) => isSamePerson(p, me));
    if (idx >= 0) {
      draft.people.splice(idx, 1);
    } else {
      draft.people.push({ name: me.name, email: me.email });
    }
    renderScheduleSheetContent();
  });

  els.schedCancelShiftBtn.addEventListener('click', () => {
    if (!store.state.user?.isLeaderOrAdmin) return;
    const draft = ui.editingSchedCell;
    if (!draft) return;
    draft.cancelled = !draft.cancelled;
    if (draft.cancelled) draft.people = [];
    renderScheduleSheetContent();
  });

  $('sched-save-btn').addEventListener('click', async () => {
    const draft = ui.editingSchedCell;
    if (!draft) return;
    try {
      await store.setScheduleCell(
        draft.weekId,
        `${draft.dayIdx}_${draft.rowId}`,
        draft.people,
        draft.cancelled
      );
      showToast('השיבוץ נשמר לכל הצוות');
      closeScheduleSheet();
    } catch (err) {
      console.error(err);
      showToast('שגיאת שמירה — בדוק הרשאות');
    }
  });

  $('close-sched-sheet').addEventListener('click', closeScheduleSheet);
  els.scheduleSheetBackdrop.addEventListener('click', (e) => {
    if (e.target === els.scheduleSheetBackdrop) closeScheduleSheet();
  });

  // WhatsApp quick shares
  $('wa-tomorrow-btn').addEventListener('click', () => {
    const tomorrowKey = shiftDateKey(getTodayIsraelKey(), 1);
    const tDay = getWeekday(tomorrowKey);
    const tWeekId = getWeekSundayKey(tomorrowKey);
    const cells = store.state.schedulesByWeek[tWeekId] || {};

    if (!SCHOOL_DAYS.includes(tDay)) {
      shareWhatsAppText(
        `תזכורת לצוות 🚌\nנא למלא את סידור המלווים לשבוע הבא באפליקציה:\n${APP_PUBLIC_URL}#schedule`
      );
      return;
    }

    const lines = [`תזכורת למחר — יום ${DAY_NAMES_HE[tDay]} (${formatDateShort(tomorrowKey)}) 🚌`];
    for (const row of ESCORT_ROWS) {
      const cell = cells[`${tDay}_${row.id}`];
      const val = cell?.cancelled
        ? 'אין הסעה'
        : cell?.people?.length
          ? cell.people.map((p) => resolvePersonDisplayName(p)).join(', ')
          : 'טרם שובץ';
      const hint = row.id === 'morning' ? ' (להיות בתחנה ב-7:15)' : '';
      lines.push(`• ${row.label}${hint}: ${val}`);
    }
    lines.push(`\nלאפליקציה: ${APP_PUBLIC_URL}#schedule`);
    shareWhatsAppText(lines.join('\n'));
  });

  $('wa-week-btn').addEventListener('click', () => {
    const weekId = ui.scheduleWeekId;
    const thuDate = shiftDateKey(weekId, 4);
    const cells = store.state.schedulesByWeek[weekId] || {};
    const lines = [`סידור מלווים לשבוע ${formatDateShort(weekId)}–${formatDateShort(thuDate)} 🚌`];
    for (const dayIdx of SCHOOL_DAYS) {
      const dayParts = [];
      for (const row of ESCORT_ROWS) {
        const cell = cells[`${dayIdx}_${row.id}`];
        const names = cell?.cancelled
          ? '---'
          : cell?.people?.length
            ? cell.people.map((p) => resolvePersonDisplayName(p)).join(', ')
            : 'חסר';
        dayParts.push(`${row.label.replace('הסעת ', '').replace('הסעה ', '')}: ${names}`);
      }
      lines.push(`*${DAY_NAMES_HE[dayIdx]}:* ${dayParts.join(' | ')}`);
    }
    lines.push(`\nלמילוי ועדכון: ${APP_PUBLIC_URL}#schedule`);
    shareWhatsAppText(lines.join('\n'));
  });

  // Clubs tab add button (Admin & Leaders)
  $('club-add-btn').addEventListener('click', async () => {
    if (!store.state.user?.isLeaderOrAdmin) return;
    const seatId = els.clubAddChildSelect.value;
    if (!seatId) return;
    const seat = store.state.seats[seatId];
    if (!seat) return;
    const nextDays = Array.from(new Set([...(seat.clubDays || []), ui.selectedClubDay])).sort();
    await store.updateSeat(seatId, { clubDays: nextDays });
    showToast(`${seat.name} נוסף/ה לחוג יום ${DAY_NAMES_HE[ui.selectedClubDay]}`);
  });

  // Team tab add staff form (Admin ONLY)
  $('add-staff-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!store.state.user?.isAdmin) return;
    const emailInput = $('staff-email-input');
    const nameInput = $('staff-name-input');
    const email = emailInput.value.trim();
    if (!email) return;
    const chosenHouse = els.staffHouseSelect?.value || 'both';
    const chosenRole = els.staffRoleSelect?.value === 'leader' ? 'leader' : 'staff';
    await store.approveStaff(email, nameInput.value.trim(), chosenHouse, chosenRole);
    emailInput.value = '';
    nameInput.value = '';
    showToast(
      `איש הצוות נוסף (${getHouseShortLabel(chosenHouse)}, ${chosenRole === 'leader' ? 'מוביל/ה' : 'מדריך/ה'})`
    );
  });

  // Bottom navigation
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.activeTab = btn.dataset.tab;
      if (ui.activeTab !== 'bus') {
        ui.editMode = false;
        ui.swapSourceId = null;
      }
      if (ui.activeTab === 'schedule') {
        store.subscribeScheduleWeek(ui.scheduleWeekId);
      }
      render();
    });
  });

  // Personal email notification opt-in / opt-out switches
  const toggleEmailNotifications = async () => {
    const next = !(store.state.emailNotifications !== false);
    try {
      await store.setEmailNotifications(next);
      showToast(next ? 'התראות המייל הופעלו עבורך' : 'התראות המייל כובו עבורך');
    } catch (err) {
      console.error(err);
      showToast('שגיאה בשמירת העדפת ההתראות');
    }
  };
  els.schedNotifToggle.addEventListener('click', toggleEmailNotifications);
  els.accountNotifToggle.addEventListener('click', toggleEmailNotifications);

  // Personal in-app phone Push notification switches
  const togglePushNotifications = async () => {
    const next = !Boolean(store.state.pushNotifications);
    try {
      const res = await store.setPushNotifications(next);
      if (!res?.ok) {
        if (res?.reason === 'unsupported') {
          showToast('הדפדפן אינו תומך בהתראות Push (באייפון יש להתקין למסך הבית)');
        } else if (res?.reason === 'denied') {
          showToast('הרשאת ההתראות נחסמה במכשיר — אפשר בהגדרות הדפדפן');
        } else if (res?.reason === 'blocked_or_failed') {
          showToast(
            'לא ניתן להפעיל התראות — חוסם פרסומות חוסם את שירות ההתראות של Google. החרג את האתר ונסה שוב.'
          );
        } else {
          showToast('לא ניתן היה להפעיל התראות Push');
        }
        return;
      }
      if (!res.enabled) {
        showToast('התראות האפליקציה כובו עבורך');
      } else if (res.needsVapidKey) {
        showToast('התראות האפליקציה הודלקו (נדרש חיבור מפתח VAPID ב-Firebase לשליחה ברקע)');
      } else {
        showToast('התראות האפליקציה הופעלו לטלפון 🔔');
      }
    } catch (err) {
      console.error(err);
      showToast('שגיאה בעדכון התראות האפליקציה');
    }
  };
  els.schedPushToggle.addEventListener('click', togglePushNotifications);
  els.accountPushToggle.addEventListener('click', togglePushNotifications);

  // User account modal
  els.userMenuBtn.addEventListener('click', () => {
    const { user, mode } = store.state;
    const myHouseLabel = getHouseFullLabel(getCurrentUserHouse());
    els.accountName.textContent = user?.displayName || 'משתמש';
    els.accountEmail.textContent = user?.email || '';
    els.accountRolePill.textContent = user?.isAdmin
      ? `הרשאה: מנהל (הכל + ניהול צוות) • מרכזון: ${myHouseLabel}`
      : user?.isLeader
        ? `הרשאה: מוביל/ה (מקומות, חוגים, היעדרויות וסידור מלא) • מרכזון: ${myHouseLabel}`
        : `הרשאה: מדריך/ה (סימון הגעה ושיבוץ עצמי) • מרכזון: ${myHouseLabel}`;
    renderEmailNotifToggles();
    if (user?.isLeaderOrAdmin) {
      renderAlertRecipientsPicker();
    }
    els.signoutBtn.classList.toggle('hidden', mode !== 'firebase');
    els.userModalBackdrop.classList.remove('hidden');
  });

  // Self display-name rename (available to Admin, Leaders, and Staff for their OWN name only)
  els.editMyNameBtn.addEventListener('click', async () => {
    const me = store.state.user;
    if (!me?.email) return;
    const currentName = me.displayName || me.email.split('@')[0];
    const nextName = prompt('שנה את השם שלך לתצוגה (בעברית):', currentName);
    if (!nextName || !nextName.trim() || nextName.trim() === currentName) return;
    try {
      await store.updateStaffName(me.email, nextName.trim());
      els.accountName.textContent = nextName.trim();
      showToast(`השם שלך עודכן ל-${nextName.trim()}`);
    } catch (err) {
      console.error(err);
      showToast('שגיאה בעדכון השם');
    }
  });

  $('close-user-modal').addEventListener('click', () => {
    els.userModalBackdrop.classList.add('hidden');
  });
  els.userModalBackdrop.addEventListener('click', (e) => {
    if (e.target === els.userModalBackdrop) els.userModalBackdrop.classList.add('hidden');
  });

  $('reset-day-btn').addEventListener('click', async () => {
    if (!store.state.user?.isLeaderOrAdmin) return;
    const shiftLabel = BUS_SHIFTS[ui.shift].fullLabel;
    if (!confirm(`לנקות את כל סימוני ${shiftLabel} של ${formatDateShort(ui.dateKey)}?`)) {
      return;
    }
    await store.clearDayAttendance(ui.dateKey, ui.shift);
    els.userModalBackdrop.classList.add('hidden');
    showToast(`סימוני ${shiftLabel} נוקו`);
  });

  $('account-setup-btn').addEventListener('click', () => {
    els.userModalBackdrop.classList.add('hidden');
    els.setupModalBackdrop.classList.remove('hidden');
  });

  $('signout-btn').addEventListener('click', async () => {
    els.userModalBackdrop.classList.add('hidden');
    await store.signOut();
  });

  $('close-setup-modal').addEventListener('click', () => {
    els.setupModalBackdrop.classList.add('hidden');
  });
  $('close-setup-done-btn').addEventListener('click', () => {
    els.setupModalBackdrop.classList.add('hidden');
  });
  els.setupModalBackdrop.addEventListener('click', (e) => {
    if (e.target === els.setupModalBackdrop) els.setupModalBackdrop.classList.add('hidden');
  });

  // Side Menu Drawer & Mode Switcher (Bus Mode <-> Vacation Mode)
  const openSideDrawer = () => {
    const backdrop = $('side-drawer-backdrop');
    if (!backdrop) return;
    backdrop.classList.remove('hidden');
    $('open-drawer-btn')?.setAttribute('aria-expanded', 'true');
  };
  const closeSideDrawer = () => {
    const backdrop = $('side-drawer-backdrop');
    if (!backdrop) return;
    backdrop.classList.add('hidden');
    $('open-drawer-btn')?.setAttribute('aria-expanded', 'false');
  };

  $('open-drawer-btn')?.addEventListener('click', openSideDrawer);
  $('close-drawer-btn')?.addEventListener('click', closeSideDrawer);
  $('side-drawer-backdrop')?.addEventListener('click', (e) => {
    if (e.target === $('side-drawer-backdrop')) closeSideDrawer();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSideDrawer();
  });

  const setAppMode = (nextMode) => {
    const clean = nextMode === 'vacation' ? 'vacation' : 'bus';
    closeSideDrawer();
    if (ui.appMode === clean) return;
    ui.appMode = clean;
    ui.editMode = false;
    ui.swapSourceId = null;
    try {
      localStorage.setItem(APP_MODE_KEY, clean);
    } catch {}
    render();
    showToast(clean === 'vacation' ? 'עברת למצב ימי חופש ☀️' : 'עברת למצב הסעות 🚌');
  };
  $('mode-bus-btn')?.addEventListener('click', () => setAppMode('bus'));
  $('mode-vacation-btn')?.addEventListener('click', () => setAppMode('vacation'));

  // Vacation Bottom Navigation
  document.querySelectorAll('.vac-nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.vacTab = btn.dataset.vacTab || 'vac-attendance';
      render();
    });
  });
}

const vacationCtrl = createVacationController({
  store,
  getTodayIsraelKey,
  getCurrentUserHouse,
  getCurrentUserRosterIdentity,
  getTeamRosterCandidates,
  resolvePersonDisplayName,
  isSamePerson,
  formatTimeHe,
  shareWhatsAppText,
  showToast,
  onRequestTabChange: (nextVacTab) => {
    ui.appMode = 'vacation';
    ui.vacTab = nextVacTab;
    render();
  },
});

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ==================== BOOTSTRAP ==================== */
bindEvents();
vacationCtrl.bindEvents();
store.subscribe(render);
store.init(ui.dateKey, ui.shift, ui.scheduleWeekId);

// Register Service Worker for PWA installability & instant updates
if ('serviceWorker' in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
      })
      .catch(() => {});
  });
}
