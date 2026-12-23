import { expect, test } from 'vitest'
import { hasAlarmPhrase, phraseAlert, worthJudging } from '../src/words.ts'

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

test('ordinary news is not worth judging', () => {
  expect(worthJudging('מזג האוויר מחר: גשום בצפון')).toBe(false)
  expect(worthJudging('Israel central bank holds interest rates')).toBe(false)
  expect(phraseAlert('מזג האוויר מחר: גשום בצפון')).toBe(false)
})
