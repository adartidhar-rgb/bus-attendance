import functions from '@google-cloud/functions-framework';
import admin from 'firebase-admin';
import {
  ADMIN_EMAIL,
  APP_PUBLIC_URL,
  buildAbsencePushPayload,
  evaluateQuotaCircuitBreaker,
  extractAlertIdFromEvent,
  getTodayIsraelKey,
  normalizeEmail,
  resolveAlertRecipientEmails,
} from './lib/absence-push.mjs';

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const messaging = admin.messaging();

const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

async function notifyAdminCircuitBreakerTripped(reason) {
  try {
    const prefSnap = await db.doc(`userPrefs/${ADMIN_EMAIL}`).get();
    const pref = prefSnap.exists ? prefSnap.data() : null;
    if (!pref?.pushNotifications || !Array.isArray(pref.fcmTokens) || pref.fcmTokens.length === 0) {
      return;
    }
    const tokens = Array.from(new Set(pref.fcmTokens.filter((t) => typeof t === 'string' && t.length >= 10)));
    if (tokens.length === 0) return;

    await messaging.sendEachForMulticast({
      tokens,
      notification: {
        title: '⚠️ התראות Push כובו אוטומטית (הגנת 90%)',
        body: `המערכת הגיעה ל-90% מתקרת הבטיחות החינמית (${reason}) וכיבתה שליחת התראות אוטומטית כדי למנוע חיוב.`,
      },
      data: {
        url: APP_PUBLIC_URL,
        type: 'quota_paused',
      },
      webpush: {
        notification: {
          title: '⚠️ התראות Push כובו אוטומטית (הגנת 90%)',
          body: `המערכת הגיעה ל-90% מתקרת הבטיחות החינמית (${reason}) וכיבתה שליחת התראות אוטומטית כדי למנוע חיוב.`,
          icon: `${APP_PUBLIC_URL}icons/icon-192.png`,
          badge: `${APP_PUBLIC_URL}icons/icon-192.png`,
          dir: 'rtl',
          lang: 'he',
          tag: 'bus-quota-paused',
        },
        fcmOptions: { link: APP_PUBLIC_URL },
      },
    });
  } catch (err) {
    console.warn('Could not send circuit-breaker warning to admin:', err);
  }
}

async function cleanupInvalidTokens(tokenOwnerMap, invalidTokens) {
  if (!invalidTokens.length) return;
  const byEmail = new Map();
  for (const tok of invalidTokens) {
    const email = tokenOwnerMap.get(tok);
    if (!email) continue;
    if (!byEmail.has(email)) byEmail.set(email, []);
    byEmail.get(email).push(tok);
  }

  for (const [email, badList] of byEmail.entries()) {
    try {
      const ref = db.doc(`userPrefs/${email}`);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const curr = Array.isArray(snap.data()?.fcmTokens) ? snap.data().fcmTokens : [];
        const badSet = new Set(badList);
        const next = curr.filter((t) => !badSet.has(t));
        if (next.length !== curr.length) {
          tx.update(ref, { fcmTokens: next, updatedAt: Date.now() });
        }
      });
    } catch (err) {
      console.warn(`Token cleanup skipped for ${email}:`, err?.message || err);
    }
  }
}

functions.cloudEvent('sendAbsencePush', async (cloudEvent) => {
  const alertId = extractAlertIdFromEvent(cloudEvent);
  if (!alertId) {
    console.warn('Missing alertId in CloudEvent:', cloudEvent?.subject);
    return;
  }

  // 1. Atomic idempotency guard — ensures Eventarc retries never send duplicate notifications
  const lockRef = db.doc(`reminderLogs/absencePush_${alertId}`);
  try {
    await lockRef.create({
      type: 'absence_push',
      alertId,
      createdAt: Date.now(),
    });
  } catch (err) {
    if (err?.code === 6 || String(err?.message || '').includes('ALREADY_EXISTS')) {
      console.log(`Duplicate trigger skipped for alert ${alertId}`);
      return;
    }
    throw err;
  }

  // 2. 90% Free-Tier Safety Circuit Breaker (transactional counter)
  const quotaRef = db.doc('reminderLogs/pushQuota');
  const quotaDecision = await db.runTransaction(async (tx) => {
    const snap = await tx.get(quotaRef);
    const prev = snap.exists ? snap.data() : null;
    const decision = evaluateQuotaCircuitBreaker(prev, new Date());
    if (decision.allowed || decision.justTripped) {
      tx.set(quotaRef, decision.nextState);
    }
    return decision;
  });

  if (!quotaDecision.allowed) {
    console.warn(`Absence push paused by 90% safety circuit breaker: ${quotaDecision.reason}`);
    if (quotaDecision.justTripped) {
      await notifyAdminCircuitBreakerTripped(quotaDecision.reason);
    }
    return;
  }

  // 3. Load the newly created absence alert document
  const alertSnap = await db.doc(`absenceAlerts/${alertId}`).get();
  if (!alertSnap.exists) {
    console.log(`Alert ${alertId} no longer exists; skipping.`);
    return;
  }
  const alert = alertSnap.data();

  // 4. Resolve exact target recipient emails
  let allStaff = [];
  if (!Array.isArray(alert?.targetEmails)) {
    const staffSnap = await db.collection('staff').get();
    allStaff = staffSnap.docs.map((d) => d.data());
  }
  const recipientEmails = resolveAlertRecipientEmails(alert, allStaff);
  if (recipientEmails.length === 0) {
    console.log(`Alert ${alertId}: zero target recipients selected.`);
    return;
  }

  // 5. Fetch FCM tokens only for opted-in target recipients
  const prefRefs = recipientEmails.map((em) => db.doc(`userPrefs/${normalizeEmail(em)}`));
  const prefSnaps = await db.getAll(...prefRefs);

  const tokenOwnerMap = new Map();
  const tokens = [];
  for (let i = 0; i < prefSnaps.length; i++) {
    const snap = prefSnaps[i];
    if (!snap.exists) continue;
    const data = snap.data();
    if (data?.pushNotifications !== true) continue;
    const list = Array.isArray(data?.fcmTokens) ? data.fcmTokens : [];
    for (const tok of list) {
      if (typeof tok === 'string' && tok.length >= 10 && !tokenOwnerMap.has(tok)) {
        tokenOwnerMap.set(tok, recipientEmails[i]);
        tokens.push(tok);
      }
    }
  }

  if (tokens.length === 0) {
    console.log(`Alert ${alertId}: ${recipientEmails.length} target(s), but 0 devices have Push enabled.`);
    return;
  }

  // 6. Send real OS-level Push Notification straight to locked phones!
  const todayKey = getTodayIsraelKey(new Date());
  const payload = buildAbsencePushPayload({ alertId, alert, tokens, todayKey });
  const result = await messaging.sendEachForMulticast(payload);

  const invalidTokens = [];
  result.responses.forEach((resp, idx) => {
    if (!resp.success && INVALID_TOKEN_CODES.has(resp.error?.code)) {
      invalidTokens.push(tokens[idx]);
    }
  });
  if (invalidTokens.length > 0) {
    await cleanupInvalidTokens(tokenOwnerMap, invalidTokens);
  }

  console.log(
    `Alert ${alertId}: sent Push to ${result.successCount}/${tokens.length} device(s) across ${recipientEmails.length} recipient(s).`
  );
});
