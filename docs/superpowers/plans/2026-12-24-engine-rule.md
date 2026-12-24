# The new engine rule: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The engine alerts for the four kinds of events in the spec, and for nothing else.

**Architecture:** The rule lives in one file of instructions, `prompts/judge.txt`. Around it: three new areas that keep the new kinds of events apart,
more background so that a second community is judged with the first in sight, and more words in the free check. The replay proves it on past
events, and on past hours with made-up posts added.

**Tech stack:** Node 22 with TypeScript run directly, vitest, SQLite. No new dependency.

**Spec:** [2026-12-24-engine-rule-design.md](../specs/2026-12-24-engine-rule-design.md)

## Global constraints

- The event memory (`src/events.ts`), the email, the mailer, the page, the sources, the pace, the caps and both dials don't change.
- The database's structure doesn't change.
- Nothing in the repository says who the alert is for.
- A case is never changed to make it pass. At most 2,200 calls to Claude in all.

## Review focus

- An event of a new area while another event of unknown area is open: it may join that one for 10 minutes, as every area does today.
- A second community reported in the same batch as the first: must alert (Task 4, `two-communities-5`).
- Several channels repeating the one community: must not alert (Task 4, `tekoa`, `one-community-repeated`).
- A barrage half an hour before an infiltration: two emails (Task 1).
- "משטרה" in ordinary crime news: must not pass the word check because of `משטר` (Task 2).

## Task 1: areas and background

**Files:** `src/judge.ts` (`AREAS`), `src/store.ts` (`Area`, `background`), tests in `test/judge.test.ts`, `test/store.test.ts`, `test/events.test.ts`

**Produces:** `Area` also holds `'neighbor' | 'whole_country' | 'other'`; `Store.background` returns up to 40 posts.

- [ ] Failing tests: `readHits` keeps each of the three areas; the schema's `area` list ends `"center","neighbor","whole_country","other","unknown"`;
  background is the newest 40. In the event memory: a `neighbor` email and then `new` in `north` 20 minutes later gives two first emails;
  `whole_country` and then `gaza_border` gives two; a second `new` in `whole_country` gives one.
- [ ] Run them, see them fail, implement, see them pass, commit.

## Task 2: the words

**Files:** `src/words.ts`, `test/words.test.ts`

- [ ] Failing tests, with the channels' real posts: worth judging are 7 Oct 06:33, 8 Dec 2024 04:44 and 05:07, 1 Oct 2024 19:31; not worth judging are
  police news and the weather. `phraseAlert` is true for "המשטר נפל", "משטרו של אסד נפל" and "שוגרו טילים מאיראן", and false for a post whose only phrase is
  "פיגוע ירי".
- [ ] Implement the lists of the spec. `משטר` is `משטר(?!ה|ת)`. Commit.

## Task 3: the instructions

**Files:** `prompts/judge.txt`

- [ ] Put in the spec's text word for word, and its changes to `new`, `bigger` and `area`. No unit test can judge it; Task 5 does. Commit.

## Task 4: the cases

**Files:** `replay/cases.json`, `replay/score.ts` (`Case`, `readCases`), `replay/run.ts`, `test/replay.test.ts`

**Produces:** a case may have `added`, a list of `{ source, at, text }`. `readCases` turns them into `Case.added: Post[]` with the ids `added-1`, `added-2` and
so on, and an empty `url`. The replay mixes them with the window's real posts by time.

- [ ] Failing tests: `readCases` reads `added`; a run asks about an added post, in its place by time, and the case passes with the email about it; the
  real file has the names and times of the spec.
- [ ] Implement, and write the cases: those of the spec's tables, and with made-up posts in ordinary hours `two-communities-5`, `two-communities-40`,
  `chemical`, `assassination`, `army-moves`, `three-cities` (must send), and `one-community-repeated`, `community-and-road`, `big-news`,
  `unprecedented-warning` (must not). Commit.

## Task 5: measure

- [ ] All cases once with Claude. Fix the instructions where they fail, and run all of them again.
- [ ] The must-send cases, `tekoa` and the made-up ones twice more, with new answers.
- [ ] The two ordinary weeks. Read every alert.
- [ ] Gemini, as far as it can be reached.

## Task 6: texts, review, pull request

**Files:** `README.md`, `docs/decisions.md`, both specs

- [ ] The rule in the README and a pointer in the first spec; the choices and the results in `docs/decisions.md` and the new spec.
- [ ] The whole suite and the type check. Review the whole change against the spec. Open the pull request, and don't merge it.
