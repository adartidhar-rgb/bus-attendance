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
  apiKey: 'PASTE_YOUR_API_KEY',
  authDomain: 'PASTE_YOUR_PROJECT_ID.firebaseapp.com',
  projectId: 'PASTE_YOUR_PROJECT_ID',
  storageBucket: 'PASTE_YOUR_PROJECT_ID.firebasestorage.app',
  messagingSenderId: 'PASTE_YOUR_MESSAGING_SENDER_ID',
  appId: 'PASTE_YOUR_APP_ID',
};

export function isFirebaseConfigured() {
  return (
    Boolean(firebaseConfig.apiKey) &&
    Boolean(firebaseConfig.projectId) &&
    !firebaseConfig.apiKey.includes('PASTE_YOUR_') &&
    !firebaseConfig.projectId.includes('PASTE_YOUR_')
  );
}
