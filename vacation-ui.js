import { ADMIN_EMAIL, DAY_NAMES_HE, DAY_SHORT_HE, HOUSES, getSeatHouse } from './data.js';
import { normalizeEmail } from './store.js';
import {
  VACATION_PLAN_QUICK_ITEMS,
  VACATION_PLAN_TYPES,
  VACATION_QUICK_NOTES,
  VACATION_STATES,
  buildVacationDates,
  computeVacationAnalytics,
  formatShortDateHe,
  formatVacationSummaryText,
  getVacationLifecycle,
  getWeekdayUTC,
  groupVacationDatesByWeek,
  sortVacationPlanItems,
  subtractMinutesHHMM,
} from './vacation-data.js';

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Self-contained controller for Vacation Mode (Attendance, Daily Schedule/Tasks, Staff Roster, Analytics).
 * Zero coupling to bus seats grid or bus escorts — shares only store, kids list, and team roster.
 */
export function createVacationController({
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
  onRequestTabChange,
}) {
  const vacUi = {
    selectedDateKey: '',
    selectedHouse: 'shahaf',
    houseInitialized: false,
    rosterHouseFilter: 'all', // 'all' | 'shahaf' | 'snunit'
    filter: 'all', // 'all' | 'pending' | 'absent' | 'vacation'
    search: '',
    analyticsHouse: 'all', // 'all' | 'shahaf' | 'snunit'
    activeChildId: null,
    draftChildState: 'pending',
    editingRoster: null, // { vacationId, dateKey, house: 'shahaf'|'snunit', shahaf: [], snunit: [] }
    planCollapsed: false,
    editingPlanItem: null, // { dateKey, vacationId, id|null, done: bool }
    draftPlanType: 'activity',
  };

  let autoCleanedRosterId = '';

  function ensureSelectedHouse() {
    if (vacUi.houseInitialized) return;
    const h = getCurrentUserHouse();
    if (h === 'snunit' || h === 'shahaf') {
      vacUi.selectedHouse = h;
      vacUi.houseInitialized = true;
    }
  }

  function resolveActiveDateKey(cfg, todayKey) {
    const dates = Array.isArray(cfg?.dates) ? cfg.dates : [];
    if (dates.length === 0) return '';
    if (vacUi.selectedDateKey && dates.includes(vacUi.selectedDateKey)) {
      return vacUi.selectedDateKey;
    }
    if (dates.includes(todayKey)) {
      vacUi.selectedDateKey = todayKey;
      return todayKey;
    }
    // Nearest upcoming date or last date
    const upcoming = dates.find((d) => d >= todayKey);
    vacUi.selectedDateKey = upcoming || dates[dates.length - 1];
    return vacUi.selectedDateKey;
  }

  function getHouseChildren(house) {
    return Object.values(store.state.seats || {})
      .filter((s) => s && s.type === 'child' && s.name && getSeatHouse(s) === house)
      .sort((a, b) => a.name.localeCompare(b.name, 'he'));
  }

  function renderDayPlanCard(cfg, dateKey) {
    const card = $('vac-plan-card');
    const listEl = $('vac-plan-list');
    const countEl = $('vac-plan-count');
    const toggleBtn = $('vac-plan-toggle-btn');
    const chevronEl = $('vac-plan-chevron');
    if (!card || !listEl) return;

    const rawMap = store.state.vacationPlanByDate?.[dateKey] || {};
    const items = sortVacationPlanItems(rawMap, vacUi.selectedHouse);
    const doneCount = items.filter((it) => it.done).length;

    if (countEl) {
      countEl.textContent = items.length > 0 ? `${doneCount}/${items.length}` : '0';
    }
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', String(!vacUi.planCollapsed));
    }
    if (chevronEl) {
      chevronEl.textContent = vacUi.planCollapsed ? '◂' : '▾';
    }
    listEl.classList.toggle('hidden', vacUi.planCollapsed);
    if (vacUi.planCollapsed) return;

    listEl.innerHTML = '';
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'vac-plan-empty';
      empty.textContent = 'טרם נרשם לו״ז ליום זה — לחץ ״+ הוסף״ לפעילויות או משימות.';
      listEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of items) {
      const typeMeta = VACATION_PLAN_TYPES[item.type] || VACATION_PLAN_TYPES.activity;
      const houseLabel =
        item.house === 'shahaf' ? 'שחף' : item.house === 'snunit' ? 'סנונית' : 'כולם';

      const row = document.createElement('div');
      row.className = `vac-plan-item type-${item.type}${item.done ? ' is-done' : ''}`;
      row.dataset.planId = item.id;

      const metaParts = [
        item.time ? `<span class="vac-plan-time">${escapeHtml(item.time)}</span>` : '',
        `<span class="vac-plan-kind kind-${item.type}">${typeMeta.icon} ${typeMeta.label}</span>`,
        `<span class="vac-plan-house house-${item.house}">${houseLabel}</span>`,
        item.assignee ? `<span class="vac-plan-assignee">👤 ${escapeHtml(item.assignee)}</span>` : '',
      ]
        .filter(Boolean)
        .join('');

      row.innerHTML = `
        <button type="button" class="vac-plan-check${item.done ? ' is-done' : ''}" data-plan-action="toggle" aria-label="${escapeHtml(item.title)} — ${item.done ? 'בוצע' : 'טרם בוצע'}">
          <span>${item.done ? '✓' : ''}</span>
        </button>
        <button type="button" class="vac-plan-main" data-plan-action="edit">
          <div class="vac-plan-meta-row">${metaParts}</div>
          <div class="vac-plan-item-title">${escapeHtml(item.title)}</div>
          ${item.details ? `<div class="vac-plan-item-details">${escapeHtml(item.details)}</div>` : ''}
        </button>
      `;

      row.querySelector('[data-plan-action="toggle"]').addEventListener('click', async () => {
        try {
          await store.upsertVacationPlanItem(dateKey, cfg.id, {
            ...item,
            done: !item.done,
          });
        } catch (err) {
          console.error(err);
          showToast('שגיאה בעדכון סטטוס הפריט');
        }
      });

      row.querySelector('[data-plan-action="edit"]').addEventListener('click', () => {
        openVacPlanSheet(dateKey, item);
      });

      frag.appendChild(row);
    }
    listEl.appendChild(frag);
  }

  function updatePlanTypeButtons() {
    document.querySelectorAll('.vac-plan-type-btn').forEach((btn) => {
      const isAct = btn.dataset.planType === vacUi.draftPlanType;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-checked', String(isAct));
    });
  }

  function openVacPlanSheet(dateKey, item = null) {
    const cfg = store.state.vacationConfig;
    if (!cfg?.id || !dateKey) return;

    vacUi.editingPlanItem = {
      dateKey,
      vacationId: cfg.id,
      id: item?.id || null,
      done: Boolean(item?.done),
    };
    vacUi.draftPlanType = item?.type === 'task' ? 'task' : 'activity';
    updatePlanTypeButtons();

    const wd = getWeekdayUTC(dateKey);
    $('vac-plan-sheet-title').textContent = item ? 'עריכת פריט בלו״ז' : 'הוספת פעילות / משימה ללו״ז';
    $('vac-plan-sheet-meta').textContent = `${DAY_NAMES_HE[wd] || ''} ${formatShortDateHe(dateKey)}`;
    $('vac-plan-title-input').value = item?.title || '';
    $('vac-plan-time-input').value = item?.time || '';
    $('vac-plan-house-select').value = item?.house || 'all';
    $('vac-plan-assignee-input').value = item?.assignee || '';
    $('vac-plan-details-input').value = item?.details || '';
    $('vac-plan-delete-btn').classList.toggle('hidden', !item?.id);

    // Populate team assignee suggestions
    const dl = $('vac-plan-assignee-datalist');
    if (dl) {
      dl.innerHTML = '';
      const candidates = getTeamRosterCandidates();
      for (const c of candidates) {
        const opt = document.createElement('option');
        opt.value = c.name;
        dl.appendChild(opt);
      }
    }

    // Quick fill chips
    const chipsWrap = $('vac-plan-quick-chips');
    if (chipsWrap) {
      chipsWrap.innerHTML = '';
      for (const q of VACATION_PLAN_QUICK_ITEMS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quick-note-chip';
        btn.textContent = `${q.type === 'task' ? '✅' : '🎨'} ${q.title}`;
        btn.addEventListener('click', () => {
          vacUi.draftPlanType = q.type;
          updatePlanTypeButtons();
          $('vac-plan-title-input').value = q.title;
          if (q.time && !$('vac-plan-time-input').value) {
            $('vac-plan-time-input').value = q.time;
          }
        });
        chipsWrap.appendChild(btn);
      }
    }

    $('vac-plan-sheet-backdrop').classList.remove('hidden');
  }

  function closeVacPlanSheet() {
    vacUi.editingPlanItem = null;
    $('vac-plan-sheet-backdrop')?.classList.add('hidden');
  }

  /* ==================== TAB 1: VACATION ATTENDANCE ==================== */
  function renderAttendanceTab() {
    ensureSelectedHouse();
    const cfg = store.state.vacationConfig;
    const todayKey = getTodayIsraelKey();
    const life = getVacationLifecycle(cfg, todayKey);
    const hasDates = Boolean(cfg?.active && Array.isArray(cfg.dates) && cfg.dates.length > 0);
    const isUsable = hasDates && life.phase !== 'expired';

    $('vac-att-empty')?.classList.toggle('hidden', isUsable);
    $('vac-att-body')?.classList.toggle('hidden', !isUsable);
    if (!isUsable) return;

    const dateKey = resolveActiveDateKey(cfg, todayKey);
    $('vac-att-title').textContent = cfg.name || 'ימי חופש';
    $('vac-att-range').textContent = `${formatShortDateHe(cfg.startDate)}–${formatShortDateHe(cfg.endDate)} (${cfg.dates.length} ימים)`;

    const pill = $('vac-att-phase-pill');
    if (pill) {
      if (life.phase === 'active') {
        pill.textContent = 'פעיל עכשיו';
        pill.className = 'vac-phase-pill is-active';
      } else if (life.phase === 'upcoming') {
        pill.textContent = 'מתוכנן';
        pill.className = 'vac-phase-pill is-upcoming';
      } else {
        pill.textContent = 'הסתיים (לצפייה)';
        pill.className = 'vac-phase-pill is-ended';
      }
    }

    // Date pills strip
    const pillsWrap = $('vac-date-pills');
    pillsWrap.innerHTML = '';
    for (const d of cfg.dates) {
      const wd = getWeekdayUTC(d);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `vac-date-pill${d === dateKey ? ' active' : ''}${d === todayKey ? ' is-today' : ''}`;
      btn.dataset.dateKey = d;
      btn.innerHTML = `<span>${DAY_SHORT_HE[wd] || ''}</span><strong>${formatShortDateHe(d)}</strong>`;
      btn.addEventListener('click', () => {
        vacUi.selectedDateKey = d;
        renderAttendanceTab();
      });
      pillsWrap.appendChild(btn);
    }

    // House tabs
    document.querySelectorAll('.vac-house-btn').forEach((btn) => {
      const isAct = btn.dataset.vacHouse === vacUi.selectedHouse;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });

    // Working staff strip for selected day & house
    const dayRoster = store.state.vacationRosterByDate?.[dateKey];
    const workingList = dayRoster?.[vacUi.selectedHouse] || [];
    const staffNamesEl = $('vac-day-staff-names');
    if (staffNamesEl) {
      staffNamesEl.textContent =
        workingList.length > 0
          ? workingList.map((p) => resolvePersonDisplayName(p)).join(', ')
          : 'טרם שובצו עובדים ליום זה';
    }

    // Daily Vacation Schedule (Activities & Tasks right on main page)
    renderDayPlanCard(cfg, dateKey);

    // Attendance list + live stats
    const children = getHouseChildren(vacUi.selectedHouse);
    const dayStatuses = store.state.vacationAttendanceByDate?.[dateKey] || {};
    let arrivedCount = 0;
    let pendingCount = 0;
    let absentCount = 0;
    let vacationCount = 0;
    const pendingKids = [];

    for (const c of children) {
      const st = dayStatuses[c.id]?.state || 'pending';
      if (st === 'arrived') arrivedCount++;
      else if (st === 'absent') absentCount++;
      else if (st === 'vacation') vacationCount++;
      else {
        pendingCount++;
        pendingKids.push(c);
      }
    }

    const expectedTotal = Math.max(0, children.length - absentCount - vacationCount);
    $('vac-stat-arrived').textContent = `${arrivedCount}/${expectedTotal}`;
    $('vac-stat-pending').textContent = String(pendingCount);
    $('vac-stat-absent').textContent = String(absentCount);
    $('vac-stat-vacation').textContent = String(vacationCount);

    document.querySelectorAll('.vac-stat-chip').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.vacFilter === vacUi.filter);
    });

    // Quick missing kids bar (09:45 call parents workflow)
    const missingBtn = $('vac-missing-bar-btn');
    if (missingBtn) {
      const houseName = vacUi.selectedHouse === 'shahaf' ? 'שחף' : 'סנונית';
      missingBtn.classList.toggle('hidden', pendingCount === 0);
      $('vac-missing-bar-text').textContent =
        `טרם הגיעו ${pendingCount} ילדים (${houseName}) — שלח רשימה בוואטסאפ ליצירת קשר עם ההורים`;
    }

    // Filter + search
    const q = vacUi.search.trim().toLowerCase();
    const visibleKids = children.filter((c) => {
      const st = dayStatuses[c.id]?.state || 'pending';
      if (vacUi.filter !== 'all' && st !== vacUi.filter) return false;
      if (q && !c.name.toLowerCase().includes(q)) return false;
      return true;
    });

    const listEl = $('vac-attendance-list');
    const frag = document.createDocumentFragment();
    if (visibleKids.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = q ? 'לא נמצאו ילדים בחיפוש' : 'אין ילדים בסינון זה';
      frag.appendChild(empty);
    } else {
      for (const child of visibleKids) {
        const entry = dayStatuses[child.id] || { state: 'pending', note: '', reminderTime: '' };
        const st = entry.state || 'pending';
        const stMeta = VACATION_STATES[st] || VACATION_STATES.pending;
        const triggerTime = entry.reminderTime ? subtractMinutesHHMM(entry.reminderTime, 10) : '';

        const row = document.createElement('div');
        row.className = `vac-child-row state-${st}`;
        row.dataset.seatId = child.id;

        const badgesHtml = [
          entry.reminderTime
            ? `<span class="vac-time-pill">⏰ ${escapeHtml(entry.reminderTime)}<span class="vac-time-sub"> (תזכורת ${escapeHtml(triggerTime)})</span></span>`
            : '',
          entry.note ? `<span class="vac-note-snippet">📝 ${escapeHtml(entry.note)}</span>` : '',
        ]
          .filter(Boolean)
          .join('');

        row.innerHTML = `
          <button type="button" class="vac-check-btn state-${st}" data-vac-action="toggle" aria-label="${escapeHtml(child.name)} — ${escapeHtml(stMeta.label)}">
            <span>${stMeta.icon}</span>
          </button>
          <button type="button" class="vac-child-main" data-vac-action="open">
            <div class="vac-child-name-row">
              <strong>${escapeHtml(child.name)}</strong>
              <span class="vac-state-tag state-${st}">${escapeHtml(stMeta.shortLabel)}</span>
            </div>
            ${badgesHtml ? `<div class="vac-child-badges">${badgesHtml}</div>` : ''}
          </button>
        `;

        row.querySelector('[data-vac-action="toggle"]').addEventListener('click', async () => {
          const next = st === 'arrived' ? 'pending' : 'arrived';
          try {
            await store.setVacationAttendance(
              dateKey,
              cfg.id,
              child.id,
              next,
              entry.note || '',
              entry.reminderTime || ''
            );
            if (navigator.vibrate) navigator.vibrate(12);
          } catch (err) {
            console.error(err);
            showToast('שגיאה בשמירת נוכחות');
          }
        });

        row.querySelector('[data-vac-action="open"]').addEventListener('click', () => {
          openVacChildSheet(child.id, dateKey);
        });

        frag.appendChild(row);
      }
    }
    listEl.innerHTML = '';
    listEl.appendChild(frag);
  }

  function openVacChildSheet(seatId, dateKey) {
    const seat = store.state.seats[seatId];
    const cfg = store.state.vacationConfig;
    if (!seat || !cfg) return;
    const entry = store.state.vacationAttendanceByDate?.[dateKey]?.[seatId] || {
      state: 'pending',
      note: '',
      reminderTime: '',
    };

    vacUi.activeChildId = seatId;
    vacUi.selectedDateKey = dateKey;
    vacUi.draftChildState = entry.state || 'pending';

    const houseLabel = getSeatHouse(seat) === 'shahaf' ? HOUSES.shahaf.fullLabel : HOUSES.snunit.fullLabel;
    const wd = getWeekdayUTC(dateKey);
    $('vac-sheet-child-name').textContent = seat.name;
    $('vac-sheet-child-meta').textContent = `${houseLabel} • יום ${DAY_NAMES_HE[wd]} ${formatShortDateHe(dateKey)}`;
    $('vac-sheet-note-input').value = entry.note || '';
    $('vac-reminder-time').value = entry.reminderTime || '';

    document.querySelectorAll('.vac-status-opt').forEach((btn) => {
      btn.classList.toggle('selected', btn.dataset.vacState === vacUi.draftChildState);
    });

    const auditEl = $('vac-sheet-audit');
    if (entry.updatedBy && entry.updatedAt) {
      auditEl.textContent = `עודכן ע״י ${entry.updatedBy} בשעה ${formatTimeHe(entry.updatedAt)}`;
      auditEl.classList.remove('hidden');
    } else {
      auditEl.classList.add('hidden');
    }

    $('vac-child-sheet-backdrop').classList.remove('hidden');
  }

  function closeVacChildSheet() {
    vacUi.activeChildId = null;
    $('vac-child-sheet-backdrop').classList.add('hidden');
  }

  /* ==================== TAB 2: VACATION STAFF ROSTER ==================== */
  function renderRosterTab() {
    const cfg = store.state.vacationConfig;
    const todayKey = getTodayIsraelKey();
    const life = getVacationLifecycle(cfg, todayKey);
    const isLeaderOrAdmin = Boolean(store.state.user?.isLeaderOrAdmin);

    // Populate setup form defaults
    if (isLeaderOrAdmin) {
      const nameInput = $('vac-name-input');
      const startInput = $('vac-start-input');
      const endInput = $('vac-end-input');
      if (nameInput && !nameInput.matches(':focus') && cfg?.active) {
        nameInput.value = cfg.name || '';
      }
      if (startInput && !startInput.matches(':focus')) {
        startInput.value = cfg?.active && cfg.startDate ? cfg.startDate : todayKey;
      }
      if (endInput && !endInput.matches(':focus')) {
        endInput.value = cfg?.active && cfg.endDate ? cfg.endDate : todayKey;
      }
      const detailsEl = $('vac-setup-details');
      if (detailsEl && cfg?.active && life.phase === 'active') {
        detailsEl.open = false;
      }
    }

    // Auto-clear expired roster once vacation ended (for Leader/Admin viewing)
    const rosterCount = Object.keys(store.state.vacationRosterByDate || {}).length;
    if (
      (life.phase === 'post_summary' || life.phase === 'expired') &&
      rosterCount > 0 &&
      isLeaderOrAdmin &&
      autoCleanedRosterId !== cfg?.id
    ) {
      autoCleanedRosterId = cfg?.id || 'done';
      store.clearVacationRosterOnly().catch(() => {});
    }

    const expiredNotice = $('vac-roster-expired-notice');
    const teamFilterEl = $('vac-roster-team-filter');
    const board = $('vac-roster-board');

    if (life.phase === 'post_summary') {
      expiredNotice.classList.remove('hidden');
      teamFilterEl?.classList.add('hidden');
      $('vac-roster-expired-desc').textContent =
        `חופשת "${cfg.name}" הסתיימה ב-${formatShortDateHe(cfg.endDate)}. טבלת הנתונים זמינה עדיין בלשונית "נתונים" ל-${life.daysUntilDelete} ימים נוספים ולאחר מכן תימחק אוטומטית. ניתן כבר להגדיר חופש חדש למעלה.`;
      board.innerHTML = '';
      return;
    }
    expiredNotice.classList.add('hidden');

    if (!cfg?.active || !Array.isArray(cfg.dates) || cfg.dates.length === 0 || life.phase === 'expired') {
      teamFilterEl?.classList.add('hidden');
      board.innerHTML = `
        <div class="panel-card vac-empty-card">
          <h3>📅 ממתין להגדרת החופש הבא</h3>
          <p class="section-sub">${
            isLeaderOrAdmin
              ? 'מלא למעלה את שם החופש ותאריכי ההתחלה והסיום כדי לפתוח טבלת סידור עבודה חדשה.'
              : 'ברגע שהמנהל או המובילים יגדירו את תאריכי החופש הבא, הטבלה תופיע כאן אוטומטית.'
          }</p>
        </div>
      `;
      return;
    }

    teamFilterEl?.classList.remove('hidden');
    document.querySelectorAll('[data-vac-roster-house]').forEach((btn) => {
      const isAct = btn.dataset.vacRosterHouse === vacUi.rosterHouseFilter;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });

    const weeks = groupVacationDatesByWeek(cfg.dates);
    const teamsToShow =
      vacUi.rosterHouseFilter === 'shahaf'
        ? [{ id: 'shahaf', title: 'צוות שחף (ד׳–ו׳)', badge: '🟡' }]
        : vacUi.rosterHouseFilter === 'snunit'
          ? [{ id: 'snunit', title: 'צוות סנונית (א׳–ג׳)', badge: '🔵' }]
          : [
              { id: 'shahaf', title: 'צוות שחף (ד׳–ו׳)', badge: '🟡' },
              { id: 'snunit', title: 'צוות סנונית (א׳–ג׳)', badge: '🔵' },
            ];

    const me = getCurrentUserRosterIdentity();
    const frag = document.createDocumentFragment();

    for (const team of teamsToShow) {
      const staffedDaysCount = cfg.dates.filter(
        (dk) => (store.state.vacationRosterByDate?.[dk]?.[team.id] || []).length > 0
      ).length;

      const teamSection = document.createElement('section');
      teamSection.className = `vac-team-roster-block house-${team.id}`;
      teamSection.setAttribute('aria-label', team.title);

      const header = document.createElement('div');
      header.className = `vac-team-roster-header house-${team.id}`;
      header.innerHTML = `
        <div class="vac-team-roster-title">
          <span aria-hidden="true">${team.badge}</span>
          <strong>${escapeHtml(team.title)}</strong>
        </div>
        <span class="vac-team-roster-count">${staffedDaysCount}/${cfg.dates.length} ימים משובצים</span>
      `;
      teamSection.appendChild(header);

      for (const week of weeks) {
        const weekCard = document.createElement('div');
        weekCard.className = 'vac-week-table-card';

        const weekTitle =
          weeks.length > 1
            ? `שבוע ${week.weekIndex} • ${formatShortDateHe(week.startDate)} – ${formatShortDateHe(week.endDate)}`
            : `${cfg.name || 'שבוע החופש'} • ${formatShortDateHe(week.startDate)} – ${formatShortDateHe(week.endDate)}`;

        const colsHtml = week.dates
          .map((dateKey) => {
            const wd = getWeekdayUTC(dateKey);
            const isToday = dateKey === todayKey;
            const list = store.state.vacationRosterByDate?.[dateKey]?.[team.id] || [];
            const hasMe = list.some((p) => isSamePerson(p, me));

            const peopleHtml =
              list.length === 0
                ? '<span class="vac-day-col-empty">+ שבץ</span>'
                : list
                    .map(
                      (p) =>
                        `<span class="vac-roster-name-chip${isSamePerson(p, me) ? ' is-me' : ''}">${escapeHtml(resolvePersonDisplayName(p))}</span>`
                    )
                    .join('') + '<span class="vac-day-col-add-more">+</span>';

            return `
              <button type="button" class="vac-day-col-btn house-${team.id}${isToday ? ' is-today' : ''}${hasMe ? ' has-me' : ''}" data-vac-date="${dateKey}" data-vac-house="${team.id}" aria-label="${escapeHtml(team.title)} — יום ${DAY_NAMES_HE[wd]} ${formatShortDateHe(dateKey)}">
                <div class="vac-day-col-head">
                  <span class="vac-day-col-name">${DAY_NAMES_HE[wd]}</span>
                  <span class="vac-day-col-date" dir="ltr">${formatShortDateHe(dateKey)}</span>
                </div>
                <div class="vac-day-col-body">${peopleHtml}</div>
              </button>
            `;
          })
          .join('');

        const isWide = week.dates.length > 5;
        weekCard.innerHTML = `
          <div class="vac-week-header">
            <span>${escapeHtml(weekTitle)}</span>
            <span class="vac-week-days-tag">${week.dates.length} ימים</span>
          </div>
          <div class="vac-week-scroll">
            <div class="vac-week-grid${isWide ? ' is-wide' : ''}" style="--week-cols: ${week.dates.length}">
              ${colsHtml}
            </div>
          </div>
        `;

        weekCard.querySelectorAll('.vac-day-col-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            openVacRosterSheet(cfg.id, btn.dataset.vacDate, btn.dataset.vacHouse);
          });
        });

        teamSection.appendChild(weekCard);
      }

      frag.appendChild(teamSection);
    }

    board.innerHTML = '';
    board.appendChild(frag);
  }

  function openVacRosterSheet(vacationId, dateKey, house) {
    const existing = store.state.vacationRosterByDate?.[dateKey] || { shahaf: [], snunit: [] };
    vacUi.editingRoster = {
      vacationId,
      dateKey,
      house,
      shahaf: (existing.shahaf || []).map((p) => ({ name: p.name || '', email: normalizeEmail(p.email) })),
      snunit: (existing.snunit || []).map((p) => ({ name: p.name || '', email: normalizeEmail(p.email) })),
    };

    const wd = getWeekdayUTC(dateKey);
    const houseLabel = house === 'shahaf' ? HOUSES.shahaf.fullLabel : HOUSES.snunit.fullLabel;
    $('vac-roster-sheet-title').textContent = `סידור עבודה — ${houseLabel}`;
    $('vac-roster-sheet-meta').textContent = `יום ${DAY_NAMES_HE[wd]} • ${formatShortDateHe(dateKey)}`;
    renderVacRosterSheetContent();
    $('vac-roster-sheet-backdrop').classList.remove('hidden');
  }

  function renderVacRosterSheetContent() {
    const draft = vacUi.editingRoster;
    if (!draft) return;
    const list = draft[draft.house];
    const me = getCurrentUserRosterIdentity();
    const canManage = Boolean(store.state.user?.isLeaderOrAdmin);

    const hasMe = list.some((p) => isSamePerson(p, me));
    const selfBtn = $('vac-roster-self-btn');
    selfBtn.textContent = hasMe ? `✓ אני משובץ כאן (${me.name}) — לחץ להסרה` : `+ שבץ אותי (${me.name})`;
    selfBtn.classList.toggle('is-assigned', hasMe);

    const assignedEl = $('vac-roster-assigned-list');
    assignedEl.innerHTML = '';
    if (list.length === 0) {
      assignedEl.innerHTML = '<span class="assigned-empty">אין עדיין עובדים משובצים ביום זה</span>';
    } else {
      list.forEach((p, idx) => {
        const canRemove = canManage || isSamePerson(p, me);
        const chip = document.createElement('span');
        chip.className = 'assigned-chip';
        const displayName = resolvePersonDisplayName(p);
        if (canRemove) {
          chip.innerHTML = `<span>${escapeHtml(displayName)}</span><button type="button" aria-label="הסר">✕</button>`;
          chip.querySelector('button').addEventListener('click', () => {
            list.splice(idx, 1);
            renderVacRosterSheetContent();
          });
        } else {
          chip.innerHTML = `<span>${escapeHtml(displayName)}</span>`;
        }
        assignedEl.appendChild(chip);
      });
    }

    if (canManage) {
      const chipsWrap = $('vac-roster-team-chips');
      chipsWrap.innerHTML = '';
      for (const cand of getTeamRosterCandidates()) {
        const picked = list.some((p) => isSamePerson(p, cand));
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `team-pick-chip${picked ? ' picked' : ''}`;
        btn.textContent = picked ? `✓ ${cand.name}` : `+ ${cand.name}`;
        btn.addEventListener('click', () => {
          const i = list.findIndex((p) => isSamePerson(p, cand));
          if (i >= 0) list.splice(i, 1);
          else list.push({ name: cand.name, email: cand.email });
          renderVacRosterSheetContent();
        });
        chipsWrap.appendChild(btn);
      }
    }
  }

  function closeVacRosterSheet() {
    vacUi.editingRoster = null;
    $('vac-roster-sheet-backdrop').classList.add('hidden');
  }

  /* ==================== TAB 3: VACATION ANALYTICS ==================== */
  function renderAnalyticsTab() {
    const cfg = store.state.vacationConfig;
    const todayKey = getTodayIsraelKey();
    const life = getVacationLifecycle(cfg, todayKey);
    const hasData = Boolean(cfg?.active && Array.isArray(cfg.dates) && cfg.dates.length > 0 && life.phase !== 'expired');

    const expiryBanner = $('vac-analytics-expiry-banner');
    if (life.phase === 'post_summary') {
      expiryBanner.classList.remove('hidden');
      expiryBanner.innerHTML = `
        <strong>📧 סיכום סוף חופש — "${escapeHtml(cfg.name)}"</strong>
        <p class="section-sub">החופש הסתיים ב-${formatShortDateHe(cfg.endDate)}. הדוח זמין כאן לעוד ${life.daysUntilDelete} ימים (ואז נמחק אוטומטית). ניתן לשלוח למייל או לוואטסאפ למטה.</p>
      `;
    } else {
      expiryBanner.classList.add('hidden');
    }

    $('vac-analytics-empty').classList.toggle('hidden', hasData);
    $('vac-analytics-body').classList.toggle('hidden', !hasData);
    if (!hasData) return;

    $('vac-analytics-sub').textContent =
      `${cfg.name} • ${formatShortDateHe(cfg.startDate)}–${formatShortDateHe(cfg.endDate)} (${cfg.dates.length} ימים)`;

    document.querySelectorAll('[data-vac-an-house]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.vacAnHouse === vacUi.analyticsHouse);
    });

    const an = computeVacationAnalytics(
      store.state.seats,
      cfg.dates,
      store.state.vacationAttendanceByDate,
      vacUi.analyticsHouse
    );

    // 4 KPI Cards
    $('vac-kpi-grid').innerHTML = `
      <div class="vac-kpi-card kpi-primary">
        <span class="kpi-label">נוכחות כללית</span>
        <strong class="kpi-val">${an.overallRate}%</strong>
        <span class="kpi-sub">${an.totalArrived} הגעות מתוך ${an.totalChildren * an.totalDays}</span>
      </div>
      <div class="vac-kpi-card">
        <span class="kpi-label">ממוצע ילדים ביום</span>
        <strong class="kpi-val">${an.avgDailyArrived}</strong>
        <span class="kpi-sub">${an.trackedDays}/${an.totalDays} ימים מתועדים</span>
      </div>
      <div class="vac-kpi-card kpi-shahaf">
        <span class="kpi-label">שחף (ד׳–ו׳)</span>
        <strong class="kpi-val">${an.houseTotals.shahaf.rate}%</strong>
        <span class="kpi-sub">${an.houseTotals.shahaf.arrived} הגעות</span>
      </div>
      <div class="vac-kpi-card kpi-snunit">
        <span class="kpi-label">סנונית (א׳–ג׳)</span>
        <strong class="kpi-val">${an.houseTotals.snunit.rate}%</strong>
        <span class="kpi-sub">${an.houseTotals.snunit.arrived} הגעות</span>
      </div>
    `;

    // Daily Bar Chart
    const barsEl = $('vac-daily-bars');
    barsEl.innerHTML = an.byDay
      .map(
        (d) => `
      <div class="vac-day-bar-row">
        <div class="vac-day-bar-meta">
          <strong>יום ${escapeHtml(d.dayName)} (${escapeHtml(d.shortDate)})</strong>
          <span>${d.arrived}/${d.totalChildren} (${d.rate}%) • לא הגיעו: ${d.absent} • חופש: ${d.vacation}</span>
        </div>
        <div class="vac-bar-track">
          <div class="vac-bar-fill" style="width:${d.rate}%"></div>
        </div>
      </div>
    `
      )
      .join('');

    // Highlights card (never arrived + full attendance)
    const hlCard = $('vac-highlights-card');
    const hlBody = $('vac-highlights-body');
    const parts = [];
    if (an.neverArrived.length > 0) {
      parts.push(`
        <div class="vac-hl-block">
          <strong>לא הגיעו כלל בחופש (${an.neverArrived.length}):</strong>
          <div class="vac-hl-pills">${an.neverArrived.map((c) => `<span class="vac-hl-pill pill-red">${escapeHtml(c.name)}</span>`).join('')}</div>
        </div>
      `);
    }
    if (an.fullAttendance.length > 0) {
      parts.push(`
        <div class="vac-hl-block">
          <strong>נוכחות מלאה 100% (${an.fullAttendance.length}):</strong>
          <div class="vac-hl-pills">${an.fullAttendance.map((c) => `<span class="vac-hl-pill pill-green">${escapeHtml(c.name)}</span>`).join('')}</div>
        </div>
      `);
    }
    if (parts.length > 0) {
      hlBody.innerHTML = parts.join('');
      hlCard.classList.remove('hidden');
    } else {
      hlCard.classList.add('hidden');
    }

    // Per-child sorted table (most missed first)
    const sortedKids = [...an.perChild].sort(
      (a, b) => b.missedTotal - a.missedTotal || a.arrived - b.arrived || a.name.localeCompare(b.name, 'he')
    );
    $('vac-child-stats-list').innerHTML = sortedKids
      .map((c) => {
        const houseBadge = c.house === 'shahaf' ? 'שחף' : 'סנונית';
        return `
          <div class="vac-child-stat-row">
            <div class="vac-child-stat-main">
              <strong>${escapeHtml(c.name)}</strong>
              <span class="house-mini-pill house-${c.house}">${houseBadge}</span>
            </div>
            <div class="vac-child-stat-nums">
              <span class="stat-pill-ok">✓ ${c.arrived}/${c.totalDays}</span>
              ${c.absent > 0 ? `<span class="stat-pill-bad">לא הגיע: ${c.absent}</span>` : ''}
              ${c.vacation > 0 ? `<span class="stat-pill-vac">חופש: ${c.vacation}</span>` : ''}
              <strong>${c.attendanceRate}%</strong>
            </div>
          </div>
        `;
      })
      .join('');
  }

  /* ==================== EVENT BINDINGS ==================== */
  function bindEvents() {
    // Quick jump to setup
    $('vac-go-setup-btn')?.addEventListener('click', () => {
      onRequestTabChange('vac-roster');
    });

    // House switch inside Vacation Attendance
    document.querySelectorAll('.vac-house-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        vacUi.selectedHouse = btn.dataset.vacHouse === 'snunit' ? 'snunit' : 'shahaf';
        vacUi.houseInitialized = true;
        renderAttendanceTab();
      });
    });

    // Staff strip jumps to roster tab
    $('vac-day-staff-strip')?.addEventListener('click', () => {
      onRequestTabChange('vac-roster');
    });

    // Stat filter chips
    document.querySelectorAll('.vac-stat-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const f = chip.dataset.vacFilter;
        vacUi.filter = vacUi.filter === f ? 'all' : f;
        renderAttendanceTab();
      });
    });

    // Search
    $('vac-search-input')?.addEventListener('input', (e) => {
      vacUi.search = e.target.value;
      renderAttendanceTab();
    });

    // Quick WhatsApp list of unmarked kids (09:45 call parents)
    $('vac-missing-bar-btn')?.addEventListener('click', () => {
      const cfg = store.state.vacationConfig;
      if (!cfg) return;
      const dateKey = resolveActiveDateKey(cfg, getTodayIsraelKey());
      const dayStatuses = store.state.vacationAttendanceByDate?.[dateKey] || {};
      const children = getHouseChildren(vacUi.selectedHouse);
      const pending = children.filter((c) => (dayStatuses[c.id]?.state || 'pending') === 'pending');
      if (pending.length === 0) {
        showToast('כל הילדים כבר סומנו!');
        return;
      }
      const houseLabel = vacUi.selectedHouse === 'shahaf' ? 'שחף (ד׳–ו׳)' : 'סנונית (א׳–ג׳)';
      const wd = getWeekdayUTC(dateKey);
      const lines = [
        `☀️ ${cfg.name || 'ימי חופש'} — ${houseLabel}`,
        `יום ${DAY_NAMES_HE[wd]} (${formatShortDateHe(dateKey)})`,
        `טרם הגיעו (${pending.length}) — ליצירת קשר עם ההורים:`,
        ...pending.map((c) => `• ${c.name}`),
      ];
      shareWhatsAppText(lines.join('\n'));
    });

    // Vacation child sheet quick notes
    const qRow = $('vac-quick-notes-row');
    if (qRow) {
      qRow.innerHTML = VACATION_QUICK_NOTES.map(
        (n) => `<button type="button" class="quick-note-chip">${escapeHtml(n)}</button>`
      ).join('');
      qRow.addEventListener('click', (e) => {
        const chip = e.target.closest('.quick-note-chip');
        if (!chip) return;
        const txt = chip.textContent;
        $('vac-sheet-note-input').value = txt;
        // Auto-extract HH:MM from quick note (e.g. "הולך הביתה ב-14:00")!
        const m = /(\d{2}:\d{2})/.exec(txt);
        if (m) $('vac-reminder-time').value = m[1];
      });
    }

    // Vacation child sheet status options — save immediately on tap (just like Bus Mode!)
    document.querySelectorAll('.vac-status-opt').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cfg = store.state.vacationConfig;
        if (!vacUi.activeChildId || !cfg?.id) return;
        const nextState = btn.dataset.vacState || 'pending';
        vacUi.draftChildState = nextState;
        document.querySelectorAll('.vac-status-opt').forEach((b) => {
          b.classList.toggle('selected', b.dataset.vacState === nextState);
        });

        const seat = store.state.seats[vacUi.activeChildId];
        const note = $('vac-sheet-note-input').value.trim();
        const reminderTime = $('vac-reminder-time').value.trim();
        try {
          await store.setVacationAttendance(
            vacUi.selectedDateKey,
            cfg.id,
            vacUi.activeChildId,
            nextState,
            note,
            reminderTime
          );
          const stLabel = VACATION_STATES[nextState]?.label || '';
          const trig = reminderTime ? ` (תזכורת ${subtractMinutesHHMM(reminderTime, 10)})` : '';
          showToast(`${seat?.name || ''}: ${stLabel}${trig}`);
          closeVacChildSheet();
        } catch (err) {
          console.error('Vacation status save failed:', err);
          showToast(`שגיאה בשמירת הנוכחות (${err?.code || 'בדוק חיבור'})`);
        }
      });
    });

    $('vac-clear-time-btn')?.addEventListener('click', () => {
      $('vac-reminder-time').value = '';
    });

    $('vac-save-note-btn')?.addEventListener('click', async () => {
      const cfg = store.state.vacationConfig;
      if (!vacUi.activeChildId || !cfg?.id) return;
      const seat = store.state.seats[vacUi.activeChildId];
      const note = $('vac-sheet-note-input').value.trim();
      const reminderTime = $('vac-reminder-time').value.trim();
      try {
        await store.setVacationAttendance(
          vacUi.selectedDateKey,
          cfg.id,
          vacUi.activeChildId,
          vacUi.draftChildState,
          note,
          reminderTime
        );
        const trig = reminderTime ? ` (תזכורת ב-${subtractMinutesHHMM(reminderTime, 10)})` : '';
        showToast(`${seat?.name || ''}: נשמר${trig}`);
        closeVacChildSheet();
      } catch (err) {
        console.error('Vacation note save failed:', err);
        showToast(`שגיאה בשמירת הנוכחות (${err?.code || 'בדוק חיבור'})`);
      }
    });

    $('close-vac-child-sheet')?.addEventListener('click', closeVacChildSheet);
    $('vac-child-sheet-backdrop')?.addEventListener('click', (e) => {
      if (e.target === $('vac-child-sheet-backdrop')) closeVacChildSheet();
    });

    // Vacation Setup Form (Admin & Leaders)
    $('vac-setup-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!store.state.user?.isLeaderOrAdmin) return;
      const name = $('vac-name-input').value.trim() || 'ימי חופש';
      const startDate = $('vac-start-input').value;
      const endDate = $('vac-end-input').value;
      const includeWeekend = Boolean($('vac-include-weekend')?.checked);
      if (!startDate || !endDate || startDate > endDate) {
        showToast('תאריך הסיום חייב להיות אחרי תאריך ההתחלה');
        return;
      }
      const dates = buildVacationDates(startDate, endDate, includeWeekend);
      if (dates.length === 0) {
        showToast('לא נמצאו ימי עבודה בטווח שנבחר');
        return;
      }
      const prevCfg = store.state.vacationConfig;
      const samePeriod =
        prevCfg?.active && prevCfg.startDate === startDate && prevCfg.endDate === endDate && prevCfg.id;
      const id = samePeriod ? prevCfg.id : `vac_${startDate}_${Date.now().toString(36).slice(-4)}`;
      try {
        await store.saveVacationConfig({ active: true, id, name, startDate, endDate, dates });
        vacUi.selectedDateKey = dates[0];
        autoCleanedRosterId = '';
        const detailsEl = $('vac-setup-details');
        if (detailsEl) detailsEl.open = false;
        showToast(`"${name}" הוגדר ל-${dates.length} ימים!`);
      } catch (err) {
        console.error(err);
        showToast('שגיאה בשמירת הגדרות החופש');
      }
    });

    $('vac-reset-btn')?.addEventListener('click', async () => {
      if (!store.state.user?.isAdmin) return;
      if (!confirm('למחוק את טבלת סידור העבודה והנתונים של החופש הנוכחי ולאפס לחופש הבא?')) return;
      try {
        await store.clearAllVacationData();
        vacUi.selectedDateKey = '';
        showToast('נתוני החופש נוקו ומחכים לחופש הבא');
      } catch (err) {
        console.error(err);
        showToast('שגיאה בניקוי נתוני החופש');
      }
    });

    // Vacation Roster Picker Sheet
    $('vac-roster-self-btn')?.addEventListener('click', () => {
      const draft = vacUi.editingRoster;
      if (!draft) return;
      const me = getCurrentUserRosterIdentity();
      if (!me.name || !me.email) return;
      const list = draft[draft.house];
      const idx = list.findIndex((p) => isSamePerson(p, me));
      if (idx >= 0) list.splice(idx, 1);
      else list.push({ name: me.name, email: me.email });
      renderVacRosterSheetContent();
    });

    $('vac-roster-save-btn')?.addEventListener('click', async () => {
      const draft = vacUi.editingRoster;
      if (!draft) return;
      try {
        await store.setVacationRosterDay(draft.vacationId, draft.dateKey, draft.shahaf, draft.snunit);
        showToast('סידור העבודה נשמר לכל הצוות');
        closeVacRosterSheet();
      } catch (err) {
        console.error(err);
        showToast('שגיאת שמירה — בדוק הרשאות');
      }
    });

    $('close-vac-roster-sheet')?.addEventListener('click', closeVacRosterSheet);
    $('vac-roster-sheet-backdrop')?.addEventListener('click', (e) => {
      if (e.target === $('vac-roster-sheet-backdrop')) closeVacRosterSheet();
    });

    // Daily Vacation Schedule Card & Sheet (Activities & Tasks)
    $('vac-plan-toggle-btn')?.addEventListener('click', () => {
      vacUi.planCollapsed = !vacUi.planCollapsed;
      renderAttendanceTab();
    });

    $('vac-plan-add-btn')?.addEventListener('click', () => {
      const cfg = store.state.vacationConfig;
      if (!cfg?.id) return;
      const dateKey = resolveActiveDateKey(cfg, getTodayIsraelKey());
      if (!dateKey) return;
      vacUi.planCollapsed = false;
      openVacPlanSheet(dateKey, null);
    });

    document.querySelectorAll('.vac-plan-type-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        vacUi.draftPlanType = btn.dataset.planType === 'task' ? 'task' : 'activity';
        updatePlanTypeButtons();
      });
    });

    $('vac-plan-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const draft = vacUi.editingPlanItem;
      if (!draft) return;
      const title = $('vac-plan-title-input').value.trim();
      if (!title) {
        showToast('נא להזין שם לפעילות או למשימה');
        return;
      }
      try {
        await store.upsertVacationPlanItem(draft.dateKey, draft.vacationId, {
          id: draft.id,
          type: vacUi.draftPlanType,
          time: $('vac-plan-time-input').value.trim(),
          title,
          house: $('vac-plan-house-select').value,
          assignee: $('vac-plan-assignee-input').value.trim(),
          details: $('vac-plan-details-input').value.trim(),
          done: draft.done,
        });
        showToast(draft.id ? 'הפריט עודכן בלו״ז' : 'נוסף ללו״ז היום!');
        closeVacPlanSheet();
      } catch (err) {
        console.error(err);
        showToast(err?.message || 'שגיאה בשמירת הפריט');
      }
    });

    $('vac-plan-delete-btn')?.addEventListener('click', async () => {
      const draft = vacUi.editingPlanItem;
      if (!draft?.id) return;
      try {
        await store.deleteVacationPlanItem(draft.dateKey, draft.vacationId, draft.id);
        showToast('הפריט הוסר מהלו״ז');
        closeVacPlanSheet();
      } catch (err) {
        console.error(err);
        showToast('שגיאה במחיקת הפריט');
      }
    });

    $('close-vac-plan-sheet')?.addEventListener('click', closeVacPlanSheet);
    $('vac-plan-sheet-backdrop')?.addEventListener('click', (e) => {
      if (e.target === $('vac-plan-sheet-backdrop')) closeVacPlanSheet();
    });

    // Roster Team View Tabs (All | Shahaf | Snunit)
    document.querySelectorAll('[data-vac-roster-house]').forEach((btn) => {
      btn.addEventListener('click', () => {
        vacUi.rosterHouseFilter = btn.dataset.vacRosterHouse || 'all';
        renderRosterTab();
      });
    });

    // Analytics House Tabs
    document.querySelectorAll('[data-vac-an-house]').forEach((btn) => {
      btn.addEventListener('click', () => {
        vacUi.analyticsHouse = btn.dataset.vacAnHouse;
        renderAnalyticsTab();
      });
    });

    // Email & WhatsApp Summary Export
    $('vac-email-summary-btn')?.addEventListener('click', () => {
      const cfg = store.state.vacationConfig;
      if (!cfg) return;
      const an = computeVacationAnalytics(
        store.state.seats,
        cfg.dates,
        store.state.vacationAttendanceByDate,
        'all'
      );
      const text = formatVacationSummaryText(cfg, an);
      const subject = encodeURIComponent(`סיכום נוכחות — ${cfg.name || 'ימי חופש'}`);
      const body = encodeURIComponent(text);
      window.location.href = `mailto:${ADMIN_EMAIL}?subject=${subject}&body=${body}`;
    });

    $('vac-wa-summary-btn')?.addEventListener('click', () => {
      const cfg = store.state.vacationConfig;
      if (!cfg) return;
      const an = computeVacationAnalytics(
        store.state.seats,
        cfg.dates,
        store.state.vacationAttendanceByDate,
        'all'
      );
      shareWhatsAppText(formatVacationSummaryText(cfg, an));
    });
  }

  return {
    bindEvents,
    renderAttendanceTab,
    renderRosterTab,
    renderAnalyticsTab,
  };
}
