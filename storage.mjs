import fs from "node:fs";
import path from "node:path";
import { day } from "./lib.mjs";
export function initialize(db, data) {
  const folder = path.join(data, "backups");
  function snapshot() {
    const dest = path.join(folder, day() + ".sqlite");
    if (fs.existsSync(dest)) return;
    fs.mkdirSync(folder, { recursive: true });
    const temp = dest + "." + process.pid + ".tmp";
    db.prepare("VACUUM INTO ?").run(temp);
    fs.renameSync(temp, dest);
    for (const name of fs
      .readdirSync(folder)
      .filter((n) => /^\d{4}-\d{2}-\d{2}\.sqlite$/.test(n))
      .sort()
      .slice(0, -7))
      fs.unlinkSync(path.join(folder, name));
  }
  if (db.prepare("select 1 from sqlite_master where name='states'").get())
    snapshot();
  db.exec(
    `PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT NOT NULL,active INTEGER DEFAULT 1,target INTEGER DEFAULT 10,size INTEGER DEFAULT 5); INSERT OR IGNORE INTO users(id,name) VALUES(1,'默认用户'); CREATE TABLE IF NOT EXISTS words(id INTEGER PRIMARY KEY,body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS states(user INTEGER,word INTEGER,mode TEXT,card TEXT,errors INTEGER DEFAULT 0,seen TEXT,PRIMARY KEY(user,word,mode)); CREATE TABLE IF NOT EXISTS plans(user INTEGER,date TEXT,ids TEXT,PRIMARY KEY(user,date)); CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,user INTEGER,mode TEXT,body TEXT,active INTEGER DEFAULT 1); CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY,user INTEGER,session TEXT,word INTEGER,chosen INTEGER,correct INTEGER,candidates INTEGER,time TEXT);`,
  );
  if (
    !db.prepare("select id from words limit 1").get() &&
    fs.existsSync(path.join(data, "words.json"))
  ) {
    const add = db.prepare("insert or ignore into words values(?,?)");
    db.exec("BEGIN");
    for (const w of JSON.parse(fs.readFileSync(path.join(data, "words.json"))))
      add.run(w.id, JSON.stringify(w));
    db.exec("COMMIT");
  }

  db.exec(`CREATE INDEX IF NOT EXISTS due_index ON states(user,mode,json_extract(card,'$.due'));
CREATE INDEX IF NOT EXISTS attempts_time ON attempts(user,time);
CREATE TABLE IF NOT EXISTS preferences(user INTEGER PRIMARY KEY,smart INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS typed_answers(id TEXT PRIMARY KEY,value TEXT);
CREATE TABLE IF NOT EXISTS retries(user INTEGER,mode TEXT,word INTEGER,date TEXT,PRIMARY KEY(user,mode,word,date));
PRAGMA user_version=6;`);
  snapshot();
  const timer = setInterval(() => {
    try {
      snapshot();
    } catch (e) {
      console.error("备份失败", e);
    }
  }, 600000).unref();
  let version, cache;
  function catalog() {
    const current = db.prepare("pragma data_version").get().data_version;
    if (version !== current) {
      cache = new Map(
        db
          .prepare("select id,body from words order by id")
          .all()
          .map((r) => [r.id, JSON.parse(r.body)]),
      );
      version = current;
    }
    return cache;
  }
  function dueWords(uid, mode) {
    const map = catalog();
    return db
      .prepare(
        "select word from states where user=? and mode=? and json_extract(card,'$.due')<=? order by json_extract(card,'$.due')",
      )
      .all(uid, mode, new Date().toISOString())
      .map((r) => map.get(r.word))
      .filter(Boolean);
  }
  return {
    close: () => clearInterval(timer),
    catalog,
    dueWords,
    all: () => Array.from(catalog().values()),
  };
}
