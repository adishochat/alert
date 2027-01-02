import { expect, test } from 'vitest'
import { hasAlarmPhrase, onlyMissiles, phraseAlert, reportsInvaders, worthJudging } from '../src/words.ts'

// The first usable post of each of the spec's eight events, without the channels' endings.
const mustSendPosts = [
  'ראשוני: דיווח על ירי לעבר רכב מנשק קל בצומת אורים. דיווח על נפגעים.',
  'ראשוני: דיווח על ירי שבוצע לעבר 2 חיילים באזור דרום ים המלח בנאות הכיכר. כוחות בדרך.',
  'הצלה יו"ש ללא גבולות : כביש 35 צומת יהודה ירי דווח על פצוע כוחות בדרכם',
  'דיווח: חשש לחדירת מחבלים בתקוע שבגוש עציון',
  'לפני זמן קצר זוהו 4 חשודים חמושים באזור גבול סוריה-ישראל, במרחק מאות מטרים מהגבול. כוחות רבים קפצו למקום',
  'חשד לאירוע בטחוני נוסף מסוק קרב וטנקים הוקפצו לגבול סוריה.',
  'הטרור הערבי באיו״ש: לפני זמן קצר, מחבל פתח באש לעבר גדר הביטחון במרחב קלקיליה ונמלט. אין נפגעים.',
  'ראשוני: דיווח על ירי מרכב סמוך למצפה דני בבנימין. לא דווח על נפגעים.',
]

const tekoa = mustSendPosts[3]!
const allClear = 'חזל״ש בתקוע - הוסר החשש לחדירת מחבלים. מדובר היה בדיווח שווא.'
const drill = 'תרגיל צה"ל היום בגוש עציון, במסגרתו תדומה חדירת מחבלים ליישוב.'

test.each(mustSendPosts)('worth judging: %s', text => {
  expect(worthJudging(text)).toBe(true)
})

test('phraseAlert: Tekoa 17:23 yes; its all-clear at 17:36 no; the 13 Dec drill no', () => {
  expect(phraseAlert(tekoa)).toBe(true)
  expect(phraseAlert(allClear)).toBe(false)
  expect(phraseAlert(drill)).toBe(false)
})

test('a blocking word does not take away the alarm phrase', () => {
  expect(hasAlarmPhrase(allClear)).toBe(true)
  expect(hasAlarmPhrase(drill)).toBe(true)
  expect(hasAlarmPhrase(mustSendPosts[0]!)).toBe(false)
})

test('shooting at soldiers is an alarm phrase, with or without their number', () => {
  expect(phraseAlert('ירי לעבר חיילים')).toBe(true)
  expect(phraseAlert('ירי לעבר 2 חיילים')).toBe(true)
})

test('an all-clear that only says חזלש is worth judging', () => {
  expect(worthJudging('חזלש')).toBe(true)
})

test('an English headline about gunmen at the border is worth judging', () => {
  expect(worthJudging('Gunmen spotted near Israel-Syria border, military says')).toBe(true)
  expect(worthJudging('GUNMAN opens fire in Jerusalem')).toBe(true)
})

// As the channels wrote them.
test.each([
  'התרעות על ירי טילים מרצועת עזה לעבר ארצנו במספר רחב של אזורים, גם בגוש דן.',
  'אזעקות צבע אדום בשעה זו בבת ים, ראשון לציון, שדרות ועוטף עזה',
  'ניר דבורי דיווח: מטוסו של אסד המריא מדמשק, המורדים טוענים: המשטר נפל',
  'דיווחים: נשיא סוריה בשאר אל-אסד עזב את דמשק ליעד לא ידוע, משטרו של אסד נפל',
  'המתקפה האיראנית כעת',
  'לפני זמן קצר שוגרו טילים מאיראן לשטח מדינת ישראל',
])('a collapse next door or a wide attack is worth judging: %s', text => {
  expect(worthJudging(text)).toBe(true)
})

test.each([
  'חומר כימי פוזר בתחנת הרכבת', 'ראש הממשלה נחטף', 'התנקשות בראש הממשלה', 'הפסקת חשמל בכל הארץ בעקבות מתקפת סייבר', 'צבא מצרים פלש לסיני',
  'Assad regime falls', 'Iran fires missile barrage at Israel', 'Chemical release reported in Haifa', 'Prime minister assassinated',
])('something that never happened before is worth judging: %s', text => {
  expect(worthJudging(text)).toBe(true)
})

test('the police are not a regime', () => {
  expect(worthJudging('המשטרה חסמה את הכביש')).toBe(false)
  expect(worthJudging('משטרת ישראל נערכת לסוף השבוע')).toBe(false)
})

test('with both engines out, a fallen regime and missiles from Iran send, and a shooting attack does not', () => {
  expect(phraseAlert('המורדים טוענים: המשטר נפל')).toBe(true)
  expect(phraseAlert('משטרו של אסד נפל והמורדים נכנסו לדמשק')).toBe(true)
  expect(phraseAlert('משטרו של בשאר אסד נפל')).toBe(true)
  expect(phraseAlert('דובר צה״ל: לפני זמן קצר שוגרו טילים מאיראן לשטח מדינת ישראל')).toBe(true)
  expect(phraseAlert('פיגוע ירי בצומת בשומרון')).toBe(false)
})

test('ordinary news is not worth judging', () => {
  expect(worthJudging('מזג האוויר מחר: גשום בצפון')).toBe(false)
  expect(worthJudging('Israel central bank holds interest rates')).toBe(false)
  expect(phraseAlert('מזג האוויר מחר: גשום בצפון')).toBe(false)
})

test('only missiles: not when the post also reports attackers', () => {
  expect(onlyMissiles('לפני זמן קצר שוגרו טילים מאיראן לשטח מדינת ישראל')).toBe(true)
  expect(onlyMissiles('שוגרו טילים מאיראן, ובמקביל חדירת מחבלים בצפון')).toBe(false)
  expect(onlyMissiles('חדירת מחבלים בצפון')).toBe(false)
})

test.each([
  'דיווח ראשוני: מחבלים פלשו לאילת, חילופי אש ברחובות העיר',
  'חשש לחדירת מחבלים מהים לאילת',
  'ראשוני: כוחות חיזבאללה פושטים על יישובים בגליל',
  'עשרות מחבלי כוח רדואן חצו את הגבול מלבנון',
  'חוליית חמושים חצתה את הגבול מירדן',
  'פשיטת מחבלים על יישוב בצפון',
])('attackers on the ground: %s', text => {
  expect(reportsInvaders(text)).toBe(true)
  expect(worthJudging(text)).toBe(true)
})

test.each([
  'צה"ל תקף בדרום לבנון והשמיד מבנה ששימש מחבלי חיזבאללה', 'כוחות צה"ל פשטו על כפר בדרום לבנון ועצרו מחבלים',
  'חדירת כלי טיס עוין בגליל', 'שוגרו טילים מאיראן', 'מטוסי קרב חצו את הגבול לעיראק',
])('no attackers on the ground: %s', text => {
  expect(reportsInvaders(text)).toBe(false)
})

test('with both engines out, attackers who come in on the ground send, also from Lebanon', () => {
  expect(phraseAlert('דיווח ראשוני: מחבלים פלשו לאילת')).toBe(true)
  expect(phraseAlert('עשרות מחבלי כוח רדואן חצו את הגבול מלבנון')).toBe(true)
  expect(phraseAlert('נשלל: מחבלים לא חצו את הגבול מלבנון')).toBe(false)
  expect(phraseAlert('תרגיל: מחבלים פלשו לאילת')).toBe(false)
  expect(phraseAlert('ירי לעבר חיילים בדרום לבנון')).toBe(false)
})

test.each(['כוח מלבנון פושט על שלומי', 'פשיטה על מטולה', 'פשטו על קיבוץ בצפון'])('a raid is worth judging, whoever it says is raiding: %s', text => {
  expect(worthJudging(text)).toBe(true)
})
