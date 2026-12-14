import { speak, sound, stop } from "./audio.js";
const $ = (s) => document.querySelector(s),
  app = $("#app");
let uid = Number(localStorage.getItem("word-user") || 1),
  users = [],
  session = null,
  selected = null,
  busy = false,
  scope = "new",
  wordMode = "spell";
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
function toast(s) {
  $("#toast").textContent = s;
  $("#toast").style.display = "block";
  setTimeout(() => ($("#toast").style.display = "none"), 3500);
}
async function api(path, body) {
  const r = await fetch(
    "/api/" + path + (path.includes("?") ? "&" : "?") + "user=" + uid,
    {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify({ ...body, user: uid }) } : {}),
    },
  );
  const data = await r.json();
  if (!r.ok) throw Error(data.error || "保存失败");
  return data;
}
let defaultSource = "auto";
function prefs() {
  return {
    source: defaultSource,
    rate: 1,
    preload: true,
    ...JSON.parse(localStorage.getItem("prefs" + uid) || "{}"),
  };
}
let lookup = [];
function play(id) {
  const w = [
    ...(session?.words || []),
    ...lookup,
    ...(session?.errorWords || []),
  ].find((w) => w.id == id);
  speak(id, w?.word, prefs(), toast);
}
let lastSound = "";
function prepareRound() {
  const p = prefs(),
    c = session.current,
    key = session.id + ":" + session.round + ":" + c.done.length;
  if (lastSound === key) return;
  lastSound = key;
  const pending = c.left.filter((id) => !c.done.includes(id));
  if (p.preload && session.mode === "listen")
    for (const id of [...pending, ...session.upcoming].slice(0, 8))
      new Audio(sound(id, p)).preload = "auto";
  if (p.auto && pending.length && session.mode === "listen") {
    selected = pending[0];
    play(selected);
  }
}
const head = (label, title, desc = "") =>
  `<div class="eyebrow">${label}</div><h1>${title}</h1>${desc ? `<p>${desc}</p>` : ""}`;
const labels = {
  spell: "认词",
  listen: "听音",
  type: "拼写",
  cloze: "例句填空",
  drill: "错词强化",
};
const modes = ["spell", "listen", "type", "cloze"];
function summary(d) {
  const due = Object.values(d.due).reduce((a, b) => a + b, 0);
  const active = d.sessions[0];
  const mode = active?.mode || d.recommended;
  const count = active
    ? active.queue.length +
      active.current.left.length -
      active.current.done.length
    : mode
      ? d.due[mode] +
        Math.min(d.pending[mode], Math.max(d.ids.length, d.user.target))
      : 0;
  return `<section class="hero"><div><div class="eyebrow">连续学习 ${d.streak} 天 · 今日约 ${Math.round(d.week.at(-1).seconds / 60)} 分钟</div><h1>${mode ? "继续" + labels[mode] : "今日练习已完成"}</h1><p>待复习 ${due} 项 · 本轮预计 ${Math.ceil((count * 12) / 60)} 分钟</p>${mode ? `<button class="primary" data-guided="true" data-mode="${mode}">继续今日学习 →</button>` : ""} <a class="secondary" href="#errors">错词强化 · ${d.mistakes.length}</a></div><div class="chart">${d.week.map((x) => `<div><small>${x.count}</small><i style="height:${Math.max(2, (x.count / Math.max(1, ...d.week.map((y) => y.count))) * 80)}px"></i>${x.date.slice(-2)}</div>`).join("")}<a href="#stats">近七日作答 · 学习统计 ↗</a></div></section>`;
}
async function stats() {
  const d = await api("dashboard?source=" + prefs().source);
  app.innerHTML =
    head(
      "PROGRESS",
      "学习统计",
      "近七日按北京时间统计。间隔超过两分钟重新计时，时长为估算。",
    ) +
    '<section class="grid"><div class="card"><h2>作答记录</h2>' +
    d.week
      .map(
        (x) =>
          `<p>${x.date} · 答对 ${x.correct}/${x.count} · ${x.seconds} 秒</p>`,
      )
      .join("") +
    '</div><div class="card"><h2>长期掌握 / 已练习</h2>' +
    modes
      .map((m) => {
        const row = d.mastery.find((x) => x.mode === m);
        return (
          "<p>" +
          labels[m] +
          " · " +
          (row?.mastered || 0) +
          " / " +
          (row?.learned || 0) +
          "</p>"
        );
      })
      .join("") +
    "<small>FSRS 稳定性至少 21 天且尚未到期，作为长期掌握的参考。</small></div></section>";
}
let filter = "all";
async function errors() {
  const d = await api("dashboard?source=" + prefs().source);
  const list = d.mistakes.filter((e) => filter === "all" || e[filter]);
  app.innerHTML =
    head(
      "REVIEW",
      "错词强化",
      "按历史错误次数排序，有混淆记录时优先练习辨析。",
    ) +
    `<div class="tabs">${Object.entries({
      all: "全部",
      today: "今日",
      frequent: "累计 ≥3 次",
      consecutive: "曾连续答错",
      long: "多日未稳",
      confused: "易混淆",
    })
      .map(
        ([k, v]) =>
          `<button data-filter="${k}" class="${filter === k ? "active" : ""}">${v}</button>`,
      )
      .join(
        "",
      )}</div><section class="card"><button class="primary" id="train" ${list.length ? "" : "disabled"}>${d.sessions.some((s) => s.mode === "drill" && s.filter === filter) ? "继续上次强化" : "开始强化 · " + list.length}</button>${list.map((e) => `<p>${esc(e.word)} · 错 ${e.total} 次 ${e.other ? " · 误选 " + esc(e.other) + " × " + e.times : ""}</p>`).join("")}</section>`;
  $("#train").onclick = () => start("drill", filter);
  app.querySelectorAll("[data-filter]").forEach(
    (b) =>
      (b.onclick = () => {
        filter = b.dataset.filter;
        errors();
      }),
  );
}
async function home() {
  const d = await api("dashboard?source=" + prefs().source);
  app.innerHTML =
    summary(d) +
    `<section class="grid"><div class="card"><div class="between"><h2>今日新词</h2><span class="muted">${new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", timeZone: "Asia/Shanghai" }).format(new Date())}</span></div><div class="number">${d.done} <small>/ ${d.ids.length} 词</small></div><div class="progress"><i style="width:${d.ids.length ? (d.done / d.ids.length) * 100 : 0}%"></i></div><div class="between"><span class="muted">一点积累，也是进步</span><a href="#settings" class="muted">调整目标 ↗</a></div></div><a href="#words" class="card"><span class="eyebrow">YOUR DAILY WORDS</span><h2 style="margin-top:18px">先认识今天的单词 <span style="float:right">↗</span></h2><p class="muted">查看释义、音标，听一听发音。<br>也可以直接开始配对练习。</p></a></section><div class="between section"><h2>选择你的练习</h2><span class="muted">分项练习，独立记录</span></div><section class="modes">${[
      ["spell", "Aa", "认词配对", "看英文，找到对应的中文释义"],
      ["listen", "♫", "听音配对", "听读音，建立声音与意思的联系"],
      ["type", "Ab", "拼写", "根据中文或发音输入单词"],
      ["cloze", "…", "例句填空", "根据上下文补全单词"],
    ]
      .map(
        ([m, i, t, sub]) =>
          `<button class="mode" data-mode="${m}"><span class="icon">${i}</span><h2>${t}</h2><p>${sub}</p><footer><span>${d.sessions.some((s) => s.mode === m) ? "继续上次练习" : `复习 ${d.due[m]} · 待学 ${d.pending[m]}`}</span><span>开始 →</span></footer></button>`,
      )
      .join(
        "",
      )}</section><p class="note">先复习，再认识新词。无需赶路，保持自己的节奏。</p>`;
  app
    .querySelectorAll("[data-mode]")
    .forEach(
      (b) =>
        (b.onclick = () =>
          start(
            b.dataset.mode,
            d.sessions.find((s) => s.mode === b.dataset.mode)?.filter,
            !!b.dataset.guided,
          )),
    );
}
async function start(mode, filter, guided = false) {
  try {
    lastSound = "";
    session = await api("session", {
      mode,
      filter,
      guided,
      source: prefs().source,
    });
    selected = null;
    location.hash = "practice";
    renderPractice();
  } catch (e) {
    toast(e.message);
  }
}
function renderPractice() {
  if (!session) {
    location.hash = "home";
    return;
  }
  if (session.finished) {
    result();
    return;
  }
  prepareRound();
  const c = session.current,
    words = new Map(session.words.map((w) => [w.id, w])),
    complete = c.done.length === c.left.length;
  if (session.recall && !complete) {
    const w = session.words[0];
    selected = w.id;
    app.innerHTML = `<section class="card"><a href="#home">← 保存并返回</a><h2>${session.mode === "cloze" ? "例句填空" : "独立回忆"} · 输入英文</h2>${session.mode === "listen" ? "<details><summary>查看提示</summary>" + esc(w.core) + "</details>" : "<p>" + esc(session.prompt || w.core) + "</p>"}<button id="hear" class="audio">♫</button><form id="recall"><input class="search" required autocomplete="off" spellcheck="false"><button class="primary">确认</button></form></section>`;
    $("#hear").onclick = () => play(w.id);
    $("#recall").onsubmit = (e) => {
      e.preventDefault();
      answer(w.id, $("#recall input").value);
    };
    $("#recall input").focus();
    return;
  }
  app.innerHTML = `<section class="practice"><div class="practicebar"><a href="#home" class="muted">← 保存并返回</a><span class="pill">余 ${session.remaining + c.left.length - c.done.length} 词 · 第 ${session.round} 组 · ${c.done.length}/${c.left.length}</span></div><div style="margin-top:32px">${head(session.mode === "listen" ? "LISTEN & MATCH" : "READ & MATCH", session.mode === "listen" ? "听见单词，找到意思。" : "让单词和意思相遇。", session.mode === "listen" ? "点击左侧听发音，再选择右侧中文。" : "选择左侧英文，再点击对应的中文。")}</div><div class="progress"><i style="width:${(c.done.length / c.left.length) * 100}%"></i></div><div class="pairs"><div class="column">${c.left.map((id, i) => `<button class="tile ${c.done.includes(id) ? "done" : ""} ${selected === id ? "selected" : ""}" data-left="${id}" ${c.done.includes(id) ? "disabled" : ""}>${session.mode !== "listen" || c.done.includes(id) ? esc(words.get(id).word) : `♫ <small>音频 ${i + 1}</small>`}${c.done.includes(id) ? " ✓" : ""}</button>`).join("")}</div><div class="column">${c.right.map((id) => `<button class="tile ${c.done.includes(id) ? "done" : ""}" data-right="${id}" ${c.done.includes(id) ? "disabled" : ""}>${esc(words.get(id).core)}${c.done.includes(id) ? " ✓" : ""}</button>`).join("")}</div></div><div class="between"><span class="muted">${complete ? "本组完成，可点击下方回顾" : "答错没关系，可以继续选择。"}</span>${complete ? '<button id="next" class="primary">下一组 →</button>' : ""}</div>${complete ? `<details><summary>回顾本组</summary>${session.words.map((w) => esc(w.word) + " · " + esc(w.core)).join("<br>")}</details>` : ""}</section>`;
  app.querySelectorAll("[data-left]").forEach(
    (b) =>
      (b.onclick = () => {
        if (busy) return;
        selected = Number(b.dataset.left);
        if (session.mode === "listen") play(selected);
        renderPractice();
      }),
  );
  app
    .querySelectorAll("[data-right]")
    .forEach((b) => (b.onclick = () => answer(Number(b.dataset.right))));
  if ($("#next"))
    $("#next").onclick = async () => {
      try {
        session = await api("next", { session: session.id });
        selected = null;
        renderPractice();
      } catch (e) {
        toast(e.message);
      }
    };
}
async function answer(chosen, typed) {
  if (busy) return;
  if (!selected) {
    toast("请先选择左侧单词");
    return;
  }
  busy = true;
  const word = selected;
  try {
    const key = `attempt:${session.id}:${typed ?? ""}:${session.round}:${word}:${chosen}`;
    const attempt = localStorage.getItem(key) || crypto.randomUUID();
    localStorage.setItem(key, attempt);
    const next = await api("answer", {
      session: session.id,
      word,
      chosen,
      typed,
      attempt,
    });
    localStorage.removeItem(key);
    session = next;
    if (!next.answerCorrect) {
      const w = session.words.find((x) => x.id === word);
      const other = session.words.find((x) => x.id === chosen);
      toast(
        w.word +
          " · " +
          w.core +
          (chosen !== word ? " ／ " + other.word + " · " + other.core : ""),
      );
      if (prefs().repeat) play(word);
      const l = app.querySelector(`[data-left="${word}"]`),
        r = app.querySelector(`[data-right="${chosen}"]`);
      l?.classList.add("wrong");
      r?.classList.add("wrong");
      await new Promise((r) => setTimeout(r, 550));
    }
    selected = null;
    renderPractice();
  } catch (e) {
    toast(e.message);
  } finally {
    busy = false;
  }
}
function result() {
  app.innerHTML = `<section class="practice"><span class="pill">练习完成</span>${head("ONE STEP FORWARD", "今天，又积累了一点。")}<div class="card"><div class="stats"><div><strong>${session.completed.length}</strong><span class="muted">练习词数</span></div><div><strong>${session.graded ? Math.round((session.correct / session.graded) * 100) + "%" : "—"}</strong><span class="muted">首次正确率</span></div><div><strong>${session.errors.length}</strong><span class="muted">错词数</span></div></div><p>本次新词 ${session.newCount || 0} 个，复习 ${session.reviewCount || 0} 个。错词已保留，后续会安排复习。</p>${(session.errorWords || []).map((w) => `<div class="word between"><div><strong>${esc(w.word)}</strong><p>${esc(w.core)}</p></div><button class="audio" data-resultaudio="${w.id}">♫</button></div>`).join("")}<div class="row"><a class="primary" href="#words">回顾今日词汇</a><a class="secondary" href="#home">返回首页</a></div></div></section>`;
  app
    .querySelectorAll("[data-resultaudio]")
    .forEach((b) => (b.onclick = () => play(b.dataset.resultaudio)));
}
let offset = 0,
  query = "";
async function words() {
  const list = await api(
    "words?scope=" +
      scope +
      "&mode=" +
      wordMode +
      "&offset=" +
      offset +
      "&q=" +
      encodeURIComponent(query),
  );
  lookup = list;
  app.innerHTML =
    head(
      "DAILY COLLECTION",
      "今日词汇",
      "先熟悉，再练习。点击单词展开详细内容。",
    ) +
    `<form id="filter"><input class="search" placeholder="搜索英文或中文" value="${esc(query)}"><button class="secondary">搜索</button></form><div class="tabs"><button data-wordmode="type" class="${wordMode === "type" ? "active" : ""}">拼写</button><button data-wordmode="cloze" class="${wordMode === "cloze" ? "active" : ""}">填空</button><button data-wordmode="spell" class="${wordMode === "spell" ? "active" : ""}">认词记录</button><button data-wordmode="listen" class="${wordMode === "listen" ? "active" : ""}">听音记录</button></div><div class="tabs"><button data-scope="all" class="${scope === "all" ? "active" : ""}">全部词库</button><button data-scope="new" class="${scope === "new" ? "active" : ""}">今日新词</button><button data-scope="review" class="${scope === "review" ? "active" : ""}">待复习</button></div><div class="card">${list.length ? list.map((w) => `<details class="word"><summary><div><strong>${esc(w.word)}</strong><div class="ipa">${esc(w.ipa || "音标待补充")}</div><div>${esc(w.core)}</div></div><button class="audio" data-audio="${w.id}" aria-label="播放 ${esc(w.word)}">♫</button></summary><div class="details"><span class="pill">${w.learned ? "已练习" : "未练习"} · 本模式错误 ${w.errors} 次</span>\n${esc(w.pos)}\n${esc(w.chinese)}\n\n${esc(w.english || "英文释义待补充")}\n\n${esc(w.example)}<p class="muted">来源：${esc(w.source)}</p></div></details>`).join("") : '<div class="empty">目前没有待复习词，先练习今天的新词吧。</div>'}</div><button id="prev" class="secondary" ${offset ? "" : "disabled"}>上一页</button> 第 ${offset / 100 + 1} 页 <button id="more" class="secondary" ${list.length === 100 ? "" : "disabled"}>下一页</button><div class="row section"><button class="primary" data-mode="spell">开始认词配对</button><button class="secondary" data-mode="listen">开始听音配对</button></div>`;
  $("#filter").onsubmit = (e) => {
    e.preventDefault();
    query = $("#filter input").value;
    offset = 0;
    scope = "all";
    words();
  };
  $("#prev").onclick = () => {
    offset -= 100;
    words();
  };
  $("#more").onclick = () => {
    offset += 100;
    words();
  };
  app.querySelectorAll("[data-wordmode]").forEach(
    (b) =>
      (b.onclick = () => {
        offset = 0;
        wordMode = b.dataset.wordmode;
        words().catch((e) => toast(e.message));
      }),
  );
  app.querySelectorAll("[data-scope]").forEach(
    (b) =>
      (b.onclick = () => {
        offset = 0;
        query = "";
        scope = b.dataset.scope;
        words().catch((e) => toast(e.message));
      }),
  );
  app.querySelectorAll("[data-audio]").forEach(
    (b) =>
      (b.onclick = (e) => {
        e.preventDefault();
        play(b.dataset.audio);
      }),
  );
  app
    .querySelectorAll("[data-mode]")
    .forEach((b) => (b.onclick = () => start(b.dataset.mode)));
}
async function settings() {
  const p = prefs();
  const d = await api("dashboard?source=" + prefs().source);
  app.innerHTML =
    head("YOUR OWN PACE", "学习设置", "找到能长期坚持的节奏。") +
    `<form class="card form" id="settingsForm"><label><input type="checkbox" name="smart" ${d.user.smart ? "checked" : ""}> 智能计划 · 复习量超过 30、60、100 项时，新词上限降至 15、10、0，平时上限 20</label><label class="field">每日新词<input name="target" type="number" min="1" max="100" value="${d.user.target}" required></label><label class="field">每组单词<select name="size">${[5, 6, 7, 8, 9, 10].map((n) => `<option ${n === d.user.size ? "selected" : ""}>${n}</option>`).join("")}</select></label><label class="field">发音来源<select name="source">${Object.entries(
      {
        auto: "自动 · 原声优先，缺失时使用 Piper 或系统语音",
        original: "仅原声",
        piper: "Piper 离线合成与缓存",
        live: "Piper 实时",
        batch: "仅 Piper 缓存",
      },
    )
      .map(
        ([k, v]) =>
          `<option value="${k}" ${p.source === k ? "selected" : ""}>${v}</option>`,
      )
      .join(
        "",
      )}</select></label><label class="field">语速<select name="rate">${[0.75, 1, 1.25].map((n) => `<option ${p.rate === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>${Object.entries(
      {
        auto: "听音题自动播放",
        repeat: "答错重播",
        preload: "预加载发音",
        dark: "深色模式",
      },
    )
      .map(
        ([k, v]) =>
          `<label><input type="checkbox" name="${k}" ${p[k] ? "checked" : ""}> ${v}</label>`,
      )
      .join(
        " ",
      )}<p class="muted">已生成的今日新词名单与当前组保持不变，新目标从下次计划生效。</p><button class="primary">保存设置</button></form><p class="note"><a href="#admin">后台配置 ↗</a></p>`;
  $("#settingsForm").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const f = new FormData(e.target);
      await api("settings", {
        smart: f.has("smart"),
        target: Number(f.get("target")),
        size: Number(f.get("size")),
      });
      localStorage.setItem(
        "prefs" + uid,
        JSON.stringify({
          source: f.get("source"),
          rate: Number(f.get("rate")),
          auto: f.has("auto"),
          repeat: f.has("repeat"),
          preload: f.has("preload"),
          dark: f.has("dark"),
        }),
      );
      theme();
      toast("已保存");
    } catch (e) {
      toast(e.message);
    }
  };
}
async function choose() {
  users = await api("users");
  app.innerHTML =
    head("WELCOME BACK", "今天，谁来学习？") +
    `<div class="form">${users.map((u) => `<button class="listbutton" data-user="${u.id}">${esc(u.name)} <span style="float:right">→</span></button>`).join("")}</div>`;
  app.querySelectorAll("[data-user]").forEach(
    (b) =>
      (b.onclick = () => {
        uid = Number(b.dataset.user);
        localStorage.setItem("word-user", uid);
        session = null;
        location.hash = "home";
        route();
      }),
  );
}
async function admin() {
  users = await api("users");
  app.innerHTML =
    head("WORKSPACE", "后台配置", "维护用户与词库内容。当前为本地开发版本。") +
    `<div class="grid"><div class="card"><h2>用户管理</h2>${users.map((u) => `<div class="between" style="margin:16px 0"><span>${esc(u.name)}</span><button class="secondary" data-rename="${u.id}">改名</button></div>`).join("")}<form id="addUser" class="row"><input class="search" name="name" placeholder="新用户名称" maxlength="40" required><button class="primary">添加用户</button></form></div><div class="card"><h2>词库维护</h2><p>雅思词库 · 核心释义与音标可编辑</p><form id="searchWords"><input class="search" name="q" placeholder="搜索英文或中文"><button class="secondary">查询</button></form></div></div><div id="adminResults" class="section"></div>`;
  $("#addUser").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("users", { name: new FormData(e.target).get("name") });
      await admin();
      toast("用户已添加");
    } catch (e) {
      toast(e.message);
    }
  };
  app.querySelectorAll("[data-rename]").forEach(
    (b) =>
      (b.onclick = async () => {
        const name = prompt(
          "新的用户名称",
          users.find((u) => u.id === Number(b.dataset.rename)).name,
        );
        if (name)
          try {
            await api("users", { id: Number(b.dataset.rename), name });
            admin();
          } catch (e) {
            toast(e.message);
          }
      }),
  );
  $("#searchWords").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const list = await api(
        "words?scope=all&q=" +
          encodeURIComponent(new FormData(e.target).get("q")),
      );
      $("#adminResults").innerHTML =
        list
          .map(
            (w) =>
              `<form class="card editword" data-id="${w.id}" style="margin-bottom:16px"><h2>${esc(w.word)}</h2><label class="field">核心中文<input name="core" value="${esc(w.core)}" required></label><label class="field">音标<input name="ipa" value="${esc(w.ipa)}"></label><button class="secondary">保存修改</button></form>`,
          )
          .join("") || "没有找到单词";
      app.querySelectorAll(".editword").forEach(
        (f) =>
          (f.onsubmit = async (ev) => {
            ev.preventDefault();
            try {
              await api("word", {
                id: Number(f.dataset.id),
                ...Object.fromEntries(new FormData(f)),
              });
              toast("词库已更新");
            } catch (e) {
              toast(e.message);
            }
          }),
      );
    } catch (e) {
      toast(e.message);
    }
  };
}
function theme() {
  document.documentElement.classList.toggle("dark", !!prefs().dark);
}
async function route() {
  if (location.hash !== "#practice") stop();
  theme();
  try {
    users = await api("users");
    if (!users.some((u) => u.id === uid)) {
      uid = users[0]?.id || 1;
    }
    $("#userButton").textContent =
      (users.find((u) => u.id === uid)?.name || "选择用户") + " ▾";
    const page = location.hash.slice(1) || "home";
    if (page === "practice" && session) {
      renderPractice();
      return;
    }
    app.innerHTML = '<div class="loading">正在准备你的单词…</div>';
    await (
      {
        home,
        stats,
        errors,
        words,
        settings,
        users: choose,
        admin,
        practice: home,
      }[page] || home
    )();
  } catch (e) {
    app.innerHTML = `<div class="card"><h2>暂时无法加载</h2><p class="error">${esc(e.message)}</p><button class="primary" onclick="location.reload()">重试</button></div>`;
  }
}
$("#userButton").onclick = () => {
  location.hash = "users";
};
try {
  defaultSource = (await api("audio-default")).source;
} catch {}
window.addEventListener("hashchange", route);
route();

document.addEventListener("keydown", (e) => {
  if (
    location.hash !== "#practice" ||
    busy ||
    e.target.matches("input,select,textarea")
  )
    return;
  if (e.key === "Enter" && $("#next")) {
    $("#next").click();
    e.preventDefault();
  }
  if (e.code === "Space" && selected) {
    play(selected);
    e.preventDefault();
  }
  if (/^\d$/.test(e.key))
    app
      .querySelectorAll(selected ? "[data-right]" : "[data-left]")
      [(Number(e.key) || 10) - 1]?.click();
});
