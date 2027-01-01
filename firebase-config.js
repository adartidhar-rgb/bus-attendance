/**
 * הגדרות Firebase לחיבור כניסה עם Google וסנכרון בזמן אמת בין כל הצוות.
 *
 * איך ממלאים (2 דקות, חינם לגמרי במסלול Spark):
 * 1. נכנסים ל-https://console.firebase.google.com/ ויוצרים פרויקט חדש.
 * 2. מפעילים Authentication -> Google, ומוסיפים את הדומיין adartidhar-rgb.github.io ל-Authorized domains.
 * 3. יוצרים Firestore Database ומדביקים את הקובץ firestore.rules בלשונית Rules.
 * 4. ב-Project Settings -> Web App מעתיקים לכאן את הערכים ומחליפים את הטקסט למטה.
 *
 * כל עוד הערכים ריקים/ברירת מחדל, האפליקציה פועלת אוטומטית במצב הדגמה מקומי.
 */
export const firebaseConfig = {
  apiKey: "AIzaSyAQTto6UJHbYYcDwQ6N1vsUdZ8sxGEBLvE",
  authDomain: "nirim-bus-7e96a.firebaseapp.com",
  projectId: "nirim-bus-7e96a",
  storageBucket: "nirim-bus-7e96a.firebasestorage.app",
  messagingSenderId: "124368286488",
  appId: "1:124368286488:web:efe8b27f895d9f65e3246d",
  measurementId: "G-D2805YC2VD",
};

export function isFirebaseConfigured() {
  return (
    Boolean(firebaseConfig.apiKey) &&
    Boolean(firebaseConfig.projectId) &&
    !firebaseConfig.apiKey.includes('PASTE_YOUR_') &&
    !firebaseConfig.projectId.includes('PASTE_YOUR_')
  );
}

// Web Push VAPID public key (Firebase Console -> Project Settings -> Cloud Messaging -> Web Push certificates)
export const fcmVapidKey = 'BH4BE5vhDwc7c3YY0FFwCwoRn2uDqdcG2-N_Fg3uQyZm-jhBdAZb6cAL8I6PqpWdZFf6Jmw0FC358wDHKpjzM3k';

export function isPushConfigured() {
  return Boolean(fcmVapidKey) && !fcmVapidKey.includes('PASTE_YOUR_');
}
