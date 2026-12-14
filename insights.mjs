import { day } from "./lib.mjs";
export const modes = ["spell", "listen", "type", "cloze"];
export function target(limit, n) {
  return Math.min(limit, n > 100 ? 0 : n > 60 ? 10 : n > 30 ? 15 : 20);
}
export function insights(db, uid, words) {
  const days = new Map(),
    errors = new Map(),
    today = day();
  const rows = db
    .prepare(
      "select a.*,date(time,'+8 hours') as date from attempts a where user=? order by time,rowid",
    )
    .iterate(uid);
  for (const r of rows) {
    const d = days.get(r.date) || { count: 0, seconds: 0, correct: 0 };
    const t = Date.parse(r.time);
    d.seconds += d.last && t - d.last < 120000 ? (t - d.last) / 1000 : 8;
    d.last = t;
    d.count++;
    d.correct += r.correct;
    days.set(r.date, d);
    if (!words.has(r.word)) continue;
    const item = errors.get(r.word) || {
      id: r.word,
      word: words.get(r.word).word,
      total: 0,
      run: 0,
      pairs: {},
      dates: new Set(),
    };
    if (!r.correct) {
      item.total++;
      item.run++;
      item.dates.add(r.date);
      if (r.chosen !== r.word && words.has(r.chosen))
        item.pairs[r.chosen] = (item.pairs[r.chosen] || 0) + 1;
      if (r.date === today) item.today = true;
      errors.set(r.word, item);
    } else {
      item.run = 0;
      item.success = r.date;
    }
    if (item.run >= 2) item.consecutive = true;
  }
  const ago = (n) => day(new Date(Date.now() - n * 86400000));
  let streak = days.has(today) ? 0 : 1,
    start = streak;
  while (days.has(ago(streak))) streak++;
  const week = Array.from({ length: 7 }, (_, i) => {
    const date = ago(6 - i);
    const { count = 0, seconds = 0, correct = 0 } = days.get(date) || {};
    return { date, count, seconds: Math.round(seconds), correct };
  });
  const mistakes = [...errors.values()]
    .map(({ dates, pairs, ...e }) => {
      const [pair, times] =
        Object.entries(pairs).sort((a, b) => b[1] - a[1])[0] || [];
      return {
        ...e,
        pair: Number(pair) || null,
        times,
        other: words.get(Number(pair))?.word,
        frequent: e.total >= 3,
        long: dates.size >= 3 && [...dates].at(-1) >= ago(7),
        confused: !!pair,
      };
    })
    .sort((a, b) => b.total - a.total);
  const mastery = db
    .prepare(
      "select mode,count(*) learned,sum(case when json_extract(card,'$.stability')>=21 and json_extract(card,'$.due')>? then 1 else 0 end) mastered from states where user=? group by mode",
    )
    .all(new Date().toISOString(), uid);
  return { week, streak: streak - start, mistakes, mastery };
}
export function sentence(w) {
  const text = String(w.example || "").trim(),
    i = text.toLowerCase().indexOf(w.word.toLowerCase());
  const prompt =
    i < 0
      ? ""
      : text.replaceAll(
          new RegExp(
            "(?<![a-z0-9])" +
              w.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
              "(?![a-z0-9])",
            "gi",
          ),
          "____",
        );
  return prompt === text ? "" : prompt;
}
