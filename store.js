import { ADMIN_EMAIL, createDefaultSeats, getSeatHouse } from './data.js';
import {
  fcmVapidKey,
  firebaseConfig,
  isFirebaseConfigured,
  isPushConfigured,
} from './firebase-config.js';

const LOCAL_KEYS = {
  seats: 'bus_app_seats_v1',
  attendance: 'bus_app_attendance_v1',
  schedules: 'bus_app_schedules_v1',
  userPrefs: 'bus_app_user_prefs_v1',
  alerts: 'bus_app_alerts_v1',
  staff: 'bus_app_staff_v1',
  requests: 'bus_app_requests_v1',
  demoRole: 'bus_app_demo_role_v1',
};

export function normalizeEmail(email) {
  return (email || '').trim().toLowerCase();
}

export function isAdminEmail(email) {
  return normalizeEmail(email) === normalizeEmail(ADMIN_EMAIL);
}

/**
 * Attendance document key:
 * - Afternoon uses `YYYY-MM-DD` (backwards-compatible with existing data)
 * - Morning uses `YYYY-MM-DD_morning` (strictly separated from afternoon)
 */
export function getAttendanceKey(dateKey, shift = 'afternoon') {
  return shift === 'morning' ? `${dateKey}_morning` : dateKey;
}

/**
 * Unified data & auth store.
 * - Live mode: Firebase Auth (Google) + Cloud Firestore real-time listeners.
 * - Local mode: localStorage persistence with role toggle for instant preview before Firebase setup.
 */
export class BusStore {
  constructor() {
    this.mode = isFirebaseConfigured() ? 'firebase' : 'local';
    this.listeners = new Set();
    this.unsubscribers = [];
    this.attendanceUnsub = null;
    this.scheduleUnsub = null;
    this.busScheduleUnsub = null;
    this.staffCheckUnsub = null;

    this.fb = null; // Loaded Firebase modules when in firebase mode

    this.state = {
      ready: false,
      mode: this.mode,
      hasPendingSync: false,
      authStatus: 'loading', // 'loading' | 'signed_out' | 'pending_approval' | 'authorized'
      user: null, // { email, displayName, photoURL, isAdmin, isLeader, isLeaderOrAdmin }
      emailNotifications: true, // per-user email opt-in/opt-out (default true)
      pushNotifications: false, // per-user in-app phone Push opt-in/opt-out
      fcmTokens: [],
      alertRecipients: [], // Leader/Admin saved list of emails to notify automatically on absence
      alertRecipientsCustom: false,
      seats: createDefaultSeats(),
      currentDateKey: '',
      currentShift: 'afternoon',
      currentScheduleWeekId: '',
      busWeekId: '',
      attendanceByKey: {}, // { [attendanceKey]: { [seatId]: { state, note, updatedBy, updatedByEmail, updatedAt } } }
      schedulesByWeek: {}, // { [weekId]: { [cellKey]: { people: [{name, email}], cancelled: bool } } }
      absenceAlerts: [], // [{ id, seatId, childName, targetHouse, targetEmails, shift, dateKey, endDateKey, note, createdBy, createdByEmail, createdAt }]
      schedulePermissionError: false,
      approvedStaff: [], // [{ email, name, house, role, approved, addedAt }]
      accessRequests: [], // [{ email, name, photoURL, requestedAt }]
      authError: '',
    };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) {
      fn(this.state);
    }
  }

  async init(initialDateKey, initialShift, initialWeekId) {
    this.state.currentDateKey = initialDateKey;
    this.state.currentShift = initialShift;
    this.state.currentScheduleWeekId = initialWeekId;
    this.state.busWeekId = initialWeekId;
    if (this.mode === 'firebase') {
      await this.initFirebase();
    } else {
      this.initLocal();
    }
  }

  /* ==================== LOCAL / PREVIEW MODE ==================== */
  initLocal() {
    const savedSeats = this.readLocal(LOCAL_KEYS.seats);
    this.state.seats = savedSeats || createDefaultSeats();
    this.state.attendanceByKey = this.readLocal(LOCAL_KEYS.attendance) || {};
    this.state.schedulesByWeek = this.readLocal(LOCAL_KEYS.schedules) || {};
    this.state.absenceAlerts = this.readLocal(LOCAL_KEYS.alerts) || [];
    this.state.approvedStaff = this.readLocal(LOCAL_KEYS.staff) || [
      { email: 'gil@gmail.com', name: 'גיל', house: 'shahaf', role: 'staff', approved: true, addedAt: Date.now() },
      { email: 'sahar@gmail.com', name: 'סהר', house: 'snunit', role: 'leader', approved: true, addedAt: Date.now() },
      { email: 'shaked@gmail.com', name: 'שקד', house: 'both', role: 'staff', approved: true, addedAt: Date.now() },
    ];
    this.state.accessRequests = this.readLocal(LOCAL_KEYS.requests) || [];

    const role = localStorage.getItem(LOCAL_KEYS.demoRole) || 'admin';
    this.applyDemoRole(role);
    this.state.ready = true;
    this.state.authStatus = 'authorized';
    this.emit();
  }

  applyDemoRole(role) {
    const modeRole = role === 'staff' ? 'staff' : role === 'leader' ? 'leader' : 'admin';
    localStorage.setItem(LOCAL_KEYS.demoRole, modeRole);
    const findName = (em, fallback) =>
      this.state.approvedStaff.find((s) => normalizeEmail(s.email) === normalizeEmail(em))?.name ||
      fallback;

    if (modeRole === 'admin') {
      this.state.user = {
        email: ADMIN_EMAIL,
        displayName: findName(ADMIN_EMAIL, 'אדר'),
        photoURL: '',
        isAdmin: true,
        isLeader: false,
        isLeaderOrAdmin: true,
      };
    } else if (modeRole === 'leader') {
      this.state.user = {
        email: 'sahar@gmail.com',
        displayName: findName('sahar@gmail.com', 'סהר'),
        photoURL: '',
        isAdmin: false,
        isLeader: true,
        isLeaderOrAdmin: true,
      };
    } else {
      this.state.user = {
        email: 'gil@gmail.com',
        displayName: findName('gil@gmail.com', 'גיל'),
        photoURL: '',
        isAdmin: false,
        isLeader: false,
        isLeaderOrAdmin: false,
      };
    }
    const allPrefs = this.readLocal(LOCAL_KEYS.userPrefs) || {};
    const myPref = allPrefs[normalizeEmail(this.state.user.email)];
    this.state.emailNotifications = myPref ? myPref.emailNotifications !== false : true;
    this.state.pushNotifications = myPref ? Boolean(myPref.pushNotifications) : false;
    this.state.fcmTokens = Array.isArray(myPref?.fcmTokens) ? myPref.fcmTokens : [];
    this.state.alertRecipients = Array.isArray(myPref?.alertRecipients) ? myPref.alertRecipients : [];
    this.state.alertRecipientsCustom = Boolean(myPref?.alertRecipientsCustom);
    this.emit();
  }

  toggleDemoRole() {
    if (this.mode !== 'local') return;
    const next = this.state.user?.isAdmin
      ? 'leader'
      : this.state.user?.isLeader
        ? 'staff'
        : 'admin';
    this.applyDemoRole(next);
  }

  readLocal(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  writeLocal(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {
      // ignore quota errors
    }
  }

  /* ==================== FIREBASE LIVE MODE ==================== */
  async initFirebase() {
    try {
      const [appMod, authMod, fsMod] = await Promise.all([
        import('https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js'),
        import('https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js'),
      ]);

      const app = appMod.initializeApp(firebaseConfig);
      const auth = authMod.getAuth(app);
      const db = fsMod.getFirestore(app);

      this.fb = { app, auth, db, authMod, fsMod };

      let redirectAttempted = false;
      try {
        const ts = Number(sessionStorage.getItem('bus_auth_redirect_ts') || '0');
        if (ts && Date.now() - ts < 2 * 60 * 1000) {
          redirectAttempted = true;
        }
        sessionStorage.removeItem('bus_auth_redirect_ts');
      } catch {}

      try {
        const redirRes = await authMod.getRedirectResult(auth);
        if (redirRes?.user) {
          redirectAttempted = false;
        }
      } catch (err) {
        this.state.authError = this.formatAuthError(err);
        redirectAttempted = false;
      }

      authMod.onAuthStateChanged(auth, (fbUser) => {
        if (!fbUser && redirectAttempted && !this.state.authError) {
          redirectAttempted = false;
          this.state.authError =
            'הכניסה נחסמה בדרך חזרה מ-Google — חוסם פרסומות או חסימת עוגיות (כמו AdGuard / Brave / Samsung) מונעים השלמת התחברות. יש להחריג את האתר בחוסם הפרסומות או לפתוח ב-Chrome / Safari רגיל.';
        }
        this.handleFirebaseAuthChange(fbUser);
      });
    } catch (err) {
      console.error('Firebase initialization failed (possibly blocked by ad-blocker):', err);
      this.state.ready = true;
      this.state.authStatus = 'signed_out';
      this.state.authError =
        'לא ניתן להתחבר לשרת Google/Firebase — נראה שחוסם פרסומות או סינון רשת חוסמים את הכניסה. יש להחריג את האתר בחוסם הפרסומות או לפתוח ב-Chrome / Safari ולרענן.';
      this.emit();
    }
  }

  async signInWithGoogle() {
    if (this.mode !== 'firebase') return;
    if (!this.fb) {
      this.state.authError =
        'שירות ההתחברות של Google נחסם בטעינה — יש לכבות את חוסם הפרסומות לאתר הזה ולרענן את הדף.';
      this.emit();
      return;
    }
    const { auth, authMod } = this.fb;
    const provider = new authMod.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    this.state.authError = '';
    this.emit();

    let settled = false;
    const watchdog = setTimeout(() => {
      if (!settled && this.state.authStatus === 'signed_out' && !this.state.authError) {
        this.state.authError =
          'חלון הכניסה של Google לא נפתח או נחסם — ייתכן שחוסם פרסומות/חלונות קופצים חוסם אותו. כבה את חוסם הפרסומות לאתר זה או לחץ על ״כניסה ישירה (ללא חלון קופץ)״ למטה.';
        this.emit();
      }
    }, 6000);

    try {
      await authMod.signInWithPopup(auth, provider);
      settled = true;
      clearTimeout(watchdog);
    } catch (err) {
      settled = true;
      clearTimeout(watchdog);
      if (err?.code === 'auth/popup-blocked' || err?.code === 'auth/cancelled-popup-request') {
        this.state.authError = 'חלון הכניסה נחסם ע״י הדפדפן או חוסם הפרסומות — מעביר לכניסה ישירה...';
        this.emit();
        await this.signInWithGoogleRedirect();
      } else {
        this.state.authError = this.formatAuthError(err);
        this.emit();
      }
    }
  }

  async signInWithGoogleRedirect() {
    if (this.mode !== 'firebase' || !this.fb) {
      this.state.authError =
        'שירות ההתחברות של Google נחסם — יש להחריג את האתר בחוסם הפרסומות ולרענן.';
      this.emit();
      return;
    }
    const { auth, authMod } = this.fb;
    const provider = new authMod.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      try {
        sessionStorage.setItem('bus_auth_redirect_ts', String(Date.now()));
      } catch {}
      await authMod.signInWithRedirect(auth, provider);
    } catch (err) {
      this.state.authError = this.formatAuthError(err);
      this.emit();
    }
  }

  async signOut() {
    if (this.mode !== 'firebase' || !this.fb) return;
    this.clearDataListeners();
    if (this.staffCheckUnsub) {
      this.staffCheckUnsub();
      this.staffCheckUnsub = null;
    }
    await this.fb.authMod.signOut(this.fb.auth);
  }

  formatAuthError(err) {
    const code = err?.code || '';
    if (code === 'auth/unauthorized-domain') {
      return 'הדומיין עדיין לא מאושר ב-Firebase. הוסף אותו ב-Authentication → Settings → Authorized domains.';
    }
    if (code === 'auth/popup-closed-by-user') {
      return 'חלון הכניסה נסגר או נחסם ע״י חוסם פרסומות לפני סיום ההתחברות. החרג את האתר בחוסם הפרסומות או נסה ״כניסה ישירה (ללא חלון קופץ)״.';
    }
    if (
      code === 'auth/network-request-failed' ||
      code === 'auth/internal-error' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      return 'הכניסה ל-Google נחסמה — ייתכן שחוסם פרסומות (כמו AdGuard / Brave / Samsung) או חסימת עוגיות מפריעים. החרג את האתר בחוסם הפרסומות או פתח ב-Chrome / Safari.';
    }
    return `שגיאת התחברות ל-Google (${code || 'חסום'}). אם מופעל חוסם פרסומות — החרג את האתר ונסה שוב.`;
  }

  async handleFirebaseAuthChange(fbUser) {
    this.clearDataListeners();
    if (this.staffCheckUnsub) {
      this.staffCheckUnsub();
      this.staffCheckUnsub = null;
    }

    if (!fbUser || !fbUser.email) {
      this.state.user = null;
      this.state.authStatus = 'signed_out';
      this.state.ready = true;
      this.emit();
      return;
    }

    this.state.authError = '';

    const email = normalizeEmail(fbUser.email);
    const admin = isAdminEmail(email);
    this.state.user = {
      email,
      displayName: fbUser.displayName || email.split('@')[0],
      photoURL: fbUser.photoURL || '',
      isAdmin: admin,
      isLeader: false,
      isLeaderOrAdmin: admin,
    };

    if (admin) {
      this.state.authStatus = 'authorized';
      this.state.ready = true;
      this.emit();
      await this.startAuthorizedListeners(true);
      return;
    }

    // Non-admin: listen in real time to their own approval doc in staff/{email}
    const { db, fsMod } = this.fb;
    const staffRef = fsMod.doc(db, 'staff', email);

    this.staffCheckUnsub = fsMod.onSnapshot(
      staffRef,
      async (snap) => {
        const data = snap.exists() ? snap.data() : null;
        const isApproved = Boolean(data?.approved === true);
        if (isApproved) {
          const leader = data?.role === 'leader';
          if (this.state.user) {
            this.state.user = {
              ...this.state.user,
              displayName: data?.name || this.state.user.displayName,
              isLeader: leader,
              isLeaderOrAdmin: leader,
            };
          }
          if (this.state.authStatus !== 'authorized') {
            this.state.authStatus = 'authorized';
            this.state.ready = true;
            this.emit();
            await this.startAuthorizedListeners(false);
          } else {
            this.emit();
          }
        } else {
          this.clearDataListeners();
          this.state.authStatus = 'pending_approval';
          this.state.ready = true;
          this.emit();
          try {
            const reqRef = fsMod.doc(db, 'accessRequests', email);
            await fsMod.setDoc(
              reqRef,
              {
                email,
                name: this.state.user.displayName,
                photoURL: this.state.user.photoURL,
                requestedAt: Date.now(),
              },
              { merge: true }
            );
          } catch (e) {
            console.warn('Could not submit access request:', e);
          }
        }
      },
      (err) => {
        console.error('Staff approval check error:', err);
        this.state.authStatus = 'pending_approval';
        this.state.ready = true;
        this.emit();
      }
    );
  }

  async startAuthorizedListeners(isAdmin) {
    this.clearDataListeners();
    const { db, fsMod } = this.fb;

    // 1. Bus layout & weekly clubs schedule
    const layoutRef = fsMod.doc(db, 'config', 'busLayout');
    if (isAdmin) {
      try {
        const existing = await fsMod.getDoc(layoutRef);
        if (!existing.exists()) {
          await this.seedBusLayoutInBatches(layoutRef, createDefaultSeats());
        }
      } catch (err) {
        console.error('Could not seed default bus layout:', err);
      }
    }

    const unsubLayout = fsMod.onSnapshot(layoutRef, (snap) => {
      if (snap.exists() && snap.data()?.seats) {
        this.state.seats = snap.data().seats;
        this.emit();
      }
    });
    this.unsubscribers.push(unsubLayout);

    // 2. Daily attendance listener (date + shift)
    this.subscribeAttendance(this.state.currentDateKey, this.state.currentShift);

    // 3. Weekly escort schedule listeners (selected schedule week + active bus date's week)
    this.subscribeScheduleWeek(this.state.currentScheduleWeekId);
    this.subscribeBusWeek(this.state.busWeekId);

    // 3b. Personal email & phone push notification preferences
    const myEmail = normalizeEmail(this.state.user?.email);
    if (myEmail) {
      const prefsRef = fsMod.doc(db, 'userPrefs', myEmail);
      const unsubPrefs = fsMod.onSnapshot(
        prefsRef,
        (snap) => {
          const data = snap.exists() ? snap.data() : null;
          this.state.emailNotifications = data ? data.emailNotifications !== false : true;
          this.state.pushNotifications = data ? Boolean(data.pushNotifications) : false;
          this.state.fcmTokens = Array.isArray(data?.fcmTokens) ? data.fcmTokens : [];
          this.state.alertRecipients = Array.isArray(data?.alertRecipients) ? data.alertRecipients : [];
          this.state.alertRecipientsCustom = Boolean(data?.alertRecipientsCustom);
          this.emit();
        },
        () => {}
      );
      this.unsubscribers.push(unsubPrefs);
    }

    // 4. Approved staff list (readable by all approved staff for the roster picker)
    const unsubStaff = fsMod.onSnapshot(
      fsMod.collection(db, 'staff'),
      (snap) => {
        const list = [];
        snap.forEach((docSnap) => {
          const data = docSnap.data();
          if (data?.approved) {
            list.push({ email: docSnap.id, ...data });
          }
        });
        list.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, 'he'));
        this.state.approvedStaff = list;
        const myEmailNow = normalizeEmail(this.state.user?.email);
        const myRec = list.find((s) => normalizeEmail(s.email) === myEmailNow);
        if (myRec?.name && this.state.user) {
          this.state.user = { ...this.state.user, displayName: myRec.name };
        }
        this.emit();
      },
      (err) => {
        // Non-fatal if older firestore.rules hasn't been republished yet for non-admins
        console.warn('Staff list read skipped:', err?.code || err);
      }
    );
    this.unsubscribers.push(unsubStaff);

    // 5. Admin-only pending access requests listener
    if (isAdmin) {
      const unsubReq = fsMod.onSnapshot(fsMod.collection(db, 'accessRequests'), (snap) => {
        const reqs = [];
        snap.forEach((docSnap) => {
          reqs.push({ email: docSnap.id, ...docSnap.data() });
        });
        reqs.sort((a, b) => (b.requestedAt || 0) - (a.requestedAt || 0));
        this.state.accessRequests = reqs;
        this.emit();
      });
      this.unsubscribers.push(unsubReq);
    }

    // 6. Real-time house-targeted absence alerts listener
    const alertsQuery = fsMod.query(
      fsMod.collection(db, 'absenceAlerts'),
      fsMod.orderBy('createdAt', 'desc'),
      fsMod.limit(15)
    );
    const unsubAlerts = fsMod.onSnapshot(
      alertsQuery,
      (snap) => {
        const alerts = [];
        snap.forEach((docSnap) => {
          alerts.push({ id: docSnap.id, ...docSnap.data() });
        });
        this.state.absenceAlerts = alerts;
        this.emit();
      },
      (err) => {
        console.warn('Absence alerts listener warning:', err?.code || err);
      }
    );
    this.unsubscribers.push(unsubAlerts);
  }

  subscribeAttendance(dateKey, shift = 'afternoon') {
    this.state.currentDateKey = dateKey;
    this.state.currentShift = shift;
    const attKey = getAttendanceKey(dateKey, shift);

    if (this.mode !== 'firebase' || !this.fb || this.state.authStatus !== 'authorized') {
      this.emit();
      return;
    }

    if (this.attendanceUnsub) {
      this.attendanceUnsub();
      this.attendanceUnsub = null;
    }

    const { db, fsMod } = this.fb;
    const attRef = fsMod.doc(db, 'attendance', attKey);
    this.attendanceUnsub = fsMod.onSnapshot(
      attRef,
      { includeMetadataChanges: true },
      (snap) => {
        this.state.attendanceByKey[attKey] = snap.exists() ? snap.data()?.statuses || {} : {};
        this.state.hasPendingSync = Boolean(snap.metadata?.hasPendingWrites);
        this.emit();
      }
    );
  }

  subscribeScheduleWeek(weekId) {
    this.state.currentScheduleWeekId = weekId;
    if (this.mode !== 'firebase' || !this.fb || this.state.authStatus !== 'authorized') {
      this.emit();
      return;
    }

    if (this.scheduleUnsub) {
      this.scheduleUnsub();
      this.scheduleUnsub = null;
    }

    const { db, fsMod } = this.fb;
    const ref = fsMod.doc(db, 'schedules', weekId);
    this.scheduleUnsub = fsMod.onSnapshot(
      ref,
      (snap) => {
        this.state.schedulePermissionError = false;
        this.state.schedulesByWeek[weekId] = snap.exists() ? snap.data()?.cells || {} : {};
        this.emit();
      },
      (err) => {
        if (err?.code === 'permission-denied') {
          this.state.schedulePermissionError = true;
          this.emit();
        }
      }
    );
  }

  subscribeBusWeek(weekId) {
    this.state.busWeekId = weekId;
    if (this.mode !== 'firebase' || !this.fb || this.state.authStatus !== 'authorized') {
      return;
    }
    if (this.busScheduleUnsub) {
      this.busScheduleUnsub();
      this.busScheduleUnsub = null;
    }
    if (weekId === this.state.currentScheduleWeekId) return;

    const { db, fsMod } = this.fb;
    const ref = fsMod.doc(db, 'schedules', weekId);
    this.busScheduleUnsub = fsMod.onSnapshot(
      ref,
      (snap) => {
        this.state.schedulesByWeek[weekId] = snap.exists() ? snap.data()?.cells || {} : {};
        this.emit();
      },
      () => {}
    );
  }

  clearDataListeners() {
    for (const unsub of this.unsubscribers) {
      try {
        unsub();
      } catch {}
    }
    this.unsubscribers = [];
    for (const key of ['attendanceUnsub', 'scheduleUnsub', 'busScheduleUnsub']) {
      if (this[key]) {
        try {
          this[key]();
        } catch {}
        this[key] = null;
      }
    }
  }

  /* ==================== WRITE OPERATIONS ==================== */
  async setSeatAttendance(dateKey, shift, seatId, nextState, note = '') {
    if ((nextState === 'absent' || nextState === 'club') && !this.state.user?.isLeaderOrAdmin) {
      throw new Error('רק מנהל או מוביל יכולים לסמן ״לא מגיע״ או ״חוג״');
    }
    const attKey = getAttendanceKey(dateKey, shift);
    const entry = {
      state: nextState, // 'arrived' | 'absent' | 'club' | 'pending'
      note: (note || '').trim(),
      updatedBy: this.state.user?.displayName || 'צוות',
      updatedByEmail: this.state.user?.email || '',
      updatedAt: Date.now(),
    };

    if (!this.state.attendanceByKey[attKey]) {
      this.state.attendanceByKey[attKey] = {};
    }
    this.state.attendanceByKey[attKey][seatId] = entry;
    this.emit();

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      const attRef = fsMod.doc(db, 'attendance', attKey);
      await fsMod.setDoc(
        attRef,
        {
          dateKey,
          shift,
          statuses: { [seatId]: entry },
          updatedAt: Date.now(),
        },
        { merge: true }
      );
    } else {
      this.writeLocal(LOCAL_KEYS.attendance, this.state.attendanceByKey);
    }
  }

  async clearDayAttendance(dateKey, shift) {
    if (!this.state.user?.isLeaderOrAdmin) {
      throw new Error('רק מנהל או מוביל יכולים לנקות סימוני יום');
    }
    const attKey = getAttendanceKey(dateKey, shift);
    this.state.attendanceByKey[attKey] = {};
    this.emit();

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      const attRef = fsMod.doc(db, 'attendance', attKey);
      await fsMod.setDoc(attRef, { dateKey, shift, statuses: {}, updatedAt: Date.now() });
    } else {
      this.writeLocal(LOCAL_KEYS.attendance, this.state.attendanceByKey);
    }
  }

  async setScheduleCell(weekId, cellKey, people, cancelled = false) {
    const cleanPeople = (people || [])
      .map((p) => ({
        name: (p?.name || '').trim(),
        email: normalizeEmail(p?.email || ''),
      }))
      .filter((p) => p.name);

    const cellData = {
      people: cancelled ? [] : cleanPeople,
      cancelled: Boolean(cancelled),
      updatedAt: Date.now(),
      updatedBy: this.state.user?.displayName || this.state.user?.email || '',
      updatedByEmail: this.state.user?.email || '',
    };

    if (!this.state.schedulesByWeek[weekId]) {
      this.state.schedulesByWeek[weekId] = {};
    }
    this.state.schedulesByWeek[weekId][cellKey] = cellData;
    this.emit();

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      const ref = fsMod.doc(db, 'schedules', weekId);
      await fsMod.setDoc(
        ref,
        {
          weekId,
          cells: { [cellKey]: cellData },
          updatedAt: Date.now(),
        },
        { merge: true }
      );
    } else {
      this.writeLocal(LOCAL_KEYS.schedules, this.state.schedulesByWeek);
    }
  }

  async saveUserPrefsDoc(email, patch) {
    const clean = normalizeEmail(email);
    if (!clean) return;

    const rawRecipients =
      patch.alertRecipients !== undefined ? patch.alertRecipients : this.state.alertRecipients || [];
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const cleanRecipients = Array.from(
      new Set(
        (Array.isArray(rawRecipients) ? rawRecipients : [])
          .map((e) => normalizeEmail(e))
          .filter((e) => e.length >= 3 && e.length <= 320 && emailRe.test(e) && e !== clean)
      )
    ).slice(0, 15);

    const payload = {
      email: clean,
      emailNotifications:
        patch.emailNotifications !== undefined
          ? Boolean(patch.emailNotifications)
          : this.state.emailNotifications !== false,
      pushNotifications:
        patch.pushNotifications !== undefined
          ? Boolean(patch.pushNotifications)
          : Boolean(this.state.pushNotifications),
      fcmTokens: Array.isArray(patch.fcmTokens)
        ? patch.fcmTokens.slice(-5)
        : (this.state.fcmTokens || []).slice(-5),
      alertRecipients: cleanRecipients,
      alertRecipientsCustom:
        patch.alertRecipientsCustom !== undefined
          ? Boolean(patch.alertRecipientsCustom)
          : Boolean(this.state.alertRecipientsCustom),
      updatedAt: Date.now(),
    };

    this.state.emailNotifications = payload.emailNotifications;
    this.state.pushNotifications = payload.pushNotifications;
    this.state.fcmTokens = payload.fcmTokens;
    this.state.alertRecipients = payload.alertRecipients;
    this.state.alertRecipientsCustom = payload.alertRecipientsCustom;
    this.emit();

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      await fsMod.setDoc(fsMod.doc(db, 'userPrefs', clean), payload);
    } else {
      const allPrefs = this.readLocal(LOCAL_KEYS.userPrefs) || {};
      allPrefs[clean] = payload;
      this.writeLocal(LOCAL_KEYS.userPrefs, allPrefs);
    }
  }

  async setAlertRecipients(emails) {
    const email = normalizeEmail(this.state.user?.email);
    if (!email || !this.state.user?.isLeaderOrAdmin) return;
    await this.saveUserPrefsDoc(email, {
      alertRecipients: Array.isArray(emails) ? emails : [],
      alertRecipientsCustom: true,
    });
  }

  async setEmailNotifications(enabled) {
    const email = normalizeEmail(this.state.user?.email);
    if (!email) return;
    await this.saveUserPrefsDoc(email, { emailNotifications: Boolean(enabled) });
  }

  async setPushNotifications(enabled) {
    const email = normalizeEmail(this.state.user?.email);
    if (!email) return { ok: false, reason: 'no_user' };

    if (!enabled) {
      await this.saveUserPrefsDoc(email, { pushNotifications: false, fcmTokens: [] });
      return { ok: true, enabled: false };
    }

    if (typeof window === 'undefined' || !('Notification' in window)) {
      return { ok: false, reason: 'unsupported' };
    }

    const permission =
      Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();

    if (permission !== 'granted') {
      return { ok: false, reason: 'denied' };
    }

    let nextTokens = [...(this.state.fcmTokens || [])];
    let tokenRegistered = false;
    let fcmError = '';

    if (this.mode === 'firebase' && this.fb && isPushConfigured() && 'serviceWorker' in navigator) {
      try {
        const msgMod = await import(
          'https://www.gstatic.com/firebasejs/11.6.0/firebase-messaging.js'
        );
        const supported = await msgMod.isSupported();
        if (!supported) {
          return { ok: false, reason: 'unsupported' };
        }
        const messaging = msgMod.getMessaging(this.fb.app);
        const reg = await navigator.serviceWorker.ready;
        const token = await msgMod.getToken(messaging, {
          vapidKey: fcmVapidKey,
          serviceWorkerRegistration: reg,
        });
        if (token && !nextTokens.includes(token)) {
          nextTokens = [...nextTokens, token].slice(-5);
        }
        tokenRegistered = Boolean(token);
      } catch (err) {
        console.warn('FCM token registration failed (possibly blocked by ad-blocker):', err);
        fcmError = err?.message || err?.code || '';
      }

      if (!tokenRegistered) {
        return { ok: false, reason: 'blocked_or_failed', detail: fcmError };
      }
    }

    await this.saveUserPrefsDoc(email, {
      pushNotifications: true,
      fcmTokens: nextTokens,
    });
    return {
      ok: true,
      enabled: true,
      tokenRegistered,
      needsVapidKey: this.mode === 'firebase' && !isPushConfigured(),
    };
  }

  async setSeatAbsenceRange(seatId, dateKeys, shifts, note = '') {
    if (!this.state.user?.isLeaderOrAdmin) {
      throw new Error('רק מנהל או מוביל יכולים לסמן היעדרות למספר ימים');
    }
    const cleanDates = (dateKeys || []).slice(0, 30);
    const cleanShifts = shifts?.length ? shifts : ['morning', 'afternoon'];
    for (const dateKey of cleanDates) {
      for (const shift of cleanShifts) {
        await this.setSeatAttendance(dateKey, shift, seatId, 'absent', note || 'נעדר (טווח תאריכים)');
      }
    }
    return cleanDates.length;
  }

  async createAbsenceAlert({
    seatId,
    childName,
    targetHouse,
    targetEmails = [],
    shift,
    dateKey,
    endDateKey = '',
    note = '',
  }) {
    if (!this.state.user?.isLeaderOrAdmin) return null;
    const cleanHouse = ['snunit', 'shahaf', 'all'].includes(targetHouse) ? targetHouse : 'all';
    const cleanShift = ['morning', 'afternoon', 'both'].includes(shift) ? shift : 'afternoon';
    const myEmail = normalizeEmail(this.state.user?.email || '');
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const cleanTargets = Array.from(
      new Set(
        (Array.isArray(targetEmails) ? targetEmails : [])
          .map((e) => normalizeEmail(e))
          .filter((e) => e.length >= 3 && e.length <= 320 && emailRe.test(e) && e !== myEmail)
      )
    ).slice(0, 15);

    const payload = {
      seatId: String(seatId || ''),
      childName: String(childName || '').trim().slice(0, 100),
      targetHouse: cleanHouse,
      targetEmails: cleanTargets,
      shift: cleanShift,
      dateKey: String(dateKey || ''),
      endDateKey: String(endDateKey || ''),
      note: String(note || '').trim().slice(0, 300),
      createdBy: String(this.state.user?.displayName || 'מנהל').trim().slice(0, 100),
      createdByEmail: myEmail,
      createdAt: Date.now(),
    };
    if (!payload.seatId || !payload.childName || !payload.dateKey) return null;

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      const docRef = await fsMod.addDoc(fsMod.collection(db, 'absenceAlerts'), payload);
      return { id: docRef.id, ...payload };
    } else {
      const alertObj = { id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, ...payload };
      this.state.absenceAlerts = [alertObj, ...(this.state.absenceAlerts || [])].slice(0, 15);
      this.writeLocal(LOCAL_KEYS.alerts, this.state.absenceAlerts);
      this.emit();
      return alertObj;
    }
  }

  async seedBusLayoutInBatches(layoutRef, seatsMap) {
    if (!this.state.user?.isAdmin || this.mode !== 'firebase' || !this.fb) return;
    const { fsMod } = this.fb;
    await fsMod.setDoc(layoutRef, {
      seats: {},
      updatedAt: Date.now(),
      updatedBy: this.state.user.email,
    });
    const entries = Object.entries(seatsMap || {});
    for (let i = 0; i < entries.length; i += 2) {
      const updatePayload = {
        updatedAt: Date.now(),
        updatedBy: this.state.user.email,
      };
      for (const [id, seatObj] of entries.slice(i, i + 2)) {
        updatePayload[`seats.${id}`] = this.buildCleanSeat(id, seatObj, {});
      }
      await fsMod.updateDoc(layoutRef, updatePayload);
    }
  }

  buildCleanSeat(seatId, baseSeat, patch) {
    const type = patch.type ?? baseSeat.type ?? 'empty';
    const rawClubDays = patch.clubDays ?? baseSeat.clubDays ?? [];
    const clubDays =
      type === 'child' && Array.isArray(rawClubDays)
        ? Array.from(new Set(rawClubDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 4))).sort()
        : [];
    const rawHouse = patch.house !== undefined ? patch.house : getSeatHouse(baseSeat);
    const house = type === 'child' && (rawHouse === 'snunit' || rawHouse === 'shahaf') ? rawHouse : '';
    return {
      id: seatId,
      row: Number(baseSeat.row),
      col: String(baseSeat.col),
      name: type === 'empty' ? '' : String((patch.name ?? baseSeat.name ?? '')).trim().slice(0, 100),
      type,
      house,
      clubDays,
    };
  }

  async saveSeatPatchMap(seatPatches) {
    if (!this.state.user?.isLeaderOrAdmin) {
      throw new Error('רק מנהל או מוביל יכולים לערוך מקומות ישיבה');
    }
    const nextSeats = { ...this.state.seats, ...seatPatches };
    this.state.seats = nextSeats;
    this.emit();

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      const layoutRef = fsMod.doc(db, 'config', 'busLayout');
      const updatePayload = {
        updatedAt: Date.now(),
        updatedBy: this.state.user.email,
      };
      for (const [id, seatObj] of Object.entries(seatPatches)) {
        updatePayload[`seats.${id}`] = seatObj;
      }
      try {
        await fsMod.updateDoc(layoutRef, updatePayload);
      } catch (err) {
        if (err?.code === 'not-found' && this.state.user?.isAdmin) {
          await this.seedBusLayoutInBatches(layoutRef, nextSeats);
        } else {
          throw err;
        }
      }
    } else {
      this.writeLocal(LOCAL_KEYS.seats, nextSeats);
    }
  }

  async updateSeat(seatId, patch) {
    const base = this.state.seats[seatId];
    if (!base) return;
    const clean = this.buildCleanSeat(seatId, base, patch);
    await this.saveSeatPatchMap({ [seatId]: clean });
  }

  async swapSeats(seatIdA, seatIdB) {
    if (seatIdA === seatIdB) return;
    const a = this.state.seats[seatIdA];
    const b = this.state.seats[seatIdB];
    if (!a || !b) return;

    const nextA = this.buildCleanSeat(seatIdA, a, {
      name: b.name,
      type: b.type,
      house: b.type === 'child' ? getSeatHouse(b) : '',
      clubDays: [...(b.clubDays || [])],
    });
    const nextB = this.buildCleanSeat(seatIdB, b, {
      name: a.name,
      type: a.type,
      house: a.type === 'child' ? getSeatHouse(a) : '',
      clubDays: [...(a.clubDays || [])],
    });
    await this.saveSeatPatchMap({ [seatIdA]: nextA, [seatIdB]: nextB });
  }

  async approveStaff(email, name = '', house = 'both', role = 'staff') {
    if (!this.state.user?.isAdmin) return;
    const clean = normalizeEmail(email);
    if (!clean || isAdminEmail(clean)) return;

    const validHouse = ['snunit', 'shahaf', 'both'].includes(house) ? house : 'both';
    const validRole = role === 'leader' ? 'leader' : 'staff';
    const entry = {
      email: clean,
      name: (name || '').trim() || clean.split('@')[0],
      house: validHouse,
      role: validRole,
      approved: true,
      addedAt: Date.now(),
      addedBy: this.state.user.email,
    };

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      await fsMod.setDoc(fsMod.doc(db, 'staff', clean), entry);
      try {
        await fsMod.deleteDoc(fsMod.doc(db, 'accessRequests', clean));
      } catch {}
    } else {
      this.state.approvedStaff = [
        ...this.state.approvedStaff.filter((s) => s.email !== clean),
        entry,
      ];
      this.state.accessRequests = this.state.accessRequests.filter((r) => r.email !== clean);
      this.writeLocal(LOCAL_KEYS.staff, this.state.approvedStaff);
      this.writeLocal(LOCAL_KEYS.requests, this.state.accessRequests);
      this.emit();
    }
  }

  async updateStaffName(email, newName) {
    const clean = normalizeEmail(email);
    const trimmed = (newName || '').trim();
    const myEmail = normalizeEmail(this.state.user?.email);
    const isAdmin = Boolean(this.state.user?.isAdmin);
    const isSelf = Boolean(clean && clean === myEmail);

    if (!clean || !trimmed) return;
    if (!isAdmin && !isSelf) {
      throw new Error('רק מנהל יכול לערוך שמות של אחרים; כל אחד יכול לערוך רק את שמו');
    }

    const existing = this.state.approvedStaff.find((s) => normalizeEmail(s.email) === clean);
    const defaultHouse = isAdminEmail(clean) ? 'shahaf' : 'both';
    const entry = {
      email: clean,
      name: trimmed,
      house: ['snunit', 'shahaf', 'both'].includes(existing?.house) ? existing.house : defaultHouse,
      role: existing?.role === 'leader' ? 'leader' : 'staff',
      approved: true,
      addedAt: existing?.addedAt || Date.now(),
      addedBy: existing?.addedBy || this.state.user.email,
    };

    if (isSelf && this.state.user) {
      this.state.user = { ...this.state.user, displayName: trimmed };
    }

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      const staffDocRef = fsMod.doc(db, 'staff', clean);
      if (isAdmin) {
        await fsMod.setDoc(staffDocRef, entry);
      } else {
        // Non-admin self-rename touches ONLY `name` to match strict Firestore self-update rule
        await fsMod.updateDoc(staffDocRef, { name: trimmed });
      }
      this.emit();
    } else {
      this.state.approvedStaff = [
        ...this.state.approvedStaff.filter((s) => normalizeEmail(s.email) !== clean),
        entry,
      ];
      this.writeLocal(LOCAL_KEYS.staff, this.state.approvedStaff);
      this.emit();
    }
  }

  async updateStaffHouse(email, nextHouse) {
    if (!this.state.user?.isAdmin) return;
    const clean = normalizeEmail(email);
    const validHouse = ['snunit', 'shahaf', 'both'].includes(nextHouse) ? nextHouse : 'both';
    if (!clean) return;

    const existing = this.state.approvedStaff.find((s) => normalizeEmail(s.email) === clean);
    const fallbackName = isAdminEmail(clean)
      ? this.state.user?.displayName || 'אדר'
      : clean.split('@')[0];
    const entry = {
      email: clean,
      name: existing?.name || fallbackName,
      house: validHouse,
      role: existing?.role === 'leader' ? 'leader' : 'staff',
      approved: true,
      addedAt: existing?.addedAt || Date.now(),
      addedBy: existing?.addedBy || this.state.user.email,
    };

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      await fsMod.setDoc(fsMod.doc(db, 'staff', clean), entry);
    } else {
      this.state.approvedStaff = [
        ...this.state.approvedStaff.filter((s) => normalizeEmail(s.email) !== clean),
        entry,
      ];
      this.writeLocal(LOCAL_KEYS.staff, this.state.approvedStaff);
      this.emit();
    }
  }

  async updateStaffRole(email, nextRole) {
    if (!this.state.user?.isAdmin) return;
    const clean = normalizeEmail(email);
    if (!clean || isAdminEmail(clean)) return;
    const validRole = nextRole === 'leader' ? 'leader' : 'staff';

    const existing = this.state.approvedStaff.find((s) => normalizeEmail(s.email) === clean);
    const entry = {
      email: clean,
      name: existing?.name || clean.split('@')[0],
      house: ['snunit', 'shahaf', 'both'].includes(existing?.house) ? existing.house : 'both',
      role: validRole,
      approved: true,
      addedAt: existing?.addedAt || Date.now(),
      addedBy: existing?.addedBy || this.state.user.email,
    };

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      await fsMod.setDoc(fsMod.doc(db, 'staff', clean), entry);
    } else {
      this.state.approvedStaff = [
        ...this.state.approvedStaff.filter((s) => normalizeEmail(s.email) !== clean),
        entry,
      ];
      this.writeLocal(LOCAL_KEYS.staff, this.state.approvedStaff);
      this.emit();
    }
  }

  async rejectAccessRequest(email) {
    if (!this.state.user?.isAdmin) return;
    const clean = normalizeEmail(email);
    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      await fsMod.deleteDoc(fsMod.doc(db, 'accessRequests', clean));
    } else {
      this.state.accessRequests = this.state.accessRequests.filter((r) => r.email !== clean);
      this.writeLocal(LOCAL_KEYS.requests, this.state.accessRequests);
      this.emit();
    }
  }

  async removeStaff(email) {
    if (!this.state.user?.isAdmin) return;
    const clean = normalizeEmail(email);
    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      await fsMod.deleteDoc(fsMod.doc(db, 'staff', clean));
    } else {
      this.state.approvedStaff = this.state.approvedStaff.filter((s) => s.email !== clean);
      this.writeLocal(LOCAL_KEYS.staff, this.state.approvedStaff);
      this.emit();
    }
  }
}
