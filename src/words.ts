// The free word checks on a post's text.

// Broad on purpose: a post that fails these is never judged.
const HEBREW = [
  // An attack
  /ירי|יריות|יורה|יורים|מחבל|חדיר|חדר|פיגוע|פח"?״?ע|חמוש|גבול|חשוד|חשד|חשש|הסתננ|דקיר|דקר|דריס|נדרס|קפצ|הקפצ|כוחות|כוננות|ראשוני|ביטחוני|בטחוני|נוטרל|נטרול|חוסל|נהרג|הרוג|פצוע|נפצע|נפגע|תקרית|חילופי אש|פתחו באש|נשלל|הוסר|חזל/,
  // A regime that falls, or a wide attack. The police (משטרה) are no regime (משטר).
  /משטר(?!ה|ת)|שלטון|הפיכה|נמלט|קרס|קריס|מתקפ|שיגור|שוגר|בליסטי|מטח|אזעק|החיץ/,
  // Something extreme of any other kind
  /חסרת? תקדים|מצב חירום|מצב מיוחד|התנקש|גרעיני|כימי|ביולוגי|קרינה|נחטפ|נחטף|חטיפ|השתלט|פיצוץ|פיצוצ|התפוצצ|עשרות|מאות|המוני|פלישה|פלש|מתקפת סייבר|הפסקת חשמל/,
]
const ENGLISH = [
  /shoot|shot|gunm[ae]n|gunfire|militant|terror|attack|infiltrat|border|stab|ramm|armed|wounded|killed|troops/i,
  /regime|\bcoup\b|overthr|toppl|\bflee|\bfled\b|missile|barrage|invasion/i,
  /unprecedented|state of emergency|assassinat|nuclear|chemical|radiation|hijack|kidnap|explosion|blast|dozens|hundreds|blackout/i,
]

const ALARM = /חדירת מחבלים|חדירת חמושים|מחבלים חדרו|מחבל חדר|חשודים חמושים|ירי לעבר (\d+ )?חיילים|המשטר נפל|משטרו של \S+( \S+)? נפל|שוגרו טילים מאיראן/
const BLOCKING = /תרגיל|נשלל|הוסר|נעצר|מעצר|לפני שנ|שנים ל|שנה ל|בעזה|רצועת|הקו הצהוב|לבנון|ביירות|הותר לפרסום|כתב אישום|לא מדובר|תחקיר|לוויי|זכרו|נרצח|אזהרה|כוננות/

export function worthJudging(text: string): boolean {
  return [...HEBREW, ...ENGLISH].some(words => words.test(text))
}

export function hasAlarmPhrase(text: string): boolean {
  return ALARM.test(text)
}

export function phraseAlert(text: string): boolean {
  return hasAlarmPhrase(text) && !BLOCKING.test(text)
}
