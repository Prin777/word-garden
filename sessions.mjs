import { shuffle, groupWords } from "./lib.mjs";
import { sentence } from "./insights.mjs";
export function sessions(db, catalog, legacyIds) {
  function save(s) {
    db.prepare("update sessions set body=?,active=? where id=?").run(
      JSON.stringify(s),
      s.finished ? 0 : 1,
      s.id,
    );
  }
  function nextGroup(s) {
    const map = catalog();
    const candidates = s.queue.map((id) => map.get(id)).filter(Boolean);
    const chosen = groupWords(
      candidates,
      ["type", "cloze", "drill"].includes(s.mode) ? 1 : s.size,
    );
    const ids = chosen.map((w) => w.id);
    s.queue = s.queue.filter((id) => !ids.includes(id));
    s.round++;
    s.recall = ids.length === 1;
    const pair = s.pairs?.[ids[0]];
    if (pair) s.recall = false;
    s.current = {
      left: shuffle(ids),
      right: shuffle(pair ? [...ids, pair] : ids),
      done: [],
      failed: [],
      evaluated: [],
    };
    if (!ids.length) {
      s.finished = true;
      s.current = null;
    }
    save(s);
    return s;
  }
  function publicSession(s) {
    const ids = new Set(s.newIds ?? legacyIds(s.user));
    const map = catalog();
    const { queue, newIds, pairs, ...visible } = s;
    return {
      ...visible,
      prompt:
        s.mode === "cloze" && s.current
          ? sentence(map.get(s.current.left[0]))
          : "",
      upcoming: queue.slice(0, 4),
      remaining: queue.length,
      words: s.current ? s.current.right.map((id) => map.get(id)) : [],
      errorWords: s.errors.map((id) => map.get(id)),
      newCount: s.completed.filter((id) => ids.has(id)).length,
      reviewCount: s.completed.filter((id) => !ids.has(id)).length,
    };
  }

  return { save, nextGroup, publicSession };
}
