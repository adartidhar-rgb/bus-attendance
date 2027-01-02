/**
 * Automated Vacation Mode Push Reminders, Post-Vacation Summary Email & Auto-Cleanup.
 *
 * Runs on GitHub Actions (free, reuses FIREBASE_SERVICE_ACCOUNT):
 * 1. If no active vacation -> reads 1 doc (`config/vacationConfig`) and exits immediately.
 * 2. Active vacation day:
 *    - At 09:45 Israel time: sends Push notification to staff working today to finish attendance
 *      and contact parents of unmarked children.
 *    - 10 minutes before any child's `reminderTime` (e.g. 13:50 for 14:00): sends Push notification
 *      to staff working today in that child's house (Shahaf or Snunit).
 * 3. Day after vacation ends (`post_summary` phase):
 *    - Automatically deletes expired `vacationRosterDays` documents.
 *    - Sends summary report via Email (if SMTP_USER/SMTP_PASS configured) + Push to Admin.
 * 4. After 5 days (`expired` phase):
 *    - Automatically deletes `vacationAttendance` & `vacationRosterDays` docs and resets
 *      `config/vacationConfig.active = false` so it waits cleanly for the next vacation.
 */

import { ADMIN_EMAIL } from '../data.js';
import {
  computeVacationAnalytics,
  findDueTimedReminders,
  formatVacationSummaryText,
  getVacationLifecycle,
  hhmmToMinutes,
} from '../vacation-data.js';

const APP_VACATION_URL = 'https://adartidhar-rgb.github.io/bus-attendance/#vacation';
const ISRAEL_TZ = 'Asia/Jerusalem';

export function getIsraelDateAndHHMM(now = new Date()) {
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ISRAEL_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const timeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: ISRAEL_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
  return { dateKey: dateParts, hhmm: timeParts };
}

export function isMorning0945Window(hhmm, windowMinutes = 15) {
  const nowMin = hhmmToMinutes(hhmm);
  const target = 9 * 60 + 45; // 09:45
  return nowMin >= target && nowMin < target + windowMinutes;
}

export function resolveWorkingEmailsForHouse(rosterDay, house, allStaffDocs = []) {
  const norm = (e) => String(e || '').trim().toLowerCase();
  const emails = new Set();

  if (house === 'shahaf' || house === 'snunit') {
    for (const p of rosterDay?.[house] || []) {
      const em = norm(p?.email);
      if (em) emails.add(em);
    }
    // Fallback if nobody was assigned to that house on the roster yet -> house staff
    if (emails.size === 0) {
      for (const s of allStaffDocs) {
        if (!s?.approved) continue;
        const em = norm(s.email);
        if (em && (s.house === house || s.house === 'both')) emails.add(em);
      }
      if (house === 'shahaf') emails.add(norm(ADMIN_EMAIL));
    }
  } else {
    for (const h of ['shahaf', 'snunit']) {
      for (const p of rosterDay?.[h] || []) {
        const em = norm(p?.email);
        if (em) emails.add(em);
      }
    }
  }
  return Array.from(emails);
}

async function collectTokensForEmails(db, emails) {
  const norm = (e) => String(e || '').trim().toLowerCase();
  const clean = Array.from(new Set(emails.map(norm).filter(Boolean)));
  if (clean.length === 0) return [];
  const refs = clean.map((em) => db.doc(`userPrefs/${em}`));
  const snaps = await db.getAll(...refs);
  const tokens = new Set();
  for (const snap of snaps) {
    if (!snap.exists) continue;
    const d = snap.data();
    if (d?.pushNotifications !== true) continue;
    for (const t of d.fcmTokens || []) {
      if (typeof t === 'string' && t.length >= 10) tokens.add(t);
    }
  }
  return Array.from(tokens);
}

async function acquireIdempotencyLock(db, lockId, meta = {}) {
  try {
    await db.doc(`reminderLogs/${lockId}`).create({
      ...meta,
      createdAt: Date.now(),
    });
    return true;
  } catch (err) {
    if (err?.code === 6 || String(err?.message || '').includes('ALREADY_EXISTS')) {
      return false;
    }
    throw err;
  }
}

async function sendPushMulticast(messaging, tokens, { title, body, tag }) {
  if (!tokens.length) return { successCount: 0 };
  return messaging.sendEachForMulticast({
    tokens,
    notification: { title, body },
    data: { title, body, url: APP_VACATION_URL, tag },
    webpush: {
      headers: { Urgency: 'high', TTL: '7200' },
      notification: {
        title,
        body,
        icon: 'https://adartidhar-rgb.github.io/bus-attendance/icons/icon-192.png',
        badge: 'https://adartidhar-rgb.github.io/bus-attendance/icons/icon-192.png',
        dir: 'rtl',
        lang: 'he',
        tag,
        renotify: true,
      },
      fcmOptions: { link: APP_VACATION_URL },
    },
  });
}

async function trySendSummaryEmail(vacConfig, summaryText) {
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!user || !pass) {
    console.log('SMTP_USER/SMTP_PASS not configured; skipping email delivery (Push still sent).');
    return false;
  }
  const nodemailerMod = await import('nodemailer');
  const nodemailer = nodemailerMod.default || nodemailerMod;
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT || 465),
    secure: true,
    auth: { user, pass },
  });
  await transporter.sendMail({
    from: `"Nirim Bus — סיכום חופש" <${user}>`,
    to: ADMIN_EMAIL,
    subject: `📊 סיכום נוכחות — ${vacConfig.name || 'ימי חופש'}`,
    text: summaryText,
  });
  return true;
}

export async function runVacationReminderTick({ dryRun = false } = {}) {
  const saJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!saJson) {
    throw new Error('Missing FIREBASE_SERVICE_ACCOUNT environment variable');
  }

  const adminMod = await import('firebase-admin');
  const admin = adminMod.default || adminMod;
  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert(JSON.parse(saJson)),
    });
  }

  const db = admin.firestore();
  const messaging = admin.messaging();
  const { dateKey: todayKey, hhmm } = getIsraelDateAndHHMM(new Date());

  const cfgSnap = await db.doc('config/vacationConfig').get();
  if (!cfgSnap.exists) {
    console.log(`[${todayKey} ${hhmm}] No vacationConfig doc; exiting.`);
    return;
  }
  const vacConfig = cfgSnap.data();
  const life = getVacationLifecycle(vacConfig, todayKey);
  console.log(`[${todayKey} ${hhmm}] Vacation "${vacConfig?.name || ''}" phase=${life.phase}`);

  if (life.phase === 'none' || life.phase === 'upcoming') {
    return;
  }

  // PHASE A: EXPIRED (>5 days after endDate) -> Auto-delete attendance + roster and reset config!
  if (life.phase === 'expired') {
    if (dryRun) {
      console.log('[DRY RUN] Would auto-clean expired vacation data for', vacConfig.id);
      return;
    }
    const rosterSnap = await db.collection('vacationRosterDays').where('vacationId', '==', vacConfig.id).get();
    for (const d of rosterSnap.docs) await d.ref.delete();

    const attSnap = await db.collection('vacationAttendance').where('vacationId', '==', vacConfig.id).get();
    for (const d of attSnap.docs) await d.ref.delete();

    const schedSnap = await db.collection('vacationSchedule').where('vacationId', '==', vacConfig.id).get();
    for (const d of schedSnap.docs) await d.ref.delete();

    await db.doc('config/vacationConfig').set({
      active: false,
      id: '',
      name: '',
      startDate: '',
      endDate: '',
      dates: [],
      updatedAt: Date.now(),
      updatedBy: ADMIN_EMAIL,
    });
    console.log(
      `Auto-cleaned expired vacation ${vacConfig.id} (${rosterSnap.size} roster, ${attSnap.size} attendance, ${schedSnap.size} schedule docs).`
    );
    return;
  }

  // PHASE B: POST-VACATION (1..5 days after endDate) -> Auto-clear roster + send summary email & Push to Admin once!
  if (life.phase === 'post_summary') {
    const rosterSnap = await db.collection('vacationRosterDays').where('vacationId', '==', vacConfig.id).get();
    if (!dryRun && rosterSnap.size > 0) {
      for (const d of rosterSnap.docs) await d.ref.delete();
      console.log(`Auto-cleared ${rosterSnap.size} ended vacationRosterDays docs.`);
    }

    if (!vacConfig.summaryEmailSentAt) {
      const lockOk = dryRun || (await acquireIdempotencyLock(db, `vacSummary_${vacConfig.id}`, { vacationId: vacConfig.id }));
      if (lockOk) {
        const [layoutSnap, attSnap] = await Promise.all([
          db.doc('config/busLayout').get(),
          db.collection('vacationAttendance').where('vacationId', '==', vacConfig.id).get(),
        ]);
        const seats = layoutSnap.exists ? layoutSnap.data()?.seats || {} : {};
        const attByDate = {};
        for (const d of attSnap.docs) {
          const data = d.data();
          const dk = data?.dateKey || d.id;
          attByDate[dk] = data?.statuses || {};
        }
        const analytics = computeVacationAnalytics(seats, vacConfig.dates || [], attByDate, 'all');
        const summaryText = formatVacationSummaryText(vacConfig, analytics);

        if (dryRun) {
          console.log('[DRY RUN] Post-vacation summary:\n' + summaryText);
        } else {
          await trySendSummaryEmail(vacConfig, summaryText);
          const adminTokens = await collectTokensForEmails(db, [ADMIN_EMAIL]);
          await sendPushMulticast(messaging, adminTokens, {
            title: `📊 סיכום ${vacConfig.name || 'החופש'} מוכן!`,
            body: `נוכחות כללית: ${analytics.overallRate}% (שחף ${analytics.houseTotals.shahaf.rate}% | סנונית ${analytics.houseTotals.snunit.rate}%). לחץ לצפייה בנתונים (יישמרו 5 ימים).`,
            tag: `vac-summary-${vacConfig.id}`,
          });
          await db.doc('config/vacationConfig').update({ summaryEmailSentAt: Date.now() });
          console.log('Sent post-vacation summary Push/Email to Admin.');
        }
      }
    }
    return;
  }

  // PHASE C: ACTIVE VACATION DAY -> 09:45 reminder + 10-min-before early-pickup reminders!
  if (!Array.isArray(vacConfig.dates) || !vacConfig.dates.includes(todayKey)) {
    console.log(`[${todayKey}] Not a listed working day in vacationConfig.dates; skipping.`);
    return;
  }

  const vacDocId = `${vacConfig.id}_${todayKey}`;
  const [rosterSnap, attSnap, layoutSnap, staffSnap] = await Promise.all([
    db.doc(`vacationRosterDays/${vacDocId}`).get(),
    db.doc(`vacationAttendance/${vacDocId}`).get(),
    db.doc('config/busLayout').get(),
    db.collection('staff').get(),
  ]);

  const rosterDay = rosterSnap.exists ? rosterSnap.data() : { shahaf: [], snunit: [] };
  const dayStatuses = attSnap.exists ? attSnap.data()?.statuses || {} : {};
  const seats = layoutSnap.exists ? layoutSnap.data()?.seats || {} : {};
  const allStaff = staffSnap.docs.map((d) => d.data());

  // 1. 09:45 daily attendance completion reminder to staff working today
  if (isMorning0945Window(hhmm, 15)) {
    const workersToday = resolveWorkingEmailsForHouse(rosterDay, 'all', allStaff);
    const lockOk =
      dryRun || (await acquireIdempotencyLock(db, `vac0945_${todayKey}`, { dateKey: todayKey }));
    if (lockOk && workersToday.length > 0) {
      const tokens = await collectTokensForEmails(db, workersToday);
      const title = '☀️ תזכורת 09:45 — מילוי נוכחות חופש';
      const body = `נא להשלים את סימון הנוכחות ב-${vacConfig.name || 'יום החופש'} ולבדוק מי טרם הגיע כדי ליצור קשר עם ההורים.`;
      if (dryRun) {
        console.log(`[DRY RUN] 09:45 Push -> ${workersToday.join(', ')} (${tokens.length} devices)`);
      } else {
        const res = await sendPushMulticast(messaging, tokens, {
          title,
          body,
          tag: `vac-0945-${todayKey}`,
        });
        console.log(`09:45 reminder sent to ${res.successCount}/${tokens.length} device(s).`);
      }
    }
  }

  // 2. 10-minute-before early-pickup / timed note reminders (window=12 min to match 10-min cron reliably)
  const dueReminders = findDueTimedReminders(dayStatuses, seats, hhmm, 10, 12);
  for (const rem of dueReminders) {
    const lockId = `vacPickup_${todayKey}_${rem.seatId}_${rem.reminderTime.replace(':', '')}`;
    const lockOk = dryRun || (await acquireIdempotencyLock(db, lockId, { dateKey: todayKey, seatId: rem.seatId }));
    if (!lockOk) continue;

    const targetEmails = resolveWorkingEmailsForHouse(rosterDay, rem.house, allStaff);
    const tokens = await collectTokensForEmails(db, targetEmails);
    const title = `⏰ תזכורת יציאה ב-${rem.reminderTime} — ${rem.childName}`;
    const body = rem.note
      ? `${rem.childName} (בעוד 10 דקות, ${rem.reminderTime}): ${rem.note}`
      : `${rem.childName} יוצא/ת ב-${rem.reminderTime} (בעוד 10 דקות).`;

    if (dryRun) {
      console.log(`[DRY RUN] Pickup Push (${rem.childName} @ ${rem.reminderTime}) -> ${targetEmails.join(', ')}`);
    } else {
      const res = await sendPushMulticast(messaging, tokens, {
        title,
        body,
        tag: `vac-pickup-${todayKey}-${rem.seatId}-${rem.reminderTime}`,
      });
      console.log(`Pickup reminder for ${rem.childName} (${rem.reminderTime}) sent to ${res.successCount}/${tokens.length} device(s).`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dryRun = process.argv.includes('--dry-run');
  runVacationReminderTick({ dryRun }).catch((err) => {
    console.error('Vacation reminder tick failed:', err);
    process.exit(1);
  });
}
