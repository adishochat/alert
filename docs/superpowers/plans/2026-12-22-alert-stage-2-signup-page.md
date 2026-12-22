# Alert Stage 2: Sign-up Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A public Hebrew page at `alert.shochat.app` where people subscribe with a confirmed address, and the switch from the owner-only list to the public one.

**Architecture:** The stage 1 service serves the page itself, with no framework and no build. Forms are ordinary POSTs that return a finished page. An address waits in the database only until its owner confirms; after that it lives only in Resend. Going public is a change of settings, not of code.

**Tech Stack:** The same as stage 1 (Node 22.18+, TypeScript, `node:sqlite`, vitest, no runtime packages), plus Cloudflare Turnstile (free).

**Spec:** `docs/superpowers/specs/2026-12-22-alert-design.md`, "Sign-up page" and "Mailer". Needs stage 1: `docs/superpowers/plans/2026-12-22-alert-stage-1-alerts.md`.

## Global Constraints

- Everything in stage 1's Global Constraints also applies here.
- The page is in Hebrew, right to left, with the exact strings in Task 2.
- "The page gives the same answer whether or not an address is already subscribed."
- "Unconfirmed addresses are deleted after 48 hours."
- "Sign-up closes at 1,000 subscribers", and "Confirmations are capped at 80 a day".
- Subscriber addresses never appear in logs, errors, health answers, reports or anything sent to an engine.
- Nothing paid. Reaching a free limit closes or slows sign-up and never costs money.

## Review Focus

1. **A mail scanner opens the link in the confirmation email.** Nobody is subscribed until a person presses the button. (Task 3)
2. **The button is pressed twice, or the link is opened again later.** The person sees "נרשמת" again, not an error. (Task 3)
3. **Someone enters another person's address over and over.** That person gets at most 3 emails a day, and never joins. (Task 3)
4. **Resend is down when the link is pressed.** The link still works later, and the page says so. (Task 3)
5. **The page stays open for hours.** The status line keeps telling the truth, and turns red when the service can't be reached. (Task 2)

## File Structure

| File | Responsibility |
|---|---|
| `src/web/copy.ts` | every Hebrew string on the page |
| `src/web/page.ts` | turns a page version into HTML |
| `src/web/routes.ts` | the addresses, limits and headers |
| `src/web/turnstile.ts` | asks Cloudflare whether a person filled in the form |
| `src/signup.ts` | pending addresses, tokens, limits, confirming |
| `src/subscribers.ts` | the public list in Resend: add, count, tidy |
| `src/store.ts`, `src/resend.ts`, `src/settings.ts`, `src/email.ts`, `src/main.ts` | extended |

---

### Task 1: The public list in Resend

**Files:**
- Create: `src/subscribers.ts`
- Modify: `src/resend.ts`, `src/settings.ts`, `.env.example`
- Test: `test/subscribers.test.ts`, `test/resend.test.ts`

**Interfaces:**
- Consumes: `Resend`, `ResendError`, `Clock`, `Settings`.
- Produces:

```ts
// added to Resend
createContact(email: string, segmentId: string): Promise<void>        // POST /contacts {email, unsubscribed: false, segments: [{id}]}
resubscribe(email: string): Promise<void>                             // PATCH /contacts/EMAIL {unsubscribed: false}
addToSegment(email: string, segmentId: string): Promise<void>         // POST /contacts/EMAIL/segments/ID
removeContact(email: string): Promise<void>                           // DELETE /contacts/EMAIL
listContacts(after: string | null): Promise<{ contacts: { id: string; email: string; unsubscribed: boolean }[]; more: boolean }>  // limit 100
contactsUsed(): Promise<number>                                       // GET /usage → contacts.used
// added to Settings
publicSegmentId: string; publicUrl: string; redirectHosts: string[]; signupOpen: boolean
turnstileSiteKey: string; turnstileSecret: string; clientIpHeader: string
// src/subscribers.ts
export const MAX_SUBSCRIBERS = 1000
export class Subscribers {
  constructor(deps: { resend: Resend; segmentId: string; clock: Clock })
  isFull(): Promise<boolean>              // the count is read at most every 5 minutes; an unreadable count means the last known one
  add(email: string): Promise<void>
  tidy(): Promise<number>                 // removes contacts who unsubscribed; returns how many
}
```

- [ ] **Step 1: Write the failing tests** with a fake `Resend`.

```ts
test('a new address is created in the public segment', …)
test('an address that unsubscribed is subscribed again and put in the segment', …)   // contact → unsubscribed: resubscribe, addToSegment
test('an address already subscribed is left subscribed', …)      // no error, still in the segment
test('full at 1,000 and open at 999', …)
test('each add counts at once, before the next reading', …)      // 999, add → full
test('tidy removes only unsubscribed contacts, over several pages', …)
test('an error never contains the address', …)
```

- [ ] **Step 2: Run `npx vitest run test/subscribers.test.ts`.** Expected: FAIL, no module.
- [ ] **Step 3: Implement.** `add` always looks the contact up first, because Resend's documentation doesn't say what creating an existing contact does. The free plan counts every contact, also those who unsubscribed, so `tidy` runs once a day to free their places. It never removes `OWNER_EMAIL`, because the daily check in stage 1 looks for it. The settings above are required only when `SIGNUP_OPEN=1`.
- [ ] **Step 4: Run the tests again (expected: PASS) and commit** with the message `manage the public list`.

---

### Task 2: The page

**Files:**
- Create: `src/web/copy.ts`, `src/web/page.ts`
- Test: `test/page.test.ts`

**Interfaces:**
- Consumes: `escapeHtml`.
- Produces:

```ts
export type Version = 'form' | 'sent' | 'confirm' | 'ok' | 'full' | 'busy' | 'badLink' | 'tryAgain'
export interface PageState {
  version: Version; healthy: boolean; lastReadAt: number | null; now: number
  error?: string; email?: string; token?: string; siteKey: string; nonce: string
}
export function renderPage(s: PageState): string
export function statusLine(healthy: boolean, lastReadAt: number | null, now: number): string
```

**Approved strings.** Copy them exactly into `copy.ts`.

| Where | Text |
|---|---|
| Title, lead | `התראה` · `מייל רק כשקורה אירוע ביטחוני חריג, במקום כל ההתראות של אפליקציות החדשות.` |
| Status, working | `המערכת פעילה. בדיקה אחרונה: לפני 12 שניות` |
| Status, down | `המערכת לא פעילה כרגע ולא יישלחו התראות עד שתחזור.` |
| Form | label `כתובת מייל`, placeholder `name@example.com`, button `הרשמה`, error `הכתובת לא נראית תקינה.` |
| Under the form | `בדרך כלל כמה מיילים בשבוע. נשלח קישור לאישור, וההרשמה מסתיימת אחרי לחיצה עליו.` |
| Sample | `כך זה נראה` · `🔴 דיווח: 4 חמושים ליד גבול סוריה, כוחות הוקפצו` · `לא מאומת · 13:49 · קבינט מדיני ביטחוני` |
| `מתי יישלח מייל` | `חשד לחדירת מחבלים לישראל או ליישוב` · `חמושים שמתקרבים לגבול` · `פיגוע ירי, או פיגוע של כמה מחבלים` · `פיגוע אחר עם הרוגים או פצועים קשה` |
| `מתי לא` | `רקטות, טילים וכטב"מים. לזה יש את אפליקציית פיקוד העורף` · `כוננות, אזהרות ומעצרים` · `דקירה או דריסה של מחבל בודד, אם לא דווח על הרוגים` · `פוליטיקה, פלילים, תאונות ואירועים בחו"ל` |
| `sent` | `נשאר צעד אחד` · `אם הכתובת תקינה, שלחנו אליה מייל עם קישור לאישור. הקישור תקף ל-48 שעות.` · `לא הגיע? כדאי לבדוק בתיקיית הספאם.` |
| `ok` | `נרשמת` · `מעכשיו יישלח מייל כשיקרה אירוע ביטחוני חריג.` · `כדאי לשמור את alert@shochat.app באנשי הקשר, כדי שהמיילים לא יגיעו לספאם.` · `באייפון עם Gmail: כדאי להשתמש באפליקציית Gmail, כדי שהמייל יגיע מיד.` |
| `full` | `ההרשמה סגורה כרגע` · `הרשימה מלאה. אפשר לנסות שוב בהמשך.` |
| `confirm`, from the approved email | `נשארה לחיצה אחת` · `כדי לסיים את ההרשמה להתראות, צריך לאשר שהכתובת הזו שלך.` · button `אישור ההרשמה` |
| Bottom | `חלק מהמיילים יתבררו כשגויים.` `המייל יוצא לפי הדיווח הראשון, לפני אישור רשמי. אם החשש יוסר, יישלח עדכון.` · `זו לא מערכת התרעה רשמית.` `תמיד יש לפעול לפי הנחיות פיקוד העורף.` · `הכתובת משמשת רק לשליחת ההתראות.` `בכל התראה יש קישור להסרה.` · link `הקוד פתוח לכולם ב-GitHub` |

**New strings, not in the approved demo. The owner approves them in step 5.**

| Where | Text |
|---|---|
| `busy` (80 confirmations today, or sign-up not open yet) | `ההרשמה סגורה כרגע` · `אפשר לנסות שוב בהמשך.` |
| `badLink` | `הקישור לא תקף` · `ייתכן שעברו 48 שעות מאז שנשלח. אפשר להירשם שוב.` |
| `tryAgain` | `משהו השתבש` · `אפשר לנסות שוב בעוד כמה דקות.` |
| The person check failed | `לא הצלחנו לוודא שזו לא תוכנה. אפשר לנסות שוב.` |
| Status, other times | `לפני שנייה` · `לפני דקה` · `לפני 2 דקות` |

- [ ] **Step 1: Write the failing tests**

```ts
test.each(versions)('%s shows its strings and no other version\'s', …)
test('the form, sample and lists show only on the form version', …)
test('the system being down keeps the form and turns the status red', …)
test('statusLine counts time', …)          // 1 s 'לפני שנייה', 12 s 'לפני 12 שניות', 60 s 'לפני דקה', 125 s 'לפני 2 דקות'
test('a typed address comes back escaped after an error', …)     // '"><script>' never appears raw
test('the page is lang="he" dir="rtl", and the input has a label', …)
test('the page script turns the status red after two failed readings', …)    // run the script's exported function with a fake fetch
```

- [ ] **Step 2: Run `npx vitest run test/page.test.ts`.** Expected: FAIL, no module.
- [ ] **Step 3: Implement.** Order from top to bottom: title and lead, status, the version's card, sample, the two lists, a wave, the "what to know" band. One column of at most 480px, cards with 14px corners, inputs and buttons 48px high, system fonts, visible focus. A small script reads `/status.json` every 15 seconds. The form works through a normal POST. Colours follow the device:

| | Light | Dark |
|---|---|---|
| page, top to bottom | `#F5F8FC` → `#E1EAF4` | `#070B16` → `#111A2E` |
| card / text / secondary | `#ffffff` / `#0b1320` / `#4b5563` | `#1C1C1E` / `#ffffff` / `#b4bccb` |
| line / button | `#d3dde8` / `#0071EC` | `#333b4c` / `#0974DF` |
| status dot, working / down | `#34C759` / `#FF3B30` | the same |
| down text | `#D70015` | `#FF6961` |
| bottom band, background / text / secondary | `#1F4E5F` / `#EAF2F2` / `#b9d3d8` | `#143a46` / `#EAF2F2` / `#b9d3d8` |

- [ ] **Step 4: Run the tests again (expected: PASS) and commit** with the message `add the sign-up page`.
- [ ] **Step 5: Owner: look at every version,** on a phone and a computer, light and dark, and approve or change the new strings. Give the owner screenshots of all eight versions plus "down".

---

### Task 3: Signing up and confirming

**Files:**
- Create: `src/signup.ts`
- Modify: `src/store.ts` (a new table), `src/email.ts`, `src/health.ts`
- Test: `test/signup.test.ts`, `test/email.test.ts`

**Interfaces:**
- Consumes: `Subscribers`, `Resend.sendEmail`, `layout` (stage 1, Task 11), `Clock`.
- Produces:

```ts
export const LINK_HOURS = 48, CONFIRMATIONS_PER_DAY = 80, PER_ADDRESS_PER_DAY = 3
export function cleanEmail(raw: string): string | null       // trimmed, one plain address, at most 254 characters, domain in lower case
export function renderConfirmation(link: string): { subject: string; html: string; text: string }
export class Signup {
  constructor(deps: { store: Store; resend: Resend; subscribers: Subscribers; clock: Clock; settings: Settings
    notifyOwner: (key: 'confirmations-cap' | 'list-full') => void     // both are added to NoticeKey in src/health.ts
    newToken?: () => string })
  request(email: string): Promise<'sent' | 'full' | 'busy'>
  linkIsGood(token: string): boolean                         // changes nothing
  confirm(token: string): Promise<'ok' | 'badLink' | 'full' | 'tryAgain'>
  cleanUp(): void                                            // hourly
}
```

Table `pending`: `token_hash` (primary key), `email` (nullable), `created_at`, `confirmed_at` (nullable). The token is 32 random bytes in base64url. Only its SHA-256 is stored.

**Opening the link changes nothing.** `GET /confirm?t=…` shows the `confirm` version with a button, and the button POSTs the token. Mail scanners open links, and some run scripts, so the page doesn't press the button by itself.

**No lookup at sign-up.** `request` never checks whether the address is subscribed. It sends the same email either way, so neither the answer nor its timing gives anything away. Confirming twice does no harm.

- [ ] **Step 1: Write the failing tests**

```ts
test('a request stores a hash and emails the link', …)           // the raw token is nowhere in the database
test('the answer comes before the email is sent', …)             // sendEmail never resolves → request still gives 'sent'
test('a subscribed address gets the same answer and email', …)   // and resend.contact is not called
test('opening the link subscribes nobody', …)                    // linkIsGood ×3 → subscribers.add not called
test('confirming adds the address and erases it here', …)        // email null, confirmed_at set
test('confirming again within 48 h says ok and adds nobody twice', …)
test('a link is good at 47 h 59 min and bad at 48 h', …)
test('Resend failing keeps the link good', …)                    // add throws → 'tryAgain'; later → 'ok'
test('the list filling up before confirming gives full', …)
test('the 81st confirmation of a UTC day gives busy and tells the owner once', …)   // Resend's day is UTC
test('a fourth email to one address in 24 h is not sent, with the same answer', …)
test('cleanUp deletes everything 48 h old', …)
test.each(['a@b', 'a b@c.co', 'a@b.co,c@d.co', 'a@b.co\nBcc: x@y.co', ''])('refuses %j', …)
test('the confirmation email has the approved copy', …)
  // subject 'אישור הרשמה להתראה'; hidden preview 'נשארה לחיצה אחת לסיום ההרשמה'; heading 'נשארה לחיצה אחת';
  // 'כדי לסיים את ההרשמה להתראות, צריך לאשר שהכתובת הזו שלך.'; button 'אישור ההרשמה';
  // 'הקישור תקף ל-48 שעות. אם לא נרשמת, אפשר להתעלם מהמייל הזה ולא יישלח דבר נוסף.'; no unsubscribe link
```

- [ ] **Step 2: Run `npx vitest run test/signup.test.ts test/email.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.** The email is tried three times, after 0, 2 and 10 seconds, with the idempotency key `confirm/<token hash>`. The daily count is kept in `store.setValue`, so a restart doesn't reset it.
- [ ] **Step 4: Run the tests again (expected: PASS) and commit** with the message `add sign-up with confirmation`.

---

### Task 4: The addresses, the limits and Turnstile

**Files:**
- Create: `src/web/routes.ts`, `src/web/turnstile.ts`
- Modify: `src/main.ts`, `.env.example`, `README.md`
- Test: `test/routes.test.ts`, `test/turnstile.test.ts`

**Interfaces:**
- Consumes: `Route`, `makeServer`, `Signup`, `renderPage`, and the health answer from stage 1, Task 13.
- Produces:

```ts
export type CheckPerson = (token: string, ip: string) => Promise<boolean>     // false on a refusal, an error or after 5 s
export function makeTurnstile(secret: string, fetchImpl?: typeof fetch): CheckPerson
export function webRoutes(deps: { settings: Settings; signup: Signup; health: () => HealthAnswer
  checkPerson: CheckPerson; clock: Clock }): Route[]
```

| Address | Does |
|---|---|
| `GET /` | `form`; `full` or `busy` when sign-up is closed |
| `POST /subscribe` | per-IP limit, address check, Turnstile, then `signup.request` |
| `GET /confirm?t=` | `confirm` or `badLink` |
| `POST /confirm` | `signup.confirm` |
| `GET /status.json` | `{"healthy":true,"lastReadSecondsAgo":12}` and nothing else |
| any address on a host in `REDIRECT_HOSTS` (`alerts.shochat.app`) | 301 to the same path on `PUBLIC_URL` |

- [ ] **Step 1: Write the failing tests**

```ts
test('the sixth sign-up from one IP within an hour gets 429 and the tryAgain version', …)
test('IPv6 addresses count by their first 64 bits', …)
test('the IP comes from the named header, and from the connection when no header is set', …)
test('a failed person check keeps the typed address and sends nothing', …)
test('Turnstile being unreachable refuses, and does not let everyone in', …)
test('with sign-up closed, POST /subscribe sends nothing', …)
test('alerts. forwards to alert. and keeps the path and query', …)
test('a body over 4 KB gets 413', …)
test('every page has the safety headers', …)
  // Content-Security-Policy: default-src 'none'; script and frame only challenges.cloudflare.com and this page's nonce; form-action 'self'
  // Referrer-Policy: no-referrer (the link holds a token); Cache-Control: no-store; X-Content-Type-Options: nosniff
test('no log line contains an address or a token', …)      // run a whole sign-up and search the captured log
```

- [ ] **Step 2: Run `npx vitest run test/routes.test.ts test/turnstile.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Turnstile: POST `secret`, `response` and `remoteip` to `https://challenges.cloudflare.com/turnstile/v0/siteverify`. IP counts live in memory only. `README.md` explains the new settings, and that `CLIENT_IP_HEADER` may be set only when a proxy you control sets that header.
- [ ] **Step 4: Run `npx vitest run && npm run typecheck` (expected: all pass) and commit** with the message `serve the sign-up page`.
- [ ] **Step 5: Try it in a browser in log mode** with Cloudflare's published test keys (site key `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`). Sign up, take the link from the log-mode mail output, open it, and press the button. Expected: `sent`, `confirm`, `ok`.

---

### Task 5: Put the page online, still closed

**Files:** none here. Changes in the owner's private dashboard repository, as its own pull request.

- [ ] **Step 1: Prepare the pull request there.** Its architecture document says how. It needs: the proxy block for `alert.shochat.app` to pass every address and set the visitor's IP in one header; the same block to answer for `alerts.shochat.app`; and the document update. **Nothing changes there without the owner's OK.**
- [ ] **Step 2: Owner: add the DNS record for `alerts`** and install the parts that are installed by hand. Check: `https://alerts.shochat.app` lands on `https://alert.shochat.app`.
- [ ] **Step 3: Owner: create a Turnstile widget** (free) for `alert.shochat.app` in Cloudflare, and put `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET` in the service's settings, with `PUBLIC_URL`, `REDIRECT_HOSTS`, `CLIENT_IP_HEADER`, `RESEND_PUBLIC_SEGMENT_ID` and `SIGNUP_OPEN=0`.
- [ ] **Step 4: Owner: set Resend's unsubscribe page.** The unsubscribe link opens Resend's own page. Its text and colours can be changed, but it can't send people to ours, so the approved "Unsubscribed" version lives there. In Resend: Settings → Unsubscribe Page. Title `הסרה מהתראה`. Description `אחרי ההסרה לא יישלחו עוד מיילים. אפשר להירשם שוב בכל רגע ב-alert.shochat.app`. Background `#F5F8FC`, text `#0b1320`, accent `#0071EC`. The "Powered by Resend" line stays, because removing it costs money.
- [ ] **Step 5: Merge with the owner's approval and check.** The page opens with `ההרשמה סגורה כרגע` and a working status line. `/ready` and `/health` still answer 200.

---

### Task 6: Open to the public

**Files:**
- Modify: `src/settings.ts`
- Test: `test/settings.test.ts`

- [ ] **Step 1: Check the gates**

| Gate | Where it's proved |
|---|---|
| The replay passed | stage 1, Task 15 |
| The trial week passed and the owner is happy with it | stage 1, Task 18 |
| The owner approved the page and the new strings | Task 2 |

Two known risks stay open and block nothing: Telegram could block the server, and Claude could be limited under its plan's terms. If Claude has to stop, set its dial to 0 in `config/judge.json` and Gemini judges alone.

- [ ] **Step 2: Keep sign-up closed while alerts go to another list.** In `test/settings.test.ts`: `signup stays closed while alerts go to another list` → `readSettings` with `SIGNUP_OPEN=1` and different `RESEND_SEGMENT_ID` and `RESEND_PUBLIC_SEGMENT_ID` gives `signupOpen: false`. The service logs why. Run it, see it fail, implement it, run `npx vitest run` (expected: all pass), and commit with the message `keep sign-up closed until alerts use the public list`.
- [ ] **Step 3: Owner: move the alerts to the public list first.** Add your own address to the `public` segment, set `RESEND_SEGMENT_ID` to it, and restart. Only you are on it, so nothing else changes. Check: `npm run test-alert`, run with your OK, arrives.
- [ ] **Step 4: Owner: set `SIGNUP_OPEN=1` and restart.** Sign up with a second address of your own, confirm it, and run `npm run test-alert`: both get it. Do it at once, because the command refuses a list of more than two. Then unsubscribe the second one, look at Resend's page, and sign up again. Check: each step shows its page, and in Resend the second address is subscribed again.
- [ ] **Step 5: Watch the first week.** Each day, look at the number of subscribers, the confirmations used, and Resend's complaint and bounce numbers. **Going back is one setting:** `SIGNUP_OPEN=0` closes sign-up, and `RESEND_SEGMENT_ID` set back to `trial` sends alerts only to the owner.
