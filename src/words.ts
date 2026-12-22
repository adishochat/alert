// The free word checks on a post's text.

// Broad on purpose: a post that fails this is never judged.
const HEBREW = /ירי|יריות|יורה|יורים|מחבל|חדיר|חדר|פיגוע|פח"?״?ע|חמוש|גבול|חשוד|חשד|חשש|הסתננ|דקיר|דקר|דריס|נדרס|קפצ|הקפצ|כוחות|כוננות|ראשוני|ביטחוני|בטחוני|נוטרל|נטרול|חוסל|נהרג|הרוג|פצוע|נפצע|נפגע|תקרית|חילופי אש|פתחו באש|נשלל|הוסר|חזל/
const ENGLISH = /shoot|shot|gunm[ae]n|gunfire|militant|terror|attack|infiltrat|border|stab|ramm|armed|wounded|killed|troops/i

const ALARM = /חדירת מחבלים|חדירת חמושים|מחבלים חדרו|מחבל חדר|פיגוע ירי|חשודים חמושים|ירי לעבר (\d+ )?חיילים/
const BLOCKING = /תרגיל|נשלל|הוסר|נעצר|מעצר|לפני שנ|שנים ל|שנה ל|בעזה|רצועת|הקו הצהוב|לבנון|ביירות|הותר לפרסום|כתב אישום|לא מדובר|תחקיר|לוויי|זכרו|נרצח|אזהרה|כוננות/

export function worthJudging(text: string): boolean {
  return HEBREW.test(text) || ENGLISH.test(text)
}

export function hasAlarmPhrase(text: string): boolean {
  return ALARM.test(text)
}

export function phraseAlert(text: string): boolean {
  return hasAlarmPhrase(text) && !BLOCKING.test(text)
}
