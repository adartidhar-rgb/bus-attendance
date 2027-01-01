import admin from 'firebase-admin';
import nodemailer from 'nodemailer';

const ADMIN_EMAIL = 'adartidhar@gmail.com';
const APP_URL = 'https://adartidhar-rgb.github.io/bus-attendance/';
const DAY_NAMES_HE = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const SCHOOL_DAYS = [0, 1, 2, 3, 4];

const SHIFT_LABELS = {
  morning: 'הסעת בוקר',
  afternoon: 'הסעת צהריים',
  magen: 'הסעה למגן',
};

function getIsraelNowParts() {
  const now = new Date();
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
  const hour = Number(parts.hour);
  const weekday = parseDateKey(dateKey).getDay(); // 0=Sun..6=Sat
  return { dateKey, hour, weekday };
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

function getWeekSundayKey(dateKey) {
  const day = parseDateKey(dateKey).getDay();
  return shiftDateKey(dateKey, -day);
}

function formatShortDate(dateKey) {
  const [, m, d] = dateKey.split('-');
  return `${d}/${m}`;
}

function buildMorningCalendarUrl(dateKey) {
  const compact = dateKey.replace(/-/g, '');
  const title = encodeURIComponent('הסעת בוקר — להיות בתחנה ב-07:15 🚌');
  const details = encodeURIComponent(
    `תזכורת להסעת בוקר! יש להיות בתחנת ההסעה ב-07:15. לא לשכוח לקום, שיהיה בהצלחה!\n${APP_URL}`
  );
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${compact}T071500/${compact}T074500&ctz=Asia/Jerusalem&details=${details}`;
}

/**
 * Generates an .ics calendar attachment with built-in alarm triggers at 06:30 (45m prior)
 * and 07:00 (15m prior) so tapping the attachment on iPhone or Android adds a wake-up alert.
 */
function buildMorningIcs(dateKey, name) {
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

async function getAllTeamEmails(db) {
  const staffSnap = await db.collection('staff').get();
  const team = [{ email: ADMIN_EMAIL, name: 'אדר' }];
  const seen = new Set([ADMIN_EMAIL.toLowerCase()]);

  staffSnap.forEach((doc) => {
    const data = doc.data();
    const email = (doc.id || data?.email || '').trim().toLowerCase();
    if (data?.approved && email && !seen.has(email)) {
      seen.add(email);
      team.push({ email, name: (data.name || email.split('@')[0]).trim() });
    }
  });
  return team;
}

async function sendThursdayReminders(db, transporter, dryRun) {
  const team = await getAllTeamEmails(db);
  const { dateKey } = getIsraelNowParts();
  const nextSun = shiftDateKey(getWeekSundayKey(dateKey), 7);
  const nextThu = shiftDateKey(nextSun, 4);
  const range = `${formatShortDate(nextSun)}–${formatShortDate(nextThu)}`;

  console.log(`Thursday reminder: notifying ${team.length} team members for week ${range}`);

  for (const member of team) {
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
        <p style="font-size: 13px; color: #64748b;">תודה רבה ושבת שלום!</p>
      </div>
    `;

    if (dryRun) {
      console.log(`[DRY RUN] Would email ${member.email}: ${subject}`);
    } else {
      await transporter.sendMail({
        from: `"אפליקציית ההסעה" <${process.env.GMAIL_USER}>`,
        to: member.email,
        subject,
        html,
      });
      console.log(`Sent Thursday reminder to ${member.email}`);
    }
  }
}

async function sendTomorrowShiftReminders(db, transporter, dryRun) {
  const { dateKey } = getIsraelNowParts();
  const tomorrowKey = shiftDateKey(dateKey, 1);
  const tomorrowDay = parseDateKey(tomorrowKey).getDay();

  if (!SCHOOL_DAYS.includes(tomorrowDay)) {
    console.log(`Tomorrow (${tomorrowKey}) is not a school day (day=${tomorrowDay}). Skipping.`);
    return;
  }

  const weekId = getWeekSundayKey(tomorrowKey);
  const schedSnap = await db.collection('schedules').doc(weekId).get();
  if (!schedSnap.exists) {
    console.log(`No schedule found for week ${weekId}. Nothing to send.`);
    return;
  }

  const cells = schedSnap.data()?.cells || {};
  const team = await getAllTeamEmails(db);
  const emailByName = new Map(team.map((t) => [t.name.trim(), t.email]));

  // Group tomorrow's shifts per recipient email so each person gets 1 clear email
  const byRecipient = new Map(); // email -> { name, email, shifts: Set('morning'|'afternoon'|'magen') }

  for (const rowId of ['morning', 'afternoon', 'magen']) {
    const cell = cells[`${tomorrowDay}_${rowId}`];
    if (!cell || cell.cancelled || !Array.isArray(cell.people)) continue;

    for (const person of cell.people) {
      const name = (person?.name || '').trim();
      const email = (person?.email || emailByName.get(name) || '').trim().toLowerCase();
      if (!email) {
        console.log(`Skipping "${name}" for ${rowId}: no email linked.`);
        continue;
      }
      if (!byRecipient.has(email)) {
        byRecipient.set(email, { name: name || email.split('@')[0], email, shifts: new Set() });
      }
      byRecipient.get(email).shifts.add(rowId);
    }
  }

  console.log(
    `Tomorrow (${tomorrowKey}, יום ${DAY_NAMES_HE[tomorrowDay]}): ${byRecipient.size} recipients`
  );

  const dayName = DAY_NAMES_HE[tomorrowDay];
  const shortDate = formatShortDate(tomorrowKey);
  const calUrl = buildMorningCalendarUrl(tomorrowKey);

  for (const rec of byRecipient.values()) {
    const hasMorning = rec.shifts.has('morning');
    const otherShifts = Array.from(rec.shifts)
      .filter((s) => s !== 'morning')
      .map((s) => SHIFT_LABELS[s]);

    let subject;
    let html;
    let attachments = [];

    if (hasMorning) {
      subject = `תזכורת למחר (יום ${dayName}): הסעת בוקר — להיות ב-7:15 🚌`;
      const extraHtml = otherShifts.length
        ? `<p style="margin: 12px 0; padding: 10px 12px; background: #eff6ff; border-radius: 10px; color: #1e40af;">בנוסף, מחר אתה משובץ גם ל: <strong>${escapeHtml(otherShifts.join(' + '))}</strong>.</p>`
        : '';

      html = `
        <div dir="rtl" style="font-family: Arial, sans-serif; line-height: 1.75; color: #131c2e; max-width: 520px; font-size: 16px;">
          <p style="margin: 0 0 8px;"><strong>${escapeHtml(rec.name)} יקר, זאת תזכורת שמחר אתה מלווה את ההסעה בבוקר.</strong></p>
          <p style="margin: 0 0 6px;">יש להיות בתחנת ההסעה ב-<strong>7:15</strong></p>
          <p style="margin: 0 0 6px;">לא לשכוח לקום ⏰</p>
          <p style="margin: 0 0 16px;">שיהיה בהצלחה!</p>
          ${extraHtml}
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
          <p style="font-size: 12px; color: #64748b;">טיפ: מצורף למייל גם קובץ יומן (reminder.ics) — לחיצה עליו מוסיפה התראה ישירות ליומן בטלפון.</p>
        </div>
      `;

      attachments = [
        {
          filename: 'morning-bus-reminder.ics',
          content: buildMorningIcs(tomorrowKey, rec.name),
          contentType: 'text/calendar; charset=utf-8; method=PUBLISH',
        },
      ];
    } else {
      const shiftText = otherShifts.join(' ו-');
      subject = `תזכורת למחר (יום ${dayName}, ${shortDate}): ${shiftText} 🚌`;
      html = `
        <div dir="rtl" style="font-family: Arial, sans-serif; line-height: 1.75; color: #131c2e; max-width: 520px; font-size: 16px;">
          <p style="margin: 0 0 10px;"><strong>${escapeHtml(rec.name)} יקר,</strong></p>
          <p style="margin: 0 0 16px;">זאת תזכורת שמחר (יום ${dayName}, ${shortDate}) אתה מלווה את <strong>${escapeHtml(shiftText)}</strong>.</p>
          <p style="margin: 0 0 18px;">שיהיה בהצלחה!</p>
          <p style="margin: 0;">
            <a href="${APP_URL}" style="display: inline-block; background: #14233e; color: #ffffff; text-decoration: none; padding: 11px 20px; border-radius: 10px; font-weight: bold;">
              פתח את אפליקציית ההסעה 🚌
            </a>
          </p>
        </div>
      `;
    }

    if (dryRun) {
      console.log(`[DRY RUN] Would email ${rec.email}: ${subject}`);
    } else {
      await transporter.sendMail({
        from: `"אפליקציית ההסעה" <${process.env.GMAIL_USER}>`,
        to: rec.email,
        subject,
        html,
        attachments,
      });
      console.log(`Sent tomorrow shift reminder to ${rec.email}`);
    }
  }
}

async function main() {
  const modeArg = process.env.REMINDER_MODE || 'auto'; // 'auto' | 'tomorrow' | 'thursday' | 'dry-run'
  const dryRun = modeArg === 'dry-run';

  const db = initFirebaseAdmin();
  const transporter = createMailer();

  if (!db || (!transporter && !dryRun)) {
    console.log(
      'Email reminders are not configured yet (add FIREBASE_SERVICE_ACCOUNT, GMAIL_USER, GMAIL_APP_PASSWORD in GitHub Repo Secrets). Exiting cleanly.'
    );
    return;
  }

  const { dateKey, hour, weekday } = getIsraelNowParts();
  console.log(`Israel time check: date=${dateKey}, weekday=${weekday}, hour=${hour}, mode=${modeArg}`);

  if (modeArg === 'thursday') {
    await sendThursdayReminders(db, transporter, false);
    return;
  }

  if (modeArg === 'tomorrow') {
    await sendTomorrowShiftReminders(db, transporter, false);
    return;
  }

  if (dryRun) {
    await sendTomorrowShiftReminders(db, transporter, true);
    await sendThursdayReminders(db, transporter, true);
    return;
  }

  // Automatic cron mode (handles Israel Winter UTC+2 and Summer UTC+3 without duplicates)
  if (weekday === 4 && hour === 16) {
    await sendThursdayReminders(db, transporter, false);
  } else if (hour === 19 && [6, 0, 1, 2, 3].includes(weekday)) {
    await sendTomorrowShiftReminders(db, transporter, false);
  } else {
    console.log('Not matching 16:00 Thu or 19:00 Sat-Wed in Asia/Jerusalem (DST offset trigger). Skipping.');
  }
}

main().catch((err) => {
  console.error('Reminder job failed:', err);
  process.exit(1);
});
