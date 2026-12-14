import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
test("完整会话：失败不被纠正覆盖、幂等提交、恢复与用户隔离", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "word-garden-"));
  fs.writeFileSync(
    path.join(dir, "words.json"),
    JSON.stringify(
      Array.from({ length: 108 }, (_, i) => ({
        id: i + 1,
        word: "word" + i,
        core: "释义" + i,
        chinese: "释义" + i,
        audio: "test.mp3",
        ipa: "",
        english: "meaning",
        example: "Here is word" + i + ".",
        pos: "noun",
      })),
    ),
  );
  const server = spawn(process.execPath, ["server.mjs"], {
    env: { ...process.env, DATA_DIR: dir, PORT: "3097" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error("服务启动超时")), 15000);
      server.stdout.on("data", (s) => {
        if (s.toString().includes("已启动")) {
          clearTimeout(timeout);
          resolve();
        }
      });
      server.on("exit", (c) => {
        clearTimeout(timeout);
        reject(Error("服务退出 " + c));
      });
    });
    const call = async (p, b, user = 1) => {
      const r = await fetch(
        "http://127.0.0.1:3097/api/" +
          p +
          (p.includes("?") ? "&user=" : "?user=") +
          user,
        {
          method: b ? "POST" : "GET",
          headers: { "Content-Type": "application/json" },
          body: b ? JSON.stringify({ ...b, user }) : undefined,
        },
      );
      const j = await r.json();
      assert.equal(r.status, 200, JSON.stringify(j));
      return j;
    };
    let s = await call("session", { mode: "spell" });
    const id = s.id,
      [a, b] = s.current.left;
    assert.equal(s.current.left.length, 5);
    const wrong = { session: id, word: a, chosen: b, attempt: "wrong-1" };
    s = await call("answer", wrong);
    assert.equal(s.graded, 1);
    assert.equal(s.correct, 0);
    s = await call("answer", wrong);
    assert.equal(s.graded, 1);
    s = await call("answer", {
      session: id,
      word: a,
      chosen: a,
      attempt: "correct-1",
    });
    assert.equal(s.correct, 0);
    assert.ok(s.current.done.includes(a));
    assert.equal(
      (
        await call("answer", {
          session: id,
          word: a,
          chosen: a,
          attempt: "correct-1",
        })
      ).answerCorrect,
      true,
    );
    const resumed = await call("session", { mode: "spell" });
    assert.equal(resumed.id, id);
    assert.deepEqual(resumed.current, s.current);
    for (const word of s.current.left.filter((x) => x !== a)) {
      s = await call("answer", {
        session: id,
        word,
        chosen: word,
        attempt: "loop-correct-" + word,
      });
    }
    assert.equal(s.current.done.length, 5);
    assert.equal(s.graded, 4);
    assert.equal(s.correct, 3);
    const list = await call("words");
    assert.equal(list.find((w) => w.id === a).errors, 1);
    await call("users", { name: "隔离用户" });
    const users = await call("users");
    const u2 = users.find((x) => x.name === "隔离用户");
    await call("settings", { target: 1, size: 5, smart: true }, u2.id);
    const isolated = await call("words", null, u2.id);
    assert.ok(isolated.every((w) => w.errors === 0 && !w.learned));
    const listen = await call("session", { mode: "listen" });
    assert.notEqual(listen.id, id);

    assert.equal((await call("words?scope=all&offset=100")).length, 8);
    await call("word", { id: 101, core: "编辑" });
    assert.equal((await call("words?scope=all&q=编辑"))[0].id, 101);
    const dashboard = await call("dashboard");
    assert.equal(dashboard.mistakes[0].pair, b);
    const drill = await call("session", { mode: "drill", filter: "confused" });
    assert.ok(drill.current.right.includes(b));
    assert.notEqual(
      (await call("session", { mode: "drill", filter: "all" })).id,
      drill.id,
    );
    const cloze = await call("session", { mode: "cloze" });
    assert.match(cloze.prompt, /____/);
    await call("settings", { target: 1, size: 5, smart: true }, u2.id);
    const one = await call("session", { mode: "spell" }, u2.id);
    assert.ok(one.recall);
    const word = one.words[0];
    const submit = {
      word: word.id,
      chosen: word.id,
      typed: word.word,
      attempt: "single",
      session: one.id,
    };
    assert.equal((await call("answer", submit, u2.id)).answerCorrect, true);
    assert.equal(
      (await call("next", { session: one.id }, u2.id)).finished,
      true,
    );
    const db = new DatabaseSync(path.join(dir, "learning.sqlite"));
    db.prepare(
      "update states set card=json_set(card,'$.due','2001-01-01T00:00:00.000Z') where user=?",
    ).run(u2.id);
    db.prepare("update plans set date='2001-01-01' where user=?").run(u2.id);
    db.prepare("insert into plans values(?,date('now','+8 hours'),'[]')").run(
      u2.id,
    );
    db.close();
    assert.ok(
      (await call("session", { mode: "listen" }, u2.id)).current.left.includes(
        word.id,
      ),
    );
    const due = await call("session", { mode: "spell" }, u2.id);
    assert.ok(due.recall);
    assert.ok(due.current.left.includes(word.id));
    await call(
      "answer",
      {
        ...submit,
        session: due.id,
        attempt: "review",
        typed: due.recall ? word.word : undefined,
      },
      u2.id,
    );
    assert.equal((await call("dashboard", null, u2.id)).due.spell, 0);
    const typed = await call("session", { mode: "type" }, u2.id);
    const miss = {
      ...submit,
      session: typed.id,
      attempt: "typed-wrong",
      typed: "mistake",
    };
    assert.equal((await call("answer", miss, u2.id)).answerCorrect, false);
    assert.equal((await call("answer", miss, u2.id)).answerCorrect, false);
    await call(
      "answer",
      { ...submit, session: typed.id, attempt: "typed-ok" },
      u2.id,
    );
    const extra = await call("next", { session: typed.id }, u2.id);
    assert.equal(extra.finished, false);
    await call("answer", { ...miss, attempt: "miss-again" }, u2.id);
    await call(
      "answer",
      { ...submit, session: typed.id, attempt: "typed-again" },
      u2.id,
    );
    assert.equal(
      (await call("next", { session: typed.id }, u2.id)).finished,
      true,
    );
    const backup = path.join(
      dir,
      "backups",
      fs.readdirSync(path.join(dir, "backups"))[0],
    );
    const restored = new DatabaseSync(backup, { readOnly: true });
    assert.equal(
      restored.prepare("pragma integrity_check").get().integrity_check,
      "ok",
    );
    assert.equal(restored.prepare("select count(*) n from words").get().n, 108);
    restored.close();
    const html = await fetch("http://127.0.0.1:3097/");
    assert.equal(html.status, 200);
    assert.match(await html.text(), /单词小径/);
  } finally {
    server.kill();
    await new Promise((r) => server.once("exit", r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
