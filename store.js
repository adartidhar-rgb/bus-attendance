import { ADMIN_EMAIL, createDefaultSeats } from './data.js';
import { firebaseConfig, isFirebaseConfigured } from './firebase-config.js';

const LOCAL_KEYS = {
  seats: 'bus_app_seats_v1',
  attendance: 'bus_app_attendance_v1',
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
    this.staffCheckUnsub = null;

    this.fb = null; // Loaded Firebase modules when in firebase mode

    this.state = {
      ready: false,
      mode: this.mode,
      authStatus: 'loading', // 'loading' | 'signed_out' | 'pending_approval' | 'authorized'
      user: null, // { email, displayName, photoURL, isAdmin }
      seats: createDefaultSeats(),
      currentDateKey: '',
      attendanceByDate: {}, // { [dateKey]: { [seatId]: { state, note, updatedBy, updatedByEmail, updatedAt } } }
      approvedStaff: [], // [{ email, name, approved, addedAt }]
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

  async init(initialDateKey) {
    this.state.currentDateKey = initialDateKey;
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
    this.state.attendanceByDate = this.readLocal(LOCAL_KEYS.attendance) || {};
    this.state.approvedStaff = this.readLocal(LOCAL_KEYS.staff) || [
      { email: 'madrikh1@gmail.com', name: 'מדריך לדוגמה', approved: true, addedAt: Date.now() },
    ];
    this.state.accessRequests = this.readLocal(LOCAL_KEYS.requests) || [];

    const role = localStorage.getItem(LOCAL_KEYS.demoRole) || 'admin';
    this.applyDemoRole(role);
    this.state.ready = true;
    this.state.authStatus = 'authorized';
    this.emit();
  }

  applyDemoRole(role) {
    const asAdmin = role !== 'staff';
    localStorage.setItem(LOCAL_KEYS.demoRole, asAdmin ? 'admin' : 'staff');
    this.state.user = asAdmin
      ? {
          email: ADMIN_EMAIL,
          displayName: 'אדר (מנהל)',
          photoURL: '',
          isAdmin: true,
        }
      : {
          email: 'madrikh1@gmail.com',
          displayName: 'מדריך בצוות',
          photoURL: '',
          isAdmin: false,
        };
    this.emit();
  }

  toggleDemoRole() {
    if (this.mode !== 'local') return;
    const next = this.state.user?.isAdmin ? 'staff' : 'admin';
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

      // Handle redirect login results if popup fell back to redirect
      try {
        await authMod.getRedirectResult(auth);
      } catch (err) {
        this.state.authError = this.formatAuthError(err);
      }

      authMod.onAuthStateChanged(auth, (fbUser) => {
        this.handleFirebaseAuthChange(fbUser);
      });
    } catch (err) {
      console.error('Firebase initialization failed, falling back to local mode:', err);
      this.mode = 'local';
      this.state.mode = 'local';
      this.initLocal();
    }
  }

  async signInWithGoogle() {
    if (this.mode !== 'firebase' || !this.fb) return;
    const { auth, authMod } = this.fb;
    const provider = new authMod.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    this.state.authError = '';
    this.emit();

    try {
      await authMod.signInWithPopup(auth, provider);
    } catch (err) {
      if (err?.code === 'auth/popup-blocked' || err?.code === 'auth/cancelled-popup-request') {
        await authMod.signInWithRedirect(auth, provider);
      } else {
        this.state.authError = this.formatAuthError(err);
        this.emit();
      }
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
      return 'חלון ההתחברות נסגר לפני השלמת הכניסה.';
    }
    return 'שגיאת התחברות ל-Google. נסה שוב.';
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

    const email = normalizeEmail(fbUser.email);
    const admin = isAdminEmail(email);
    this.state.user = {
      email,
      displayName: fbUser.displayName || email.split('@')[0],
      photoURL: fbUser.photoURL || '',
      isAdmin: admin,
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
        const isApproved = snap.exists() && snap.data()?.approved === true;
        if (isApproved) {
          if (this.state.authStatus !== 'authorized') {
            this.state.authStatus = 'authorized';
            this.state.ready = true;
            this.emit();
            await this.startAuthorizedListeners(false);
          }
        } else {
          this.clearDataListeners();
          this.state.authStatus = 'pending_approval';
          this.state.ready = true;
          this.emit();
          // Submit / update access request so Admin sees it immediately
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
          await fsMod.setDoc(layoutRef, {
            seats: createDefaultSeats(),
            updatedAt: Date.now(),
            updatedBy: this.state.user.email,
          });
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

    // 2. Daily attendance listener
    this.subscribeAttendanceDate(this.state.currentDateKey);

    // 3. Admin-only team & access requests listeners
    if (isAdmin) {
      const unsubStaff = fsMod.onSnapshot(fsMod.collection(db, 'staff'), (snap) => {
        const list = [];
        snap.forEach((docSnap) => {
          const data = docSnap.data();
          if (data?.approved) {
            list.push({ email: docSnap.id, ...data });
          }
        });
        list.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, 'he'));
        this.state.approvedStaff = list;
        this.emit();
      });

      const unsubReq = fsMod.onSnapshot(fsMod.collection(db, 'accessRequests'), (snap) => {
        const reqs = [];
        snap.forEach((docSnap) => {
          reqs.push({ email: docSnap.id, ...docSnap.data() });
        });
        reqs.sort((a, b) => (b.requestedAt || 0) - (a.requestedAt || 0));
        this.state.accessRequests = reqs;
        this.emit();
      });

      this.unsubscribers.push(unsubStaff, unsubReq);
    }
  }

  subscribeAttendanceDate(dateKey) {
    this.state.currentDateKey = dateKey;
    if (this.mode !== 'firebase' || !this.fb || this.state.authStatus !== 'authorized') {
      this.emit();
      return;
    }

    if (this.attendanceUnsub) {
      this.attendanceUnsub();
      this.attendanceUnsub = null;
    }

    const { db, fsMod } = this.fb;
    const attRef = fsMod.doc(db, 'attendance', dateKey);
    this.attendanceUnsub = fsMod.onSnapshot(attRef, (snap) => {
      this.state.attendanceByDate[dateKey] = snap.exists() ? snap.data()?.statuses || {} : {};
      this.emit();
    });
  }

  clearDataListeners() {
    for (const unsub of this.unsubscribers) {
      try {
        unsub();
      } catch {}
    }
    this.unsubscribers = [];
    if (this.attendanceUnsub) {
      try {
        this.attendanceUnsub();
      } catch {}
      this.attendanceUnsub = null;
    }
  }

  /* ==================== WRITE OPERATIONS ==================== */
  async setSeatAttendance(dateKey, seatId, nextState, note = '') {
    const entry = {
      state: nextState, // 'arrived' | 'absent' | 'club' | 'pending'
      note: (note || '').trim(),
      updatedBy: this.state.user?.displayName || 'צוות',
      updatedByEmail: this.state.user?.email || '',
      updatedAt: Date.now(),
    };

    if (!this.state.attendanceByDate[dateKey]) {
      this.state.attendanceByDate[dateKey] = {};
    }
    this.state.attendanceByDate[dateKey][seatId] = entry;
    this.emit();

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      const attRef = fsMod.doc(db, 'attendance', dateKey);
      await fsMod.setDoc(
        attRef,
        {
          statuses: { [seatId]: entry },
          updatedAt: Date.now(),
        },
        { merge: true }
      );
    } else {
      this.writeLocal(LOCAL_KEYS.attendance, this.state.attendanceByDate);
    }
  }

  async clearDayAttendance(dateKey) {
    this.state.attendanceByDate[dateKey] = {};
    this.emit();

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      const attRef = fsMod.doc(db, 'attendance', dateKey);
      await fsMod.setDoc(attRef, { statuses: {}, updatedAt: Date.now() });
    } else {
      this.writeLocal(LOCAL_KEYS.attendance, this.state.attendanceByDate);
    }
  }

  async saveSeats(nextSeats) {
    if (!this.state.user?.isAdmin) {
      throw new Error('רק מנהל ההסעה יכול לערוך מקומות ישיבה');
    }

    this.state.seats = nextSeats;
    this.emit();

    if (this.mode === 'firebase' && this.fb) {
      const { db, fsMod } = this.fb;
      const layoutRef = fsMod.doc(db, 'config', 'busLayout');
      await fsMod.setDoc(layoutRef, {
        seats: nextSeats,
        updatedAt: Date.now(),
        updatedBy: this.state.user.email,
      });
    } else {
      this.writeLocal(LOCAL_KEYS.seats, nextSeats);
    }
  }

  async updateSeat(seatId, patch) {
    const nextSeats = {
      ...this.state.seats,
      [seatId]: {
        ...this.state.seats[seatId],
        ...patch,
      },
    };
    await this.saveSeats(nextSeats);
  }

  async swapSeats(seatIdA, seatIdB) {
    if (seatIdA === seatIdB) return;
    const a = this.state.seats[seatIdA];
    const b = this.state.seats[seatIdB];
    if (!a || !b) return;

    const nextSeats = {
      ...this.state.seats,
      [seatIdA]: {
        ...a,
        name: b.name,
        type: b.type,
        clubDays: [...(b.clubDays || [])],
      },
      [seatIdB]: {
        ...b,
        name: a.name,
        type: a.type,
        clubDays: [...(a.clubDays || [])],
      },
    };
    await this.saveSeats(nextSeats);
  }

  async approveStaff(email, name = '') {
    if (!this.state.user?.isAdmin) return;
    const clean = normalizeEmail(email);
    if (!clean || isAdminEmail(clean)) return;

    const entry = {
      email: clean,
      name: (name || '').trim() || clean.split('@')[0],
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
