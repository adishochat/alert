// The free word checks on a post's text.

// Broad on purpose: a post that fails these is never judged.
const HEBREW = [
  // An attack
  /ירי|יריות|יורה|יורים|מחבל|חדיר|חדר|פיגוע|פח"?״?ע|חמוש|גבול|חשוד|חשד|חשש|הסתננ|דקיר|דקר|דריס|נדרס|קפצ|הקפצ|כוחות|כוננות|ראשוני|ביטחוני|בטחוני|נוטרל|נטרול|חוסל|נהרג|הרוג|פצוע|נפצע|נפגע|תקרית|חילופי אש|פתחו באש|נשלל|הוסר|חזל/,
  // A regime that falls, or a wide attack. The police (משטרה) are no regime (משטר).
  /משטר(?!ה|ת)|שלטון|הפיכה|נמלט|קרס|קריס|מתקפ|שיגור|שוגר|בליסטי|מטח|אזעק|החיץ/,
  // Something extreme of any other kind
  /חסרת? תקדים|מצב חירום|מצב מיוחד|התנקש|גרעיני|כימי|ביולוגי|קרינה|נחטפ|נחטף|חטיפ|השתלט|פיצוץ|פיצוצ|התפוצצ|עשרות|מאות|המוני|פלישה|פלש|פושט|פשטו|פשיט|מתקפת סייבר|הפסקת חשמל/,
]
const ENGLISH = [
  /shoot|shot|gunm[ae]n|gunfire|militant|terror|attack|infiltrat|border|stab|ramm|armed|wounded|killed|troops/i,
  /regime|\bcoup\b|overthr|toppl|\bflee|\bfled\b|missile|barrage|invasion/i,
  /unprecedented|state of emergency|assassinat|nuclear|chemical|radiation|hijack|kidnap|explosion|blast|dozens|hundreds|blackout/i,
]

const MISSILES = /שוגרו טילים מאיראן/
const ALARM = /חדירת מחבלים|חדירת חמושים|מחבלים חדרו|מחבל חדר|חשודים חמושים|ירי לעבר (\d+ )?חיילים|המשטר נפל|משטרו של \S+( \S+)? נפל|שוגרו טילים מאיראן/
const BLOCKING = /תרגיל|נשלל|הוסר|נעצר|מעצר|לפני שנ|שנים ל|שנה ל|בעזה|רצועת|הקו הצהוב|הותר לפרסום|כתב אישום|לא מדובר|תחקיר|לוויי|זכרו|נרצח|אזהרה|כוננות/
// Israel's forces are there. Attackers can come from there, too.
const IN_LEBANON = /לבנון|ביירות/

export function worthJudging(text: string): boolean {
  return [...HEBREW, ...ENGLISH].some(words => words.test(text))
}

export function hasAlarmPhrase(text: string): boolean {
  return ALARM.test(text) || reportsInvaders(text)
}

// Attackers who come in on the ground. Not a drone that does, nor Israel's own forces.
const INVADERS = String.raw`(?:מחבלים|מחבלי|מחבל|חמושים|חוליית|חוליה|חיזבאללה|חמאס|רדואן)`
const INVADING = [
  // "מחבלים פלשו", with at most two words between them
  new RegExp(String.raw`${INVADERS}(?: [^\s,.:;]+){0,2} (?:חדרו|חדר|חדרה|פלשו|פלש|פולשים|פשטו|פושטים|חצו|חצתה|חצה|הסתננו|הסתננה)(?![א-ת])`),
  new RegExp(String.raw`(?:חדירת|חדירה של|פלישת|פלישה של|פשיטת|פשיטה של|הסתננות|הסתננות של) (?:\S+ )?${INVADERS}`),
]

export function reportsInvaders(text: string): boolean {
  return INVADING.some(words => words.test(text))
}

// Whether missiles from Iran are all that it reports.
export function onlyMissiles(text: string): boolean {
  return MISSILES.test(text) && !hasAlarmPhrase(text.replace(new RegExp(MISSILES, 'g'), ''))
}

export function phraseAlert(text: string): boolean {
  return hasAlarmPhrase(text) && !BLOCKING.test(text) && (reportsInvaders(text) || !IN_LEBANON.test(text))
}
