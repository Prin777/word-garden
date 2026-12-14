import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { initialize } from "../storage.mjs";
test("旧版 WAL 数据库升级保留记录，快照可独立读取，到期查询走索引", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "garden-old-"));
  const db = new DatabaseSync(path.join(dir, "learning.sqlite"));
  try {
    db.exec(
      "pragma journal_mode=WAL;create table states(user INTEGER,word INTEGER,mode TEXT,card TEXT,errors INTEGER DEFAULT 0,seen TEXT,PRIMARY KEY(user,word,mode))",
    );
    db.prepare("insert into states values(1,42,'spell',?,3,'2026-01-01')").run(
      JSON.stringify({ due: "2026-01-01" }),
    );
    const timer = initialize(db, dir);
    try {
      assert.equal(db.prepare("select errors from states").get().errors, 3);
      const plan = db
        .prepare(
          "explain query plan select word from states where user=1 and mode='spell' and json_extract(card,'$.due')<'2027' order by json_extract(card,'$.due')",
        )
        .all();
      assert.match(JSON.stringify(plan), /due_index/);
      const folder = path.join(dir, "backups");
      const saved = new DatabaseSync(
        path.join(folder, fs.readdirSync(folder)[0]),
        { readOnly: true },
      );
      try {
        assert.equal(
          saved.prepare("select errors from states").get().errors,
          3,
        );
      } finally {
        saved.close();
      }
    } finally {
      timer.close?.();
    }
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
