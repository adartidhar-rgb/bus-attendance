import admin from 'firebase-admin';
import nodemailer from 'nodemailer';
import { pathToFileURL } from 'node:url';

export const ADMIN_EMAIL = 'adartidhar@gmail.com';
export const APP_URL = 'https://adartidhar-rgb.github.io/bus-attendance/';
export const DAY_NAMES_HE = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
export const SCHOOL_DAYS = [0, 1, 2, 3, 4];

export function parseDateKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function formatDateKey(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftDateKey(dateKey, deltaDays) {
  const dt = parseDateKey(dateKey);
  dt.setDate(dt.getDate() + deltaDays);
  return formatDateKey(dt);
}

export function getWeekSundayKey(dateKey) {
  const day = parseDateKey(dateKey).getDay();
  return shiftDateKey(dateKey, -day);
}

export function formatShortDate(dateKey) {
  const [, m, d] = dateKey.split('-');
  return `${d}/${m}`;
}

export function getIsraelNowParts(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const dateKey = `${parts.year}-${parts.month}-${parts.day}`;
  const hour = Number(parts.hour) % 24;
  const weekday = parseDateKey(dateKey).getDay(); // 0=Sun..6=Sat
  return { dateKey, hour, weekday };
}

/**
 * Determines which scheduled reminder (if any) should fire for a given Israel local weekday & hour.
 * Allows a 2-hour window (16-17 for Thu, 19-20 for Sat-Wed) to absorb GitHub Actions cron jitter;
 * duplicate sends are prevented via Firestore `reminderLogs`.
 */
export function resolveScheduledAction(weekday, hour) {
  if (weekday === 4 && (hour === 16 || hour === 17)) {
    return 'thursday';
  }
  if ([6, 0, 1, 2, 3].includes(weekday) && (hour === 19 || hour === 20)) {
    return 'tomorrow';
  }
  return null;
}

export function buildMorningCalendarUrl(dateKey) {
  const compact = dateKey.replace(/-/g, '');
  const title = encodeURIComponent('הסעת בוקר — להיות בתחנה ב-07:15 🚌');
  const details = encodeURIComponent(
    `תזכורת להסעת בוקר! יש להיות בתחנת ההסעה ב-07:15. לא לשכוח לקום, שיהיה בהצלחה!\n${APP_URL}`
  );
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${compact}T071500/${compact}T074500&ctz=Asia/Jerusalem&details=${details}`;
}

export function buildMorningIcs(dateKey, name) {
  const compact = dateKey.replace(/-/g, '');
  const uid = `morning-bus-${compact}@nirim-bus`;
  const dtstamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Bus Attendance//Morning Reminder//HE',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART;TZID=Asia/Jerusalem:${compact}T071500`,
    `DTEND;TZID=Asia/Jerusalem:${compact}T074500`,
    'SUMMARY:הסעת בוקר — להיות בתחנה ב-7:15 🚌',
    `DESCRIPTION:${name} יקר, תזכורת להסעת בוקר. יש להיות בתחנת ההסעה ב-7:15. לא לשכוח לקום!`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'DESCRIPTION:לקום! הסעת בוקר ב-7:15',
    'TRIGGER:-PT45M',
    'END:VALARM',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'DESCRIPTION:עוד 15 דקות להיות בתחנת ההסעה (7:15)',
    'TRIGGER:-PT15M',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

/**
 * Returns ONLY morning bus escorts (excludes afternoon & magen).
 * When optedOutEmails is passed, filters out opted-out emails (used for email delivery).
 */
export function groupTomorrowRecipients(cells, tomorrowDay, team, optedOutEmails = new Set()) {
  const emailByName = new Map(team.map((t) => [t.name.trim(), t.email.trim().toLowerCase()]));
  const nameByEmail = new Map(team.map((t) => [t.email.trim().toLowerCase(), t.name.trim()]));
  const byRecipient = new Map();

  const cell = cells[`${tomorrowDay}_morning`];
  if (!cell || cell.cancelled || !Array.isArray(cell.people)) return [];

  for (const person of cell.people) {
    const rawName = (person?.name || '').trim();
    const email = (person?.email || emailByName.get(rawName) || '').trim().toLowerCase();
    if (!email || optedOutEmails.has(email)) continue;

    const displayName = nameByEmail.get(email) || rawName || email.split('@')[0];
    if (!byRecipient.has(email)) {
      byRecipient.set(email, { name: displayName, email });
    }
  }

  return Array.from(byRecipient.values());
}

export function filterActiveRecipients(team, optedOutEmails = new Set()) {
  return team.filter((m) => {
    const email = (m?.email || '').trim().toLowerCase();
    return Boolean(email) && !optedOutEmails.has(email);
  });
}

export function collectPushTokensForRecipients(recipients, prefsByEmail) {
  const tokens = [];
  const seen = new Set();
  for (const rec of recipients) {
    const email = (rec?.email || '').trim().toLowerCase();
    const pref = prefsByEmail.get(email);
    if (!pref || pref.pushNotifications !== true || !Array.isArray(pref.fcmTokens)) continue;
    for (const tok of pref.fcmTokens) {
      if (tok && !seen.has(tok)) {
        seen.add(tok);
        tokens.push({ email, name: rec.name, token: tok });
      }
    }
  }
  return tokens;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function initFirebaseAdmin() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) return null;
  const cred = JSON.parse(raw);
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(cred) });
  }
  return admin.firestore();
}

function createMailer() {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) return null;
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass },
  });
}

async function getUserPrefsMap(db) {
  const snap = await db.collection('userPrefs').get();
  const prefsByEmail = new Map();
  const emailOptedOut = new Set();

  snap.forEach((doc) => {
    const data = doc.data() || {};
    const email = (doc.id || data.email || '').trim().toLowerCase();
    if (!email) return;
    prefsByEmail.set(email, {
      emailNotifications: data.emailNotifications !== false,
      pushNotifications: data.pushNotifications === true,
      fcmTokens: Array.isArray(data.fcmTokens) ? data.fcmTokens : [],
    });
    if (data.emailNotifications === false) {
      emailOptedOut.add(email);
    }
  });

  return { prefsByEmail, emailOptedOut };
}

async function getAllTeamEmails(db) {
  const staffSnap = await db.collection('staff').get();
  const adminLower = ADMIN_EMAIL.toLowerCase();
  let adminName = 'אדר';
  const members = [];
  const seen = new Set([adminLower]);

  staffSnap.forEach((doc) => {
    const data = doc.data();
    const email = (doc.id || data?.email || '').trim().toLowerCase();
    if (!email) return;
    if (email === adminLower) {
      if (data?.name) adminName = String(data.name).trim();
      return;
    }
    if (data?.approved && !seen.has(email)) {
      seen.add(email);
      members.push({ email, name: (data.name || email.split('@')[0]).trim() });
    }
  });

  return [{ email: adminLower, name: adminName }, ...members];
}

async function alreadySent(db, logId) {
  const snap = await db.collection('reminderLogs').doc(logId).get();
  return snap.exists;
}

async function markSent(db, logId, summary) {
  await db.collection('reminderLogs').doc(logId).set({
    sentAt: Date.now(),
    ...summary,
  });
}

async function sendPushNotification(token, title, body, url, dryRun) {
  if (dryRun) {
    console.log(`[DRY RUN] Would Push to token=${token.slice(0, 12)}...: ${title} | ${body}`);
    return true;
  }
  try {
    await admin.messaging().send({
      token,
      notification: { title, body },
      data: { title, body, url },
      webpush: {
        fcmOptions: { link: url },
      },
    });
    return true;
  } catch (err) {
    console.warn(`FCM push failed for token ${token.slice(0, 12)}...:`, err?.code || err?.message);
    return false;
  }
}

async function sendThursdayReminders(db, transporter, dryRun, skipIdempotency = false) {
  const { dateKey } = getIsraelNowParts();
  const logId = `${dateKey}_thursday`;
  if (!dryRun && !skipIdempotency && (await alreadySent(db, logId))) {
    console.log(`Thursday reminder already sent for ${dateKey}. Skipping duplicate.`);
    return;
  }

  const [allTeam, { prefsByEmail, emailOptedOut }] = await Promise.all([
    getAllTeamEmails(db),
    getUserPrefsMap(db),
  ]);

  const emailRecipients = filterActiveRecipients(allTeam, emailOptedOut);
  const pushTargets = collectPushTokensForRecipients(allTeam, prefsByEmail);

  const nextSun = shiftDateKey(getWeekSundayKey(dateKey), 7);
  const nextThu = shiftDateKey(nextSun, 4);
  const range = `${formatShortDate(nextSun)}–${formatShortDate(nextThu)}`;

  console.log(
    `Thursday reminder (${range}): ${pushTargets.length} push devices, ${emailRecipients.length} email recipients`
  );

  // 1. In-App Phone Push Notifications (FCM)
  let pushSent = 0;
  for (const target of pushTargets) {
    const ok = await sendPushNotification(
      target.token,
      'תזכורת יום חמישי — סידור מלווים 🚌',
      `היי ${target.name}, נא למלא את סידור המלווים לשבוע הבא (${range}) באפליקציה.`,
      `${APP_URL}#schedule`,
      dryRun
    );
    if (ok) pushSent++;
  }

  // 2. Optional Email Notifications (for users who kept email ON, when Gmail is configured)
  let emailsSent = 0;
  if (transporter || dryRun) {
    for (const member of emailRecipients) {
      const subject = `תזכורת יום חמישי: נא למלא סידור מלווים לשבוע הבא (${range}) 🚌`;
      const html = `
        <div dir="rtl" style="font-family: Arial, sans-serif; line-height: 1.65; color: #131c2e; max-width: 520px;">
          <h2 style="margin: 0 0 10px; color: #14233e;">היי ${escapeHtml(member.name)} 👋</h2>
          <p style="margin: 0 0 16px;">זאת תזכורת יום חמישי למלא את <strong>סידור המלווים לשבוע הבא (${range})</strong> באפליקציית ההסעה.</p>
          <p style="margin: 0 0 20px;">
            <a href="${APP_URL}#schedule" style="display: inline-block; background: #14233e; color: #ffffff; text-decoration: none; padding: 12px 22px; border-radius: 10px; font-weight: bold;">
              פתח את סידור המלווים 🚌
            </a>
          </p>
          <p style="font-size: 13px; color: #64748b;">ניתן לכבות התראות מייל בכל רגע מתוך לשונית ״מלווים״ באפליקציה.</p>
        </div>
      `;

      if (dryRun) {
        console.log(`[DRY RUN] Would email ${member.email}: ${subject}`);
        emailsSent++;
      } else {
        await transporter.sendMail({
          from: `"אפליקציית ההסעה" <${process.env.GMAIL_USER}>`,
          to: member.email,
          subject,
          html,
        });
        emailsSent++;
      }
    }
  }

  if (!dryRun) {
    await markSent(db, logId, { pushSent, emailsSent });
  }
}

async function sendTomorrowShiftReminders(db, transporter, dryRun, skipIdempotency = false) {
  const { dateKey } = getIsraelNowParts();
  const tomorrowKey = shiftDateKey(dateKey, 1);
  const tomorrowDay = parseDateKey(tomorrowKey).getDay();

  if (!SCHOOL_DAYS.includes(tomorrowDay)) {
    console.log(`Tomorrow (${tomorrowKey}) is not a school day (day=${tomorrowDay}). Skipping.`);
    return;
  }

  const logId = `${tomorrowKey}_tomorrow`;
  if (!dryRun && !skipIdempotency && (await alreadySent(db, logId))) {
    console.log(`Tomorrow morning reminder already sent for ${tomorrowKey}. Skipping duplicate.`);
    return;
  }

  const weekId = getWeekSundayKey(tomorrowKey);
  const schedSnap = await db.collection('schedules').doc(weekId).get();
  if (!schedSnap.exists) {
    console.log(`No schedule found for week ${weekId}. Nothing to send.`);
    return;
  }

  const cells = schedSnap.data()?.cells || {};
  const [team, { prefsByEmail, emailOptedOut }] = await Promise.all([
    getAllTeamEmails(db),
    getUserPrefsMap(db),
  ]);

  const allMorningEscorts = groupTomorrowRecipients(cells, tomorrowDay, team, new Set());
  const emailRecipients = groupTomorrowRecipients(cells, tomorrowDay, team, emailOptedOut);
  const pushTargets = collectPushTokensForRecipients(allMorningEscorts, prefsByEmail);

  const dayName = DAY_NAMES_HE[tomorrowDay];
  const calUrl = buildMorningCalendarUrl(tomorrowKey);

  console.log(
    `Tomorrow morning (${tomorrowKey}, יום ${dayName}): ${pushTargets.length} push devices, ${emailRecipients.length} email recipients`
  );

  // 1. In-App Phone Push Notifications (FCM)
  let pushSent = 0;
  for (const target of pushTargets) {
    const ok = await sendPushNotification(
      target.token,
      `תזכורת להסעת בוקר מחר (יום ${dayName}) 🚌`,
      `${target.name} יקר, מחר אתה מלווה את ההסעה בבוקר. יש להיות בתחנת ההסעה ב-7:15 — לא לשכוח לקום! בהצלחה`,
      APP_URL,
      dryRun
    );
    if (ok) pushSent++;
  }

  // 2. Optional Email Notifications (for users who kept email ON, when Gmail is configured)
  let emailsSent = 0;
  if (transporter || dryRun) {
    for (const rec of emailRecipients) {
      const subject = `תזכורת למחר (יום ${dayName}): הסעת בוקר — להיות ב-7:15 🚌`;
      const html = `
        <div dir="rtl" style="font-family: Arial, sans-serif; line-height: 1.75; color: #131c2e; max-width: 520px; font-size: 16px;">
          <p style="margin: 0 0 8px;"><strong>${escapeHtml(rec.name)} יקר, זאת תזכורת שמחר אתה מלווה את ההסעה בבוקר.</strong></p>
          <p style="margin: 0 0 6px;">יש להיות בתחנת ההסעה ב-<strong>7:15</strong></p>
          <p style="margin: 0 0 6px;">לא לשכוח לקום ⏰</p>
          <p style="margin: 0 0 16px;">שיהיה בהצלחה!</p>
          <p style="margin: 0 0 12px;">
            <a href="${calUrl}" style="display: inline-block; background: #f5b41a; color: #14233e; text-decoration: none; padding: 12px 20px; border-radius: 10px; font-weight: bold;">
              ⏰ הוסף תזכורת ליומן (התראה ב-06:30 וב-07:00)
            </a>
          </p>
          <p style="margin: 0 0 16px;">
            <a href="${APP_URL}" style="display: inline-block; background: #14233e; color: #ffffff; text-decoration: none; padding: 11px 20px; border-radius: 10px; font-weight: bold;">
              פתח את אפליקציית ההסעה 🚌
            </a>
          </p>
          <p style="font-size: 12px; color: #64748b;">טיפ: מצורף למייל גם קובץ יומן (morning-bus-reminder.ics) — לחיצה עליו מוסיפה התראה ישירות ליומן בטלפון.</p>
        </div>
      `;

      const attachments = [
        {
          filename: 'morning-bus-reminder.ics',
          content: buildMorningIcs(tomorrowKey, rec.name),
          contentType: 'text/calendar; charset=utf-8; method=PUBLISH',
        },
      ];

      if (dryRun) {
        console.log(`[DRY RUN] Would email ${rec.email}: ${subject}`);
        emailsSent++;
      } else {
        await transporter.sendMail({
          from: `"אפליקציית ההסעה" <${process.env.GMAIL_USER}>`,
          to: rec.email,
          subject,
          html,
          attachments,
        });
        emailsSent++;
      }
    }
  }

  if (!dryRun) {
    await markSent(db, logId, { pushSent, emailsSent });
  }
}

async function main() {
  const modeArg = process.env.REMINDER_MODE || 'auto'; // 'auto' | 'tomorrow' | 'thursday' | 'dry-run'
  const dryRun = modeArg === 'dry-run';

  const db = initFirebaseAdmin();
  const transporter = createMailer();

  if (!db) {
    console.log(
      'Reminders are not configured yet (add FIREBASE_SERVICE_ACCOUNT in GitHub Repo Secrets; optionally add GMAIL_USER and GMAIL_APP_PASSWORD for emails). Exiting cleanly.'
    );
    return;
  }

  const { dateKey, hour, weekday } = getIsraelNowParts();
  console.log(
    `Israel time check: date=${dateKey}, weekday=${weekday}, hour=${hour}, mode=${modeArg}, emailEnabled=${Boolean(transporter)}`
  );

  if (modeArg === 'thursday') {
    await sendThursdayReminders(db, transporter, false, true);
    return;
  }

  if (modeArg === 'tomorrow') {
    await sendTomorrowShiftReminders(db, transporter, false, true);
    return;
  }

  if (dryRun) {
    await sendTomorrowShiftReminders(db, transporter, true, true);
    await sendThursdayReminders(db, transporter, true, true);
    return;
  }

  const action = resolveScheduledAction(weekday, hour);
  if (action === 'thursday') {
    await sendThursdayReminders(db, transporter, false, false);
  } else if (action === 'tomorrow') {
    await sendTomorrowShiftReminders(db, transporter, false, false);
  } else {
    console.log('Not inside scheduled Israel-time window (Thu 16:00 or Sat-Wed 19:00). Skipping.');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Reminder job failed:', err);
    process.exit(1);
  });
}
