import { sessions as sessionStore } from "./sessions.mjs";
import { insights, modes, target, sentence } from "./insights.mjs";
import { initialize } from "./storage.mjs";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { day, review } from "./lib.mjs";
const root = path.dirname(fileURLToPath(import.meta.url));
process.chdir(root);
const data = process.env.DATA_DIR || path.join(root, "data");
fs.mkdirSync(data, { recursive: true });
const db = new DatabaseSync(path.join(data, "learning.sqlite"));
const { catalog, all, dueWords } = initialize(db, data);
const audioMode = process.env.WORD_AUDIO_MODE || "original";
const generateAudio = process.argv.includes("--generate-piper");
const piper = await import("./piper.mjs");
const batchDir = path.join(data, "piper-media");
let worker;

if (generateAudio) {
  const words = all();
  let created = 0;
  let generator;
  await fs.promises.mkdir(batchDir, { recursive: true });
  try {
    for (const [index, word] of words.entries()) {
      const file = path.join(batchDir, piper.audioName(word));
      if (!fs.existsSync(file)) {
        generator ??= await piper.createPiper(root);
        const audio = await generator.synthesize(word.word.trim());
        const temporary = file + "." + randomUUID() + ".tmp";
        try {
          await fs.promises.writeFile(temporary, audio);
          await fs.promises.rename(temporary, file);
        } finally {
          await fs.promises.rm(temporary, { force: true });
        }
        created++;
      }
      if ((index + 1) % 100 === 0)
        console.log(`Piper: ${index + 1}/${words.length}`);
    }
    console.log(
      `Piper: ${words.length} words ready, ${created} WAV files generated.`,
    );
  } finally {
    generator?.close();
  }
}

async function pronunciation(id, res, source = audioMode) {
  const word = catalog().get(id);
  if (!word) return res.writeHead(404).end();
  if (
    ["auto", "original"].includes(source) &&
    word.audio &&
    path.basename(word.audio) === word.audio &&
    fs.existsSync(path.join(data, "media", word.audio))
  )
    return res
      .writeHead(302, { Location: "/media/" + encodeURIComponent(word.audio) })
      .end();
  if (source === "original") return res.writeHead(404).end();
  const file = path.join(batchDir, piper.audioName(word));
  let audio;
  if (source !== "live" && fs.existsSync(file))
    audio = await fs.promises.readFile(file);
  else if (source === "batch") return res.writeHead(404).end();
  else {
    try {
      worker ??= piper.createPiper(root);
      audio = await (await worker).synthesize(word.word.trim());
    } catch (err) {
      worker = undefined;
      throw err;
    }
    if (source !== "live") {
      await fs.promises.mkdir(batchDir, { recursive: true });
      const tmp = file + randomUUID();
      await fs.promises.writeFile(tmp, audio);
      await fs.promises.rename(tmp, file);
    }
  }
  res.writeHead(200, {
    "Content-Type": "audio/wav",
    "Cache-Control": "private,max-age=3600",
  });
  res.end(audio);
}
const user = (id) => {
  const u = db
    .prepare("select * from users where id=? and active=1")
    .get(Number(id));
  if (!u) throw Error("用户不存在");
  u.smart = !!db.prepare("select smart from preferences where user=?").get(u.id)
    ?.smart;
  return u;
};
function eligible(id, mode, source) {
  const w = catalog().get(id);
  if (!w) return false;
  if (mode === "cloze") return !!sentence(w);
  if (mode !== "listen") return true;
  if (source === "original")
    return !!w.audio && fs.existsSync(path.join(data, "media", w.audio));
  if (source === "batch")
    return fs.existsSync(path.join(batchDir, piper.audioName(w)));
  return true;
}
function missing(uid, mode, ids) {
  const known = stateMap(uid, mode);
  const backlog = db
    .prepare("select distinct word from states where user=? order by word")
    .all(uid)
    .map((r) => r.word);
  return [...new Set([...backlog, ...ids])].filter((id) => !known.has(id));
}
function available(uid, mode, ids, source, guided) {
  const list = missing(uid, mode, ids).filter((id) =>
    eligible(id, mode, source),
  );
  const previous = modes[modes.indexOf(mode) - 1];
  if (!guided || !previous) return list;
  const progress = stateMap(uid, previous);
  const recognized = previous === "listen" ? stateMap(uid, "spell") : null;
  return list.filter(
    (id) =>
      progress.get(id)?.seen ||
      (previous === "listen" &&
        !eligible(id, previous, source) &&
        recognized.get(id)?.seen),
  );
}
function plan(u) {
  let p = db
    .prepare("select ids from plans where user=? and date=?")
    .get(u.id, day());
  if (p) return JSON.parse(p.ids);
  const prior = db
    .prepare("select ids from plans where user=? order by date desc limit 1")
    .get(u.id);
  const seen = new Set(
    db
      .prepare("select distinct word from states where user=?")
      .all(u.id)
      .map((x) => x.word),
  );
  const pending = prior
    ? JSON.parse(prior.ids).filter((id) => !seen.has(id))
    : [];
  const ids = [
    ...pending,
    ...all()
      .map((w) => w.id)
      .filter((id) => !seen.has(id) && !pending.includes(id)),
  ].slice(
    0,
    u.smart
      ? target(
          u.target,
          modes.reduce((n, m) => n + dueWords(u.id, m).length, 0),
        )
      : u.target,
  );
  db.prepare("insert into plans values(?,?,?)").run(
    u.id,
    day(),
    JSON.stringify(ids),
  );
  return ids;
}
function stateMap(uid, mode) {
  return new Map(
    db
      .prepare("select * from states where user=? and mode=?")
      .all(uid, mode)
      .map((s) => [s.word, s]),
  );
}
const { save, nextGroup, publicSession } = sessionStore(db, catalog, (id) =>
  plan(user(id)),
);
async function body(req) {
  let str = "";
  for await (const chunk of req) {
    str += chunk;
    if (str.length > 100000) throw Error("请求过大");
  }
  return str ? JSON.parse(str) : {};
}
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
};
async function api(req, url) {
  const b = req.method === "GET" ? {} : await body(req);
  const p = url.pathname;
  if (p === "/api/users" && req.method === "GET")
    return db.prepare("select * from users where active=1").all();
  if (p === "/api/users" && req.method === "POST") {
    const name = String(b.name || "")
      .trim()
      .slice(0, 40);
    if (!name) throw Error("请填写用户名称");
    if (b.id) {
      user(b.id);
      db.prepare("update users set name=? where id=?").run(name, b.id);
    } else db.prepare("insert into users(name) values(?)").run(name);
    return { ok: true };
  }
  const u = user(url.searchParams.get("user") || b.user || 1);
  if (p === "/api/settings") {
    if (
      !Number.isInteger(b.target) ||
      b.target < 1 ||
      b.target > 100 ||
      !Number.isInteger(b.size) ||
      b.size < 5 ||
      b.size > 10
    )
      throw Error("每日新词需为 1–100，每组数量需为 5–10");
    db.prepare("update users set target=?,size=? where id=?").run(
      b.target,
      b.size,
      u.id,
    );
    if (typeof b.smart === "boolean")
      db.prepare("insert or replace into preferences values(?,?)").run(
        u.id,
        Number(b.smart),
      );
    return { ok: true };
  }
  if (p === "/api/audio-default")
    return { source: process.env.WORD_AUDIO_MODE || "auto" };
  if (p === "/api/dashboard") {
    const source = url.searchParams.get("source");
    const ids = plan(u);
    const today = db
      .prepare("select distinct word from states where user=? and seen=?")
      .all(u.id, day())
      .map((x) => x.word);
    const sessions = db
      .prepare("select body from sessions where user=? and active=1")
      .all(u.id)
      .map((x) => JSON.parse(x.body));
    const due = Object.fromEntries(
      modes.map((m) => [
        m,
        dueWords(u.id, m).filter((w) => eligible(w.id, m, source)).length,
      ]),
    );
    const info = insights(db, u.id, catalog());
    const pending = Object.fromEntries(
      modes.map((m) => [m, available(u.id, m, ids, source, false).length]),
    );
    return {
      ...info,
      pending,
      recommended:
        modes.find((m) => due[m]) ||
        modes.find(
          (m) => pending[m] && available(u.id, m, ids, source, true).length,
        ),
      audioMode,
      user: u,
      ids,
      done: ids.filter((id) => today.includes(id)).length,
      due,
      sessions,
      total: catalog().size,
    };
  }
  if (p === "/api/words") {
    const mode = url.searchParams.get("mode") || "spell";
    const states = stateMap(u.id, mode),
      ids = plan(u);
    let words = all();
    const scope = url.searchParams.get("scope");
    if (scope === "new") words = words.filter((w) => ids.includes(w.id));
    if (scope === "review") words = dueWords(u.id, mode);
    const q = url.searchParams.get("q")?.toLowerCase();
    if (q)
      words = words.filter((w) =>
        `${w.word} ${w.core} ${w.chinese}`.toLowerCase().includes(q),
      );
    const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
    return words.slice(offset, offset + 100).map((w) => ({
      ...w,
      errors: states.get(w.id)?.errors || 0,
      learned: !!states.get(w.id),
    }));
  }
  if (p === "/api/word" && req.method === "POST") {
    const row = db.prepare("select body from words where id=?").get(b.id);
    if (!row) throw Error("单词不存在");
    const w = JSON.parse(row.body);
    for (const key of ["core", "ipa", "chinese", "english"])
      if (typeof b[key] === "string") w[key] = b[key].trim().slice(0, 10000);
    if (!w.core) throw Error("核心释义不能为空");
    db.prepare("update words set body=? where id=?").run(
      JSON.stringify(w),
      w.id,
    );
    catalog().set(w.id, w);
    return { ok: true };
  }
  if (p === "/api/session" && req.method === "POST") {
    if (![...modes, "drill"].includes(b.mode)) throw Error("未知模式");
    const prior = db
      .prepare("select body from sessions where user=? and mode=? and active=1")
      .all(u.id, b.mode)
      .find(
        (r) =>
          b.mode !== "drill" ||
          (JSON.parse(r.body).filter || "all") === (b.filter || "all"),
      );
    if (prior) return publicSession(JSON.parse(prior.body));
    const drill = b.mode === "drill";
    const mistakes = drill
      ? insights(db, u.id, catalog()).mistakes.filter(
          (e) => !b.filter || b.filter === "all" || e[b.filter],
        )
      : [];
    const pairs = Object.fromEntries(
      mistakes
        .filter(
          (e) =>
            e.pair && catalog().get(e.id).core !== catalog().get(e.pair).core,
        )
        .map((e) => [e.id, e.pair]),
    );
    const newIds = drill
      ? []
      : available(u.id, b.mode, plan(u), b.source, b.guided).slice(
          0,
          Math.max(u.target, plan(u).length),
        );
    const queue = drill
      ? mistakes.map((e) => e.id)
      : [...dueWords(u.id, b.mode).map((w) => w.id), ...newIds];
    const s = {
      id: randomUUID(),
      pairs,
      newIds,
      user: u.id,
      mode: b.mode,
      size: u.size,
      filter: b.filter || "all",
      queue: [...new Set(queue)].filter((id) => eligible(id, b.mode, b.source)),
      round: 0,
      current: null,
      finished: false,
      correct: 0,
      graded: 0,
      errors: [],
      completed: [],
      retry: [],
    };
    db.prepare("insert into sessions values(?,?,?,?,1)").run(
      s.id,
      u.id,
      s.mode,
      JSON.stringify(s),
    );
    return publicSession(nextGroup(s));
  }
  if (p === "/api/next") {
    const row = db
      .prepare("select body from sessions where id=? and user=?")
      .get(b.session, u.id);
    if (!row) throw Error("练习不存在");
    const s = JSON.parse(row.body);
    if (s.finished) return publicSession(s);
    if (s.current.done.length !== s.current.left.length)
      throw Error("请先完成本组");
    for (const id of s.retry) {
      if (!s.queue.includes(id)) s.queue.push(id);
    }
    s.retry = [];
    return publicSession(nextGroup(s));
  }
  if (p === "/api/answer") {
    if (typeof b.attempt !== "string" || b.attempt.length > 100)
      throw Error("作答标识无效");
    const row = db
      .prepare("select body from sessions where id=? and user=?")
      .get(b.session, u.id);
    if (!row) throw Error("练习不存在");
    const s = JSON.parse(row.body);
    const prev = db.prepare("select * from attempts where id=?").get(b.attempt);
    if (prev) {
      if (
        prev.session !== s.id ||
        prev.word !== b.word ||
        prev.chosen !== b.chosen ||
        db.prepare("select value from typed_answers where id=?").get(b.attempt)
          ?.value !== b.typed
      )
        throw Error("作答标识冲突");
      return { ...publicSession(s), answerCorrect: !!prev.correct };
    }
    const c = s.current;
    if (s.recall && typeof b.typed !== "string") throw Error("请输入单词");
    if (
      s.finished ||
      !c ||
      !c.left.includes(b.word) ||
      !c.right.includes(b.chosen) ||
      c.done.includes(b.word) ||
      c.done.includes(b.chosen)
    )
      throw Error("本题状态已变化，请刷新");
    if (!s.recall && b.typed != null) throw Error("请配对");
    const expected = catalog().get(b.word).word;
    const correct =
        b.typed != null
          ? String(b.typed).trim().toLowerCase() ===
            expected.trim().toLowerCase()
          : b.word === b.chosen,
      n = c.right.length - c.done.length,
      now = new Date();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("insert into attempts values(?,?,?,?,?,?,?,?)").run(
        b.attempt,
        u.id,
        s.id,
        b.word,
        b.chosen,
        Number(correct),
        n,
        now.toISOString(),
      );
      if (b.typed != null)
        db.prepare("insert into typed_answers values(?,?)").run(
          b.attempt,
          b.typed.slice(0, 256),
        );
      let old = db
        .prepare("select * from states where user=? and word=? and mode=?")
        .get(u.id, b.word, s.mode);
      const first = !c.evaluated.includes(b.word);
      let card = old ? JSON.parse(old.card) : null;
      let errors = old?.errors || 0;
      if (!correct) {
        errors++;
        if (!c.failed.includes(b.word)) c.failed.push(b.word);
        if (!s.errors.includes(b.word)) s.errors.push(b.word);
      }
      if (first && (!correct || n > 1 || b.typed != null)) {
        card = review(card, correct, now);
        c.evaluated.push(b.word);
        s.graded++;
        if (correct) s.correct++;
      }
      if (!card) {
        card = review(null, false, now);
      } else if (
        first &&
        correct &&
        n === 1 &&
        b.typed == null &&
        card.due <= now.toISOString()
      ) {
        card.due = new Date(now.getTime() + 60000).toISOString();
      }
      if (correct) {
        c.done.push(b.word);
        if (!s.completed.includes(b.word)) s.completed.push(b.word);
        if (
          c.failed.includes(b.word) &&
          !s.retry.includes(b.word) &&
          db
            .prepare("insert or ignore into retries values(?,?,?,?)")
            .run(u.id, s.mode, b.word, day()).changes
        ) {
          s.retry.push(b.word);
          s.retried = [...(s.retried || []), b.word];
        }
      }
      if (s.mode !== "drill")
        db.prepare(
          "insert into states values(?,?,?,?,?,?) on conflict(user,word,mode) do update set card=excluded.card,errors=excluded.errors,seen=excluded.seen",
        ).run(
          u.id,
          b.word,
          s.mode,
          JSON.stringify(card),
          errors,
          correct ? day() : old?.seen || "",
        );
      save(s);
      db.exec("COMMIT");
      return { ...publicSession(s), answerCorrect: correct };
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  throw Error("未知操作");
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const pronunciationId =
      req.method === "GET" && url.pathname.match(/^\/pronunciation\/(\d+)$/);
    if (pronunciationId) {
      await pronunciation(
        Number(pronunciationId[1]),
        res,
        url.searchParams.get("source") || audioMode,
      );
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      const result = await api(req, url);
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(result));
      return;
    }
    const base = url.pathname.startsWith("/media/")
      ? path.join(data, "media")
      : path.join(root, "public");
    const relative = url.pathname.startsWith("/media/")
      ? url.pathname.slice(7)
      : url.pathname === "/"
        ? "index.html"
        : url.pathname.slice(1);
    const file = path.resolve(base, decodeURIComponent(relative));
    if (
      !file.startsWith(base + path.sep) ||
      !fs.existsSync(file) ||
      !fs.statSync(file).isFile()
    ) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, {
      "Content-Type": mime[path.extname(file)] || "application/octet-stream",
    });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: e.message }));
  }
});
if (!generateAudio)
  server.listen(
    Number(process.env.PORT || 3000),
    process.env.HOST || "127.0.0.1",
    () =>
      console.log(
        "单词小径已启动：http://localhost:" + (process.env.PORT || 3000),
      ),
  );
