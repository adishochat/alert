// Every Hebrew string on the page.
export const COPY = {
  title: 'התראה',
  lead: 'מייל רק כשקורה אירוע ביטחוני חריג, במקום כל ההתראות של אפליקציות החדשות.',
  form: { label: 'כתובת מייל', placeholder: 'name@example.com', button: 'הרשמה' },
  errors: {
    address: 'הכתובת לא נראית תקינה.',
    person: 'לא הצלחנו לוודא שזו לא תוכנה. אפשר לנסות שוב.',
  },
  sample: {
    heading: 'כך זה נראה', subject: '🔴 דיווח: 4 חמושים ליד גבול סוריה, כוחות הוקפצו',
    preview: 'לא מאומת · 13:49 · קבינט מדיני ביטחוני',
  },
  cards: {
    sent: {
      heading: 'נשאר צעד אחד',
      lines: ['אם הכתובת תקינה, שלחנו אליה מייל עם קישור לאישור. הקישור תקף ל-48 שעות.', 'לא הגיע? כדאי לבדוק בתיקיית הספאם.'],
    },
    confirm: { heading: 'נשארה לחיצה אחת', lines: ['כדי לסיים את ההרשמה להתראות, צריך לאשר שהכתובת הזו שלך.'], button: 'אישור ההרשמה' },
    ok: {
      heading: 'נרשמת',
      lines: [
        'מעכשיו יישלח מייל כשיקרה אירוע ביטחוני חריג.',
        'כדאי לשמור את alert@shochat.app באנשי הקשר, כדי שהמיילים לא יגיעו לספאם.',
        'באייפון עם Gmail: כדאי להשתמש באפליקציית Gmail, כדי שהמייל יגיע מיד.',
      ],
    },
    full: { heading: 'ההרשמה סגורה כרגע', lines: ['הרשימה מלאה. אפשר לנסות שוב בהמשך.'] },
    busy: { heading: 'ההרשמה סגורה כרגע', lines: ['אפשר לנסות שוב בהמשך.'] },
    badLink: { heading: 'הקישור לא תקף', lines: ['ייתכן שעברו 48 שעות מאז שנשלח. אפשר להירשם שוב.'] },
    tryAgain: { heading: 'משהו השתבש', lines: ['אפשר לנסות שוב בעוד כמה דקות.'] },
  },
  know: ['חלק מהמיילים יתבררו כשגויים.', 'זה לא תחליף להתרעות פיקוד העורף.', 'הכתובת משמשת רק לשליחת ההתראות.'],
  code: 'קוד פתוח ב-GitHub',
} as const

// Also sent to the browser as it is written here, so it must use nothing from outside itself.
export function statusText(healthy: boolean, secondsAgo: number | null): string {
  if (!healthy || secondsAgo === null) return 'המערכת לא פעילה כרגע ולא יישלחו התראות עד שתחזור.'
  const seconds = Math.max(1, Math.floor(secondsAgo)), minutes = Math.floor(seconds / 60)
  const ago = seconds === 1 ? 'שנייה' : seconds < 60 ? `${seconds} שניות` : minutes === 1 ? 'דקה' : `${minutes} דקות`
  return `המערכת פעילה. בדיקה אחרונה: לפני ${ago}`
}
