const DAY_NAMES_HE = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

export const ADMIN_EMAIL = 'adartidhar@gmail.com';
export const APP_PUBLIC_URL = 'https://adartidhar-rgb.github.io/bus-attendance/';

// Conservative free-tier safety caps with automatic 90% circuit breaker
// (Cloud Functions free tier = 2,000,000/month; Firestore free tier = 20,000 writes/day)
export const QUOTA_CONFIG = {
  dailyLimit: 1000,
  monthlyLimit: 10000,
  shutoffRatio: 0.9, // Automatically pause all pushes at 90% (900/day or 9,000/month)
};

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function getTodayIsraelKey(now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jerusalem',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function getMonthIsraelKey(now = new Date()) {
  return getTodayIsraelKey(now).slice(0, 7); // YYYY-MM
}

function parseDateKeyLocal(dateKey) {
  const [y, m, d] = String(dateKey || '').split('-').map(Number);
  return new Date(Date.UTC(y || 2027, (m || 1) - 1, d || 1, 12, 0, 0));
}

function formatShortDate(dateKey) {
  const parts = String(dateKey || '').split('-');
  if (parts.length !== 3) return String(dateKey || '');
  return `${parts[2]}/${parts[1]}`;
}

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
  const startDay = DAY_NAMES_HE[parseDateKeyLocal(startKey).getUTCDay()] || '';
  const startShort = formatShortDate(startKey);

  let text = '';
  if (endKey && endKey !== startKey) {
    const endDay = DAY_NAMES_HE[parseDateKeyLocal(endKey).getUTCDay()] || '';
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
 * Extracts the alertId from an Eventarc Firestore CloudEvent subject/document.
 * Example subject: "documents/absenceAlerts/abc123"
 */
export function extractAlertIdFromEvent(cloudEvent) {
  const candidates = [
    cloudEvent?.subject,
    cloudEvent?.document,
    cloudEvent?.data?.value?.name,
  ];
  for (const raw of candidates) {
    const str = String(raw || '');
    const match = str.match(/(?:^|\/)documents\/absenceAlerts\/([^/]+)$/);
    if (match && match[1]) return match[1];
  }
  return '';
}

/**
 * Evaluates and advances the free-tier 90% auto-shutoff circuit breaker.
 * Pure function so it can be thoroughly unit-tested and run inside a Firestore transaction.
 */
export function evaluateQuotaCircuitBreaker(prevState, now = new Date(), config = QUOTA_CONFIG) {
  const dayKey = getTodayIsraelKey(now);
  const monthKey = getMonthIsraelKey(now);
  const dailyThreshold = Math.floor(config.dailyLimit * config.shutoffRatio);
  const monthlyThreshold = Math.floor(config.monthlyLimit * config.shutoffRatio);

  if (prevState?.paused === true) {
    return {
      allowed: false,
      justTripped: false,
      reason: prevState.pausedReason || 'already_paused',
      nextState: prevState,
    };
  }

  const prevDaily = prevState?.dayKey === dayKey ? Number(prevState.dailyCount || 0) : 0;
  const prevMonthly = prevState?.monthKey === monthKey ? Number(prevState.monthlyCount || 0) : 0;
  const nextDaily = prevDaily + 1;
  const nextMonthly = prevMonthly + 1;

  const dailyHit = nextDaily >= dailyThreshold;
  const monthlyHit = nextMonthly >= monthlyThreshold;

  if (dailyHit || monthlyHit) {
    const reason = dailyHit
      ? `daily_90_percent (${nextDaily}/${config.dailyLimit})`
      : `monthly_90_percent (${nextMonthly}/${config.monthlyLimit})`;
    return {
      allowed: false,
      justTripped: true,
      reason,
      nextState: {
        dayKey,
        monthKey,
        dailyCount: nextDaily,
        monthlyCount: nextMonthly,
        paused: true,
        pausedReason: reason,
        pausedAt: now.getTime(),
        updatedAt: now.getTime(),
      },
    };
  }

  return {
    allowed: true,
    justTripped: false,
    reason: 'ok',
    nextState: {
      dayKey,
      monthKey,
      dailyCount: nextDaily,
      monthlyCount: nextMonthly,
      paused: false,
      pausedReason: '',
      updatedAt: now.getTime(),
    },
  };
}

/**
 * Resolves exact deduplicated target emails for an absence alert (never includes sender).
 */
export function resolveAlertRecipientEmails(alert, allStaffDocs = []) {
  const sender = normalizeEmail(alert?.createdByEmail);
  if (Array.isArray(alert?.targetEmails)) {
    return Array.from(
      new Set(
        alert.targetEmails
          .map((e) => normalizeEmail(e))
          .filter((e) => e && e !== sender)
      )
    ).slice(0, 15);
  }

  // Fallback for legacy alerts without explicit targetEmails
  const targetHouse = alert?.targetHouse || 'all';
  const result = new Set();
  for (const staff of allStaffDocs) {
    if (!staff?.approved) continue;
    const email = normalizeEmail(staff.email);
    if (!email || email === sender) continue;
    const house = staff.house || 'both';
    if (targetHouse === 'all' || house === 'both' || house === targetHouse) {
      result.add(email);
    }
  }
  return Array.from(result).slice(0, 15);
}

/**
 * Builds the Web Push multicast payload delivered straight to the phone notification shade
 * even when the PWA/browser is completely closed.
 */
export function buildAbsencePushPayload({ alertId, alert, tokens, todayKey }) {
  const body = formatAbsenceAlertMessage(alert, todayKey);
  const title = 'עדכון היעדרות בהסעה 🚌';
  return {
    tokens,
    notification: {
      title,
      body,
    },
    data: {
      title,
      body,
      url: APP_PUBLIC_URL,
      alertId: String(alertId || ''),
      childName: String(alert?.childName || ''),
      tag: `bus-absence-${alertId || Date.now()}`,
    },
    webpush: {
      headers: {
        Urgency: 'high',
        TTL: '21600',
      },
      notification: {
        title,
        body,
        icon: `${APP_PUBLIC_URL}icons/icon-192.png`,
        badge: `${APP_PUBLIC_URL}icons/icon-192.png`,
        dir: 'rtl',
        lang: 'he',
        tag: `bus-absence-${alertId || Date.now()}`,
        renotify: true,
        requireInteraction: false,
      },
      fcmOptions: {
        link: APP_PUBLIC_URL,
      },
    },
  };
}
