import {
  ADMIN_EMAIL,
  DAY_NAMES_HE,
  DAY_SHORT_HE,
  DEFAULT_BUS_ROWS,
  QUICK_ABSENCE_NOTES,
  SCHOOL_DAYS,
} from './data.js';
import { BusStore } from './store.js';

const COL_LABELS = {
  lw: 'שמאל חלון',
  la: 'שמאל מעבר',
  mid: 'אמצע אחורי',
  ra: 'ימין מעבר',
  rw: 'ימין חלון',
};

const store = new BusStore();

/* ==================== DATE HELPERS (ISRAEL TIME) ==================== */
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

function parseDateKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function shiftDateKey(dateKey, deltaDays) {
  const dt = parseDateKey(dateKey);
  dt.setDate(dt.getDate() + deltaDays);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getWeekday(dateKey) {
  return parseDateKey(dateKey).getDay(); // 0=Sun..6=Sat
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

/* ==================== UI STATE ==================== */
const FIT_MODE_KEY = 'bus_app_fit_mode_v1';

const ui = {
  activeTab: 'bus', // 'bus' | 'clubs' | 'team'
  dateKey: getTodayIsraelKey(),
  filter: 'all', // 'all' | 'missing' | 'club' | 'absent'
  search: '',
  fitMode: (() => {
    try {
      return localStorage.getItem(FIT_MODE_KEY) === '1';
    } catch {
      return false;
    }
  })(),
  editMode: false,
  swapSourceId: null,
  activeChildSeatId: null,
  editingSeatId: null,
  selectedClubDay: (() => {
    const d = getWeekday(getTodayIsraelKey());
    return SCHOOL_DAYS.includes(d) ? d : 0;
  })(),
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

  statArrived: $('stat-arrived'),
  statMissing: $('stat-missing'),
  statClub: $('stat-club'),
  statAbsent: $('stat-absent'),

  editSeatsBtn: $('edit-seats-btn'),
  editModeBanner: $('edit-mode-banner'),
  editModeTitle: $('edit-mode-title'),
  editModeDesc: $('edit-mode-desc'),
  weekendNotice: $('weekend-notice'),

  busSeatsGrid: $('bus-seats-grid'),

  tabBus: $('tab-bus'),
  tabClubs: $('tab-clubs'),
  tabTeam: $('tab-team'),

  clubsDayTabs: $('clubs-day-tabs'),
  clubsListContainer: $('clubs-list-container'),
  clubsSelectedDayLabel: $('clubs-selected-day-label'),
  clubAddChildSelect: $('club-add-child-select'),

  pendingRequestsSection: $('pending-requests-section'),
  pendingRequestsList: $('pending-requests-list'),
  approvedStaffList: $('approved-staff-list'),
  pendingCountBadge: $('pending-count-badge'),

  userMenuBtn: $('user-menu-btn'),
  userInitials: $('user-initials'),

  // Child Status Sheet
  childSheetBackdrop: $('child-sheet-backdrop'),
  sheetChildName: $('sheet-child-name'),
  sheetChildMeta: $('sheet-child-meta'),
  sheetAutoClubHint: $('sheet-auto-club-hint'),
  sheetNoteInput: $('sheet-note-input'),
  quickNotesRow: $('quick-notes-row'),
  sheetAudit: $('sheet-audit'),

  // Seat Edit Sheet
  seatEditBackdrop: $('seat-edit-backdrop'),
  seatEditPos: $('seat-edit-pos'),
  editSeatType: $('edit-seat-type'),
  editNameField: $('edit-name-field'),
  editSeatName: $('edit-seat-name'),
  editClubsField: $('edit-clubs-field'),
  editClubDays: $('edit-club-days'),

  // User & Setup Modals
  userModalBackdrop: $('user-modal-backdrop'),
  accountName: $('account-name'),
  accountEmail: $('account-email'),
  accountRolePill: $('account-role-pill'),
  signoutBtn: $('signout-btn'),
  setupModalBackdrop: $('setup-modal-backdrop'),

  toast: $('toast'),
};

let toastTimer = null;
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 2400);
}

/* ==================== EFFECTIVE CHILD STATUS ==================== */
function getEffectiveStatus(seat, dateKey) {
  const dayAttendance = store.state.attendanceByDate[dateKey] || {};
  const explicit = dayAttendance[seat.id];
  const weekday = getWeekday(dateKey);
  const hasAutoClub = Array.isArray(seat.clubDays) && seat.clubDays.includes(weekday);

  if (explicit && explicit.state) {
    return {
      state: explicit.state,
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

/* ==================== MAIN RENDER ==================== */
function render() {
  const { authStatus, mode, user, authError } = store.state;

  // Screen gating
  els.authScreen.classList.toggle('hidden', authStatus !== 'signed_out');
  els.pendingScreen.classList.toggle('hidden', authStatus !== 'pending_approval');
  els.appShell.classList.toggle('hidden', authStatus !== 'authorized');

  if (authStatus === 'signed_out') {
    if (authError) {
      els.authError.textContent = authError;
      els.authError.classList.remove('hidden');
    } else {
      els.authError.classList.add('hidden');
    }
    return;
  }

  if (authStatus === 'pending_approval') {
    els.pendingEmail.textContent = user?.email || '';
    return;
  }

  if (authStatus !== 'authorized') return;

  const isAdmin = Boolean(user?.isAdmin);

  // If user is not admin, ensure edit mode & team tab are closed
  if (!isAdmin) {
    ui.editMode = false;
    ui.swapSourceId = null;
    if (ui.activeTab === 'team') ui.activeTab = 'bus';
  }

  // Toggle admin-only elements
  document.querySelectorAll('.admin-only').forEach((el) => {
    el.classList.toggle('hidden', !isAdmin);
  });

  // Demo banner & sync status
  const isLocal = mode === 'local';
  els.demoBanner.classList.toggle('hidden', !isLocal);
  els.syncDot.classList.toggle('local', isLocal);
  els.syncLabel.textContent = isLocal ? 'מצב הדגמה מקומי' : 'מסונכרן בזמן אמת';
  if (isLocal) {
    els.demoRoleToggle.textContent = isAdmin ? 'תצוגה: מנהל' : 'תצוגה: מדריך';
  }

  // User avatar
  if (user?.photoURL) {
    els.userMenuBtn.innerHTML = `<img src="${escapeHtml(user.photoURL)}" alt="" referrerpolicy="no-referrer" />`;
  } else {
    const initial = (user?.displayName || user?.email || 'א').trim().charAt(0).toUpperCase();
    els.userMenuBtn.innerHTML = `<span>${escapeHtml(initial)}</span>`;
  }

  // Pending requests badge
  const reqCount = store.state.accessRequests.length;
  els.pendingCountBadge.textContent = String(reqCount);
  els.pendingCountBadge.classList.toggle('hidden', reqCount === 0);

  // Tabs visibility
  els.tabBus.classList.toggle('hidden', ui.activeTab !== 'bus');
  els.tabClubs.classList.toggle('hidden', ui.activeTab !== 'clubs');
  els.tabTeam.classList.toggle('hidden', ui.activeTab !== 'team');
  els.busControls.classList.toggle('hidden', ui.activeTab !== 'bus');

  // Fit-all-on-screen mode (applies only on bus tab)
  const fitActive = ui.fitMode && ui.activeTab === 'bus';
  els.appShell.classList.toggle('fit-mode', fitActive);
  els.fitModeBtn.classList.toggle('hidden', ui.activeTab !== 'bus');
  els.fitModeBtn.classList.toggle('active', ui.fitMode);
  els.fitModeBtn.setAttribute('aria-pressed', String(ui.fitMode));
  els.fitModeLabel.textContent = ui.fitMode ? 'רגיל' : 'מסך מלא';

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === ui.activeTab);
  });

  els.editSeatsBtn.classList.toggle('active', ui.editMode);

  if (ui.activeTab === 'bus') {
    renderDateHeader();
    renderBusGrid();
  } else if (ui.activeTab === 'clubs') {
    renderClubsTab();
  } else if (ui.activeTab === 'team' && isAdmin) {
    renderTeamTab();
  }

  // Refresh open child sheet if open (for real-time updates from other staff!)
  if (ui.activeChildSeatId && !els.childSheetBackdrop.classList.contains('hidden')) {
    populateChildSheet(ui.activeChildSeatId);
  }
}

function renderDateHeader() {
  const weekday = getWeekday(ui.dateKey);
  const isToday = ui.dateKey === getTodayIsraelKey();
  els.dateDayName.textContent = `יום ${DAY_NAMES_HE[weekday]}`;
  els.dateFormatted.textContent = formatDateShort(ui.dateKey);
  els.todayBadge.classList.toggle('hidden', !isToday);
  els.weekendNotice.classList.toggle('hidden', SCHOOL_DAYS.includes(weekday));

  // Edit mode banner
  els.editModeBanner.classList.toggle('hidden', !ui.editMode);
  if (ui.editMode) {
    if (ui.swapSourceId) {
      const src = store.state.seats[ui.swapSourceId];
      els.editModeTitle.textContent = `החלפת מקום ל-${src?.name || 'מושב פנוי'}`;
      els.editModeDesc.textContent = 'הקש עכשיו על המושב השני כדי להחליף ביניהם.';
    } else {
      els.editModeTitle.textContent = 'מצב עריכת מקומות ישיבה (מנהל בלבד)';
      els.editModeDesc.textContent = 'הקש על מושב כדי לערוך שם, חוגים או להחליף מקום.';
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
        // Child seat
        const eff = getEffectiveStatus(seat, ui.dateKey);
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

        // Apply active filter or search dimming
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

  // Update live counters
  els.statArrived.textContent = `${arrived}/${expected}`;
  els.statMissing.textContent = String(missing);
  els.statClub.textContent = String(club);
  els.statAbsent.textContent = String(absent);

  document.querySelectorAll('.stat-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.filter === ui.filter);
  });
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
  const isAdmin = Boolean(store.state.user?.isAdmin);

  // Render Sun-Thu tabs with counts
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

      if (isAdmin) {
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

  // Populate Admin Add dropdown
  if (isAdmin) {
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

/* ==================== TEAM TAB (ADMIN ONLY) ==================== */
function renderTeamTab() {
  const { accessRequests, approvedStaff } = store.state;

  // Pending requests
  els.pendingRequestsSection.classList.toggle('hidden', accessRequests.length === 0);
  els.pendingRequestsList.innerHTML = '';

  for (const req of accessRequests) {
    const row = document.createElement('div');
    row.className = 'team-row';
    row.innerHTML = `
      <div class="team-row-main">
        <strong>${escapeHtml(req.name || req.email)}</strong>
        <span dir="ltr">${escapeHtml(req.email)}</span>
      </div>
      <div class="team-row-actions">
        <button type="button" class="btn-approve">אשר</button>
        <button type="button" class="btn-ghost-danger">דחה</button>
      </div>
    `;
    row.querySelector('.btn-approve').addEventListener('click', async () => {
      await store.approveStaff(req.email, req.name);
      showToast(`הגישה של ${req.name || req.email} אושרה`);
    });
    row.querySelector('.btn-ghost-danger').addEventListener('click', async () => {
      await store.rejectAccessRequest(req.email);
      showToast('הבקשה נדחתה');
    });
    els.pendingRequestsList.appendChild(row);
  }

  // Approved staff list (always show Admin pinned at top)
  els.approvedStaffList.innerHTML = `
    <div class="team-row">
      <div class="team-row-main">
        <strong>מנהל ההסעה (עריכת מושבים + אישורים)</strong>
        <span dir="ltr">${escapeHtml(ADMIN_EMAIL)}</span>
      </div>
      <span class="admin-tag">מנהל</span>
    </div>
  `;

  for (const member of approvedStaff) {
    const row = document.createElement('div');
    row.className = 'team-row';
    row.innerHTML = `
      <div class="team-row-main">
        <strong>${escapeHtml(member.name || member.email)}</strong>
        <span dir="ltr">${escapeHtml(member.email)}</span>
      </div>
      <div class="team-row-actions">
        <button type="button" class="btn-ghost-danger">הסר גישה</button>
      </div>
    `;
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
  populateChildSheet(seatId);
  els.childSheetBackdrop.classList.remove('hidden');
}

function populateChildSheet(seatId) {
  const seat = store.state.seats[seatId];
  if (!seat) return;

  const eff = getEffectiveStatus(seat, ui.dateKey);
  els.sheetChildName.textContent = seat.name;
  els.sheetChildMeta.textContent = `שורה ${seat.row} • ${COL_LABELS[seat.col] || ''}`;
  els.sheetAutoClubHint.classList.toggle('hidden', !eff.hasAutoClub);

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

/* ==================== ADMIN SEAT EDITOR SHEET ==================== */
function openSeatEditor(seatId) {
  if (!store.state.user?.isAdmin) return;
  const seat = store.state.seats[seatId];
  if (!seat) return;

  ui.editingSeatId = seatId;
  els.seatEditPos.textContent = `שורה ${seat.row} • ${COL_LABELS[seat.col] || ''}`;
  els.editSeatType.value = seat.type || 'child';
  els.editSeatName.value = seat.name || '';

  const toggleFields = () => {
    const t = els.editSeatType.value;
    els.editNameField.classList.toggle('hidden', t === 'empty');
    els.editClubsField.classList.toggle('hidden', t !== 'child');
  };
  toggleFields();
  els.editSeatType.onchange = toggleFields;

  // Render weekday toggles for this child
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
  // Auth buttons
  $('google-signin-btn').addEventListener('click', () => store.signInWithGoogle());
  $('pending-signout-btn').addEventListener('click', () => store.signOut());

  // Demo controls
  els.demoRoleToggle.addEventListener('click', () => {
    store.toggleDemoRole();
    showToast(store.state.user?.isAdmin ? 'עברת לתצוגת מנהל' : 'עברת לתצוגת מדריך (צוות)');
  });
  $('open-setup-guide-btn').addEventListener('click', () => {
    els.setupModalBackdrop.classList.remove('hidden');
  });

  // Fit-to-screen toggle
  els.fitModeBtn.addEventListener('click', () => {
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

  // Date navigation
  $('prev-day-btn').addEventListener('click', () => {
    ui.dateKey = shiftDateKey(ui.dateKey, -1);
    store.subscribeAttendanceDate(ui.dateKey);
  });

  $('next-day-btn').addEventListener('click', () => {
    ui.dateKey = shiftDateKey(ui.dateKey, 1);
    store.subscribeAttendanceDate(ui.dateKey);
  });

  $('today-btn').addEventListener('click', () => {
    ui.dateKey = getTodayIsraelKey();
    store.subscribeAttendanceDate(ui.dateKey);
  });

  // Filter chips
  document.querySelectorAll('.stat-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const target = chip.dataset.filter;
      ui.filter = ui.filter === target ? 'all' : target;
      renderBusGrid();
    });
  });

  // Admin Edit Seats Mode
  els.editSeatsBtn.addEventListener('click', () => {
    if (!store.state.user?.isAdmin) return;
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

  // Bus grid interactions (event delegation)
  els.busSeatsGrid.addEventListener('click', async (e) => {
    const card = e.target.closest('.seat-card');
    if (!card) return;
    const seatId = card.dataset.seatId;
    const seat = store.state.seats[seatId];
    if (!seat) return;

    // Admin Seat Edit mode
    if (ui.editMode && store.state.user?.isAdmin) {
      if (ui.swapSourceId) {
        if (ui.swapSourceId === seatId) {
          ui.swapSourceId = null;
          render();
          return;
        }
        const nameA = store.state.seats[ui.swapSourceId]?.name || 'פנוי';
        const nameB = seat.name || 'פנוי';
        await store.swapSeats(ui.swapSourceId, seatId);
        ui.swapSourceId = null;
        showToast(`הוחלפו המקומות: ${nameA} ⇄ ${nameB}`);
        return;
      }
      openSeatEditor(seatId);
      return;
    }

    if (seat.type !== 'child' || !seat.name) return;

    const sqBtn = e.target.closest('[data-action="toggle-check"]');
    if (sqBtn) {
      const eff = getEffectiveStatus(seat, ui.dateKey);
      if (eff.state === 'pending') {
        await store.setSeatAttendance(ui.dateKey, seatId, 'arrived', eff.note);
        if (navigator.vibrate) navigator.vibrate(12);
      } else if (eff.state === 'arrived') {
        await store.setSeatAttendance(ui.dateKey, seatId, 'pending', eff.note);
      } else {
        // Club or Parent-Absent: open sheet to avoid accidental overwrite
        openChildSheet(seatId);
      }
      return;
    }

    // Tapping child's name or card opens full status & note sheet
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
      const note = els.sheetNoteInput.value;
      const seat = store.state.seats[ui.activeChildSeatId];
      await store.setSeatAttendance(ui.dateKey, ui.activeChildSeatId, nextState, note);
      showToast(`${seat?.name || ''}: ${statusLabelHe(nextState)}`);
      closeChildSheet();
    });
  });

  $('save-note-btn').addEventListener('click', async () => {
    if (!ui.activeChildSeatId) return;
    const seat = store.state.seats[ui.activeChildSeatId];
    const eff = getEffectiveStatus(seat, ui.dateKey);
    await store.setSeatAttendance(
      ui.dateKey,
      ui.activeChildSeatId,
      eff.state,
      els.sheetNoteInput.value
    );
    showToast('ההערה נשמרה לכולם');
    closeChildSheet();
  });

  $('close-child-sheet').addEventListener('click', closeChildSheet);
  els.childSheetBackdrop.addEventListener('click', (e) => {
    if (e.target === els.childSheetBackdrop) closeChildSheet();
  });

  // Seat editor form
  $('seat-edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!ui.editingSeatId || !store.state.user?.isAdmin) return;
    const type = els.editSeatType.value;
    const name = type === 'empty' ? '' : els.editSeatName.value.trim();
    const clubDays =
      type === 'child'
        ? Array.from(els.editClubDays.querySelectorAll('.day-toggle-btn.on')).map((b) =>
            Number(b.dataset.day)
          )
        : [];

    await store.updateSeat(ui.editingSeatId, { type, name, clubDays });
    showToast('המושב עודכן לכל הצוות');
    closeSeatEditor();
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

  // Clubs tab add button
  $('club-add-btn').addEventListener('click', async () => {
    if (!store.state.user?.isAdmin) return;
    const seatId = els.clubAddChildSelect.value;
    if (!seatId) return;
    const seat = store.state.seats[seatId];
    if (!seat) return;
    const nextDays = Array.from(new Set([...(seat.clubDays || []), ui.selectedClubDay])).sort();
    await store.updateSeat(seatId, { clubDays: nextDays });
    showToast(`${seat.name} נוסף/ה לחוג יום ${DAY_NAMES_HE[ui.selectedClubDay]}`);
  });

  // Team tab add staff form
  $('add-staff-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const emailInput = $('staff-email-input');
    const nameInput = $('staff-name-input');
    const email = emailInput.value.trim();
    if (!email) return;
    await store.approveStaff(email, nameInput.value.trim());
    emailInput.value = '';
    nameInput.value = '';
    showToast('איש הצוות נוסף ואושר לכניסה');
  });

  // Bottom navigation
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.activeTab = btn.dataset.tab;
      if (ui.activeTab !== 'bus') {
        ui.editMode = false;
        ui.swapSourceId = null;
      }
      render();
    });
  });

  // User account modal
  els.userMenuBtn.addEventListener('click', () => {
    const { user, mode } = store.state;
    els.accountName.textContent = user?.displayName || 'משתמש';
    els.accountEmail.textContent = user?.email || '';
    els.accountRolePill.textContent = user?.isAdmin
      ? 'הרשאה: מנהל ההסעה (יכול לשנות מקומות ישיבה, חוגים ולאשר צוות)'
      : 'הרשאה: איש צוות מאושר (סימון נוכחות והיעדרויות בזמן אמת)';
    els.signoutBtn.classList.toggle('hidden', mode !== 'firebase');
    els.userModalBackdrop.classList.remove('hidden');
  });

  $('close-user-modal').addEventListener('click', () => {
    els.userModalBackdrop.classList.add('hidden');
  });
  els.userModalBackdrop.addEventListener('click', (e) => {
    if (e.target === els.userModalBackdrop) els.userModalBackdrop.classList.add('hidden');
  });

  $('reset-day-btn').addEventListener('click', async () => {
    if (!confirm(`לנקות את כל סימוני הנוכחות של ${formatDateShort(ui.dateKey)}? (החוגים הקבועים יישארו מסומנים אוטומטית)`)) {
      return;
    }
    await store.clearDayAttendance(ui.dateKey);
    els.userModalBackdrop.classList.add('hidden');
    showToast('סימוני היום נוקו');
  });

  $('account-setup-btn').addEventListener('click', () => {
    els.userModalBackdrop.classList.add('hidden');
    els.setupModalBackdrop.classList.remove('hidden');
  });

  $('signout-btn').addEventListener('click', async () => {
    els.userModalBackdrop.classList.add('hidden');
    await store.signOut();
  });

  // Setup guide modal
  $('close-setup-modal').addEventListener('click', () => {
    els.setupModalBackdrop.classList.add('hidden');
  });
  $('close-setup-done-btn').addEventListener('click', () => {
    els.setupModalBackdrop.classList.add('hidden');
  });
  els.setupModalBackdrop.addEventListener('click', (e) => {
    if (e.target === els.setupModalBackdrop) els.setupModalBackdrop.classList.add('hidden');
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ==================== BOOTSTRAP ==================== */
bindEvents();
store.subscribe(render);
store.init(ui.dateKey);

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
