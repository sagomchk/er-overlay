(() => {
  // ===== 설정값 =====

  // API 키는 Cloudflare Worker가 보관하고, 이 페이지는 Worker의 /overlay만 불러요.
  const WORKER_URL = "https://er-overlay-proxy.sagomchk.workers.dev";

  // 로컬 테스트용: wrangler dev로 띄운 Worker를 쓰려면 주소 뒤에 ?api=http://localhost:8787
  const apiParam = new URLSearchParams(location.search).get("api");
  const API =
    apiParam && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(apiParam) ? apiParam : WORKER_URL;

  // 오버레이 갱신 주기: 3분
  const REFRESH_MS = 180000;
  const MAX_COUNT = 20; // 최근 순위 최대 판수. 미리보기는 늘 이만큼 받아 두고 고른 판수만큼 보여줘요.

  // 티어 아이콘 (docs/img/). 처음에 미리 불러 둬서 티어가 바뀔 때 깜빡이지 않게 해요.
  const IMGS = {
    nodata: "img/nodata.webp",
    iron: "img/iron.webp",
    bronze: "img/bronze.webp",
    silver: "img/silver.webp",
    gold: "img/gold.webp",
    platinum: "img/platinum.webp",
    diamond: "img/diamond.webp",
    meteorite: "img/meteorite.webp",
    mythril: "img/mythril.webp",
    demigod: "img/demigod.webp",
    eternity: "img/eternity.webp",
  };
  Object.values(IMGS).forEach((src) => {
    new Image().src = src;
  });

  // 티어 표: [이름, 시작RP, 디비전 폭(0=없음), 색, 아이콘 키]
  const TIERS = [
    ["아이언", 0, 150, "#8a8d96", "iron"],
    ["브론즈", 600, 200, "#b8793f", "bronze"],
    ["실버", 1400, 250, "#b9c2d0", "silver"],
    ["골드", 2400, 300, "#e3b341", "gold"],
    ["플래티넘", 3600, 350, "#46d1b0", "platinum"],
    ["다이아몬드", 5000, 350, "#6ea8ff", "diamond"],
    ["메테오라이트", 6400, 300, "#b583ff", "meteorite"],
    ["미스릴", 7600, 0, "#4de0ff", "mythril"],
  ];
  const DIV = ["IV", "III", "II", "I"];

  // 데미갓·이터니티 (공식 랭크 보상 안내 기준)
  // "미스릴 티어 700점 이상" 플레이어 중 TOP 300 = 이터니티, TOP 301~1,000 = 데미갓.
  // min = 미스릴 시작(7600) + 700. 랭킹과 컷 점수는 모든 서버를 합친 전체(글로벌) 기준이에요.
  const TOP = { min: 7600 + 700, eternity: 300, demigod: 1000 };

  // 표시 항목: [키, 이름]. 오버레이 링크의 show= 값에 이 키들이 쉼표로 들어가요.
  const OPTS = [
    ["nick", "닉네임"],
    ["icon", "티어 아이콘"],
    ["tier", "티어명"],
    ["score", "점수"],
    ["recent", "최근 순위"],
    ["rank", "랭킹"],
    ["eter", "이터니티까지"],
    ["next", "다음 티어까지"],
    ["daily", "일일 점수 변화"],
    ["season", "남은 시즌 기간"],
    ["refresh", "다음 갱신까지"],
  ];
  const DEF = ["nick", "icon", "tier", "score", "recent", "rank"];

  // ===== 화면 상태 =====

  // 주소 뒤에 ?nick= 이 있으면 오버레이 화면, 없으면 설정 화면이에요.
  const params = new URLSearchParams(location.search);
  const overlayMode = !!(params.get("demo") || params.get("nick"));

  const on = {}; // 켜진 표시 항목
  let layout = "h"; // 최근 순위 위치: h(오른쪽) / v(아래)
  let curNick = ""; // 링크에 적힌 닉네임 (조회 결과가 없을 때만 표시)
  let lastV = null; // 마지막으로 그린 데이터
  let nextAt = 0; // 다음 갱신 시각
  let shown = MAX_COUNT; // 최근 순위를 몇 판까지 보여줄지 (= 가로 × 세로 칸수)
  let cols = 5; // 최근 순위 가로 칸수
  let chipScale = 1; // 최근 순위 칸 크기 비율 (0.6~1)

  // ===== 공통 도구 =====

  const $ = (sel) => document.querySelector(sel);

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ESC[c]);

  const fmt = (n) => Number(n).toLocaleString();

  const z = (n) => (n < 10 ? "0" + n : "" + n);

  // ===== 티어 계산 =====

  // 점수·순위로 티어 이름·색·아이콘 키를 정해요.
  function tierOf(mmr, rank) {
    if (mmr >= TOP.min && rank) {
      if (rank <= TOP.eternity) return { n: "이터니티", c: "#ff5c7a", k: "eternity" };
      if (rank <= TOP.demigod) return { n: "데미갓", c: "#ff9d4d", k: "demigod" };
    }
    let t = TIERS[0];
    TIERS.forEach((e) => {
      if (mmr >= e[1]) t = e;
    });
    let name = t[0];
    if (t[2]) {
      const d = Math.min(3, Math.floor((mmr - t[1]) / t[2]));
      name += " " + DIV[d];
    }
    return { n: name, c: t[3], k: t[4] };
  }

  // 순위 티어까지 필요한 점수. 필요 점수 = max(최소 RP, 컷 점수).
  // 컷을 넘었는데 순위가 아직 안 바뀌었으면 rk에 목표 순위를 담아요.
  function toRank(mmr, cut, rk, name) {
    const need = Math.max(cut || 0, TOP.min);
    return { n: name, need: Math.max(0, need - mmr), rk: need - mmr <= 0 ? rk : 0 };
  }

  // 다음 티어(디비전 포함)까지 필요한 점수. cut = 300위 점수, dcut = 1000위 점수.
  // from = 지금 구간의 시작 점수 (게이지 계산용). 데미갓·이터니티는 미스릴 시작부터 재요.
  function nextOf(mmr, rank, cut, dcut) {
    const mythril = TIERS[TIERS.length - 1][1];
    if (mmr >= TOP.min && rank && rank <= TOP.eternity) return { top: true };
    if (mmr >= TOP.min && rank && rank <= TOP.demigod) {
      return { ...toRank(mmr, cut, TOP.eternity, "이터니티"), from: mythril };
    }
    let i = 0;
    TIERS.forEach((e, j) => {
      if (mmr >= e[1]) i = j;
    });
    const t = TIERS[i];
    let from = t[1];
    if (t[2]) {
      const d = Math.min(3, Math.floor((mmr - t[1]) / t[2]));
      from = t[1] + d * t[2];
      if (d < 3) return { n: t[0] + " " + DIV[d + 1], need: from + t[2] - mmr, rk: 0, from };
    }
    const nx = TIERS[i + 1];
    if (nx) return { n: nx[0] + (nx[2] ? " IV" : ""), need: nx[1] - mmr, rk: 0, from };
    return { ...toRank(mmr, dcut, TOP.demigod, "데미갓"), from: mythril };
  }

  // 다음 티어까지 게이지: 지금 구간에서 얼마나 왔는지 막대 + "OO까지" + 남은 점수
  function nextHtml(mmr, rank, cut, dcut) {
    const nx = nextOf(mmr, rank, cut, dcut);
    if (nx.top) return gauge(1, "이터니티까지", "0 RP");
    const span = mmr + nx.need - nx.from;
    const p = span > 0 ? Math.max(0, Math.min(1, (mmr - nx.from) / span)) : 1;
    return gauge(p, nx.n + "까지", needText(nx));
  }

  const gauge = (p, label, value) =>
    `<div class="bar"><div style="width:${(p * 100).toFixed(2)}%"></div></div>` +
    `<div class="tx"><span>${esc(label)}</span><span>${esc(value)}</span></div>`;

  const needText = (nx) =>
    nx.rk && nx.need === 0 ? `순위 ${fmt(nx.rk)}위 이내` : `${fmt(nx.need)} RP`;

  // ===== 시간 표시 (남은 시즌 · 다음 갱신) =====

  // 남은 시간을 "dd일 hh:mm:ss"로
  function remain(endMs) {
    if (!endMs) return "-";
    const ms = endMs - Date.now();
    if (isNaN(ms)) return "-";
    if (ms <= 0) return "종료";
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${d}일 ${z(h)}:${z(m)}:${z(s % 60)}`;
  }

  // 남은 시즌 기간: 진행 막대 + "시즌 n%" + 남은 시간.
  // 시즌 시작일을 모르면 막대 없이 남은 시간만 보여줘요.
  function seasonHtml(startMs, endMs) {
    const r = remain(endMs);
    let bar = "";
    let pct = "";
    if (startMs && endMs && endMs > startMs) {
      const p = Math.max(0, Math.min(1, (Date.now() - startMs) / (endMs - startMs)));
      bar = `<div class="bar"><div style="width:${(p * 100).toFixed(2)}%"></div></div>`;
      pct = `<span>시즌 ${Math.floor(p * 100)}%</span>`;
    }
    return `${bar}<div class="tx${pct ? "" : " only"}">${pct}<span>${esc(r)}</span></div>`;
  }

  // 다음 갱신까지 남은 시간 "m:ss".
  // 설정 화면 미리보기는 자동으로 다시 조회하지 않아서, 모양만 보여주도록 3분 주기로 반복해요.
  function nextText() {
    if (!nextAt) return "-";
    let ms = nextAt - Date.now();
    if (!overlayMode) ms = ((ms % REFRESH_MS) + REFRESH_MS) % REFRESH_MS;
    const s = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(s / 60)}:${z(s % 60)}`;
  }

  // ===== 오버레이 그리기 =====

  const row = (label, value, cls) =>
    `<div class="stat"><span>${esc(label)}</span><b${cls ? ` class="${cls}"` : ""}>${esc(value)}</b></div>`;

  const chipCls = (r) => (r <= 3 ? "c" + r : r >= 8 ? "c8" : "");

  // 데이터(v)와 켜진 항목(on), 최근 순위 위치(layout)로 오버레이 HTML을 만들어요.
  function ovHtml(v) {
    if (v.err) return `<div class="ov"><span class="msg">${esc(v.err)}</span></div>`;
    if (v.wait) return `<div class="ov"><span class="empty">${esc(v.wait)}</span></div>`;
    const nod = v.mmr === null || v.mmr === undefined;
    const t = nod ? { n: "기록 없음", c: "#9aa4bd", k: "nodata" } : tierOf(v.mmr, v.rank);

    // 티어 아이콘
    const em =
      on.icon && IMGS[t.k]
        ? `<div class="em"><img src="${IMGS[t.k]}" alt="${esc(t.n)}"></div>`
        : "";

    // 닉네임 줄: 왼쪽 닉네임, 오른쪽 끝 다음 갱신까지 남은 시간
    let head = "";
    const nxt = on.refresh
      ? `<span class="nxt">다음 갱신 <b class="nx">${nextText()}</b></span>`
      : "";
    const nk = on.nick && v.nick ? `<span class="nick">${esc(v.nick)}</span>` : "";
    if (nk || nxt) head += `<div class="trow">${nk || "<span></span>"}${nxt}</div>`;

    // 티어명 줄: 티어명 바로 옆에 #랭킹
    const rk = !nod && on.rank ? `<span class="rk">#${v.rank ? fmt(v.rank) : "-"}</span>` : "";
    if (on.tier || rk) {
      const tier = on.tier ? `<span class="tier" style="color:${t.c}">${esc(t.n)}</span>` : "";
      head += `<div class="tline">${tier}${rk}</div>`;
    }

    // 점수 + 일일 점수 변화 (상승 빨간 ▲, 하락 파란 ▼)
    let dl = "";
    if (!nod && on.daily) {
      const d = v.daily || 0;
      const cls = d > 0 ? "up" : d < 0 ? "down" : "zero";
      const mark = d > 0 ? "▲" : d < 0 ? "▼" : "";
      dl = `<span class="dl ${cls}">${mark}${fmt(Math.abs(d))}</span>`;
    }
    if (on.score) {
      head += `<span class="score">${nod ? "-" : `${fmt(v.mmr)}<small>RP</small>`}${dl}</span>`;
    } else if (dl) {
      head += `<span class="score">${dl}</span>`;
    }

    // 이터니티까지
    let s = "";
    if (!nod && on.eter) {
      s +=
        t.k === "eternity"
          ? row("이터니티까지", "0 RP")
          : row("이터니티까지", needText(toRank(v.mmr, v.cut, TOP.eternity, "")));
    }
    const info =
      head || s ? `<div class="info">${head}${s ? `<div class="stats">${s}</div>` : ""}</div>` : "";

    // 아이콘·정보 묶음 아래 막대: 다음 티어까지 게이지, 남은 시즌 기간
    let sea = "";
    if (!nod && on.next) {
      sea += `<div class="sea nt">${nextHtml(v.mmr, v.rank, v.cut, v.dcut)}</div>`;
    }
    if (on.season) sea += `<div class="sea cd">${seasonHtml(v.start, v.end)}</div>`;

    // 최근 순위 칩 (가로 칸수마다 줄바꿈)
    const rec = nod ? [] : (v.recent || []).slice(0, shown);
    const n = rec.length;
    let chips = "";
    if (on.recent && n) {
      const tpl = `repeat(${Math.min(n, cols)},${layout === "v" ? "1fr" : "34px"})`;
      const items = rec.map((r) => `<span class="chip ${chipCls(r)}">${r}</span>`).join("");
      chips = `<div class="chips" style="grid-template-columns:${tpl}">${items}</div>`;
    }

    if (!em && !info && !chips && !sea) {
      return '<div class="ov"><span class="empty">표시할 정보를 선택해 주세요</span></div>';
    }
    const top = em || info ? `<div class="top">${em}${info}</div>` : "";
    const blk = top || sea ? `<div class="blk">${top}${sea}</div>` : "";
    return `<div class="ov${layout === "v" ? " v" : ""}">${blk}${chips}</div>`;
  }

  // 미리보기와 오버레이 화면을 함께 그려요.
  // 닉네임은 조회 결과(API가 돌려준 닉네임)를 쓰고, 없을 때만 링크의 닉네임을 써요.
  function draw(v) {
    lastV = v;
    const w = { ...v, nick: v.name !== undefined && v.name !== null ? v.name : curNick };
    const html = ovHtml(w);
    $("#prev").innerHTML = html;
    $("#live").innerHTML = html;
    fitChips($("#prev"));
    fitChips($("#live"));
  }

  // 칩 글자 크기: 34px 칩까지는 15px 비율 그대로, 그보다 크면 글자는 천천히 커져요 (60px 칩 = 23px).
  const chipFont = (px) => Math.round(px <= 34 ? px * 0.44 : 15 + (px - 34) * 0.3);

  // 최근 순위 칸 크기.
  // 오른쪽 배치: 왼쪽 정보 묶음 높이에 맞춘 크기(34~60px)에 칸 크기 비율(chipScale)을 곱해요.
  // 아래 배치: 칸 너비는 그대로 두고 높이·글자만 비율대로 바꿔요.
  function fitChips(root) {
    const chips = root.querySelector(".ov > .chips");
    if (!chips) return;
    const vertical = chips.parentElement.classList.contains("v");
    const blk = root.querySelector(".ov > .blk");
    const n = chips.children.length;
    let base = 34;
    if (!vertical && blk) {
      const rows = Math.ceil(n / cols);
      const gap = 5;
      const size = Math.floor((blk.offsetHeight - gap * (rows - 1)) / rows);
      base = Math.max(34, Math.min(60, size));
    }
    const px = Math.max(26, Math.round(base * chipScale)); // 너무 작아지지 않게 26px까지
    if (!vertical) {
      chips.style.gridTemplateColumns = `repeat(${Math.min(n, cols)},${px}px)`;
      chips.style.gridAutoRows = `${px}px`;
    }
    const font = `${chipFont(px)}px`;
    [...chips.children].forEach((c) => {
      if (!vertical) c.style.width = `${px}px`;
      c.style.height = `${px}px`;
      c.style.fontSize = font;
      c.style.borderRadius = `${Math.round(px * 0.24)}px`;
    });
  }

  // 1초마다 남은 시즌 기간과 다음 갱신 시간만 다시 그려요 (서버 호출 없음).
  setInterval(() => {
    if (!lastV) return;
    const seasons = document.querySelectorAll(".cd");
    if (seasons.length) {
      const html = seasonHtml(lastV.start, lastV.end);
      seasons.forEach((el) => {
        el.innerHTML = html;
      });
    }
    const timers = document.querySelectorAll(".nx");
    if (timers.length) {
      const text = nextText();
      timers.forEach((el) => {
        el.textContent = text;
      });
    }
  }, 1000);

  function setStatus(text, isError) {
    const el = $("#status");
    el.textContent = text || "";
    el.className = isError ? "err" : "";
  }

  // ===== 서버 조회 =====

  // Worker 호출. HTTP 상태와 본문 code를 함께 확인하고,
  // 429(요청 제한)면 Retry-After만큼 기다렸다가 한 번만 다시 시도해요.
  async function call(path, retried) {
    let res;
    try {
      res = await fetch(API + path, { headers: { Accept: "application/json" } });
    } catch (e) {
      throw { kind: "net" };
    }
    if (res.status === 429) {
      if (!retried) {
        const ra = Number(res.headers.get("Retry-After"));
        await sleep((ra > 0 && ra <= 30 ? ra : 3) * 1000);
        return call(path, true);
      }
      throw { kind: "limit" };
    }
    if (res.status === 401 || res.status === 403) throw { kind: "auth" };
    if (res.status === 404) throw { kind: "notfound" };
    if (!res.ok) throw { kind: "http", status: res.status };
    let d;
    try {
      d = await res.json();
    } catch (e) {
      throw { kind: "http", status: res.status };
    }
    if (!d || typeof d !== "object" || !("code" in d)) throw { kind: "http", status: "형식" };
    if (d.code !== 200) {
      if (d.code === 429) throw { kind: "limit" };
      if (d.code === 401 || d.code === 403) throw { kind: "auth" };
      if (d.code === 404) throw { kind: "notfound" };
      throw { kind: "http", status: d.code };
    }
    return d;
  }

  function errText(e) {
    switch (e && e.kind) {
      case "limit":
        return "API 호출 한도를 넘었어요. 잠시 후 다시 시도해 주세요.";
      case "auth":
        return "조회 권한이 없어요. 허용된 사이트·닉네임인지, Worker의 API 키가 올바른지 확인해 주세요.";
      case "notfound":
        return "닉네임을 찾을 수 없어요.";
      case "net":
        return "조회 서버(Worker)에 연결하지 못했어요. 네트워크나 Worker 주소를 확인해 주세요.";
      case "http":
        return `서버 오류가 발생했어요 (코드 ${e.status}).`;
      default:
        return "알 수 없는 오류가 발생했어요.";
    }
  }

  // 조회 1번 = Worker /overlay 1번. 경기 목록·랭크·컷 점수·시즌·일일 변화(KST) 계산은 Worker가 해요.
  async function fetchData(nick, count) {
    const d = await call(`/overlay?nick=${encodeURIComponent(nick)}&count=${count}`);
    return {
      name: d.name,
      mmr: d.mmr,
      rank: d.rank,
      recent: d.recent || [],
      daily: d.daily || 0,
      cut: d.cut,
      dcut: d.dcut,
      start: d.start,
      end: d.end,
    };
  }

  // 조회하고 그려요. 실패해도 한 번이라도 성공했다면 마지막 화면을 유지해요.
  let busy = false;
  let had = false;
  async function run(nick, count, quiet) {
    if (busy) return;
    busy = true;
    if (!quiet) setStatus("조회 중이에요…");
    let ok = false;
    try {
      const v = await fetchData(nick, count);
      draw(v);
      had = true;
      ok = true;
      setStatus("마지막 갱신 " + new Date().toLocaleTimeString("ko-KR"));
    } catch (e) {
      const m = errText(e);
      setStatus(m, true);
      if (!had) draw({ err: m });
    }
    busy = false;
    return ok;
  }

  // 예시 데이터
  function demo(cnt) {
    return {
      name: "예시닉네임",
      mmr: 6850,
      rank: 1123,
      recent: [1, 3, 2, 7, 1, 4, 2, 5, 6, 2, 3, 8, 1, 5, 2, 4, 6, 1, 3, 7].slice(0, cnt),
      daily: 125,
      cut: 7337,
      dcut: 6903,
      start: Date.now() - 79 * 864e5,
      end: Date.now() + 12 * 864e5 + 3 * 36e5 + 27e3,
    };
  }

  // ===== 오버레이 화면 (방송 프로그램에 넣는 링크) =====

  if (overlayMode) {
    document.body.classList.add("overlay");
    const show = params.get("show");
    (show !== null ? show.split(",") : DEF).forEach((k) => {
      on[k] = true;
    });
    layout = params.get("pos") === "v" ? "v" : "h";
    curNick = params.get("nick") || "";
    $("#setup").classList.add("hide");
    $("#live").classList.remove("hide");
    const cnt = Math.min(MAX_COUNT, Number(params.get("count")) || 10);
    shown = cnt;
    cols = Math.min(5, Math.max(1, Number(params.get("cols")) || 5)); // 예전 링크는 cols가 없어서 5칸
    chipScale = Math.min(100, Math.max(60, Number(params.get("chip")) || 100)) / 100;
    if (params.get("demo")) {
      const dv = demo(cnt);
      if (curNick) dv.name = curNick;
      draw(dv);
    } else {
      // 처음 한 번 조회하고, 이후 3분마다 다시 조회해요.
      const go = (quiet) => {
        nextAt = Date.now() + REFRESH_MS;
        run(params.get("nick"), cnt, quiet);
      };
      go(true);
      setInterval(() => go(true), REFRESH_MS);
    }
    return;
  }

  // ===== 설정 화면: 표시할 정보 =====

  // 기본 항목(DEF)은 바로 보이고, 나머지는 "추가 표시 항목"을 펼치면 보여요.
  OPTS.forEach(([key, name]) => {
    const label = document.createElement("label");
    label.className = "chk";
    label.innerHTML = `<input type="checkbox" id="o_${key}"${DEF.includes(key) ? " checked" : ""}> ${esc(name)}`;
    $(DEF.includes(key) ? "#opts" : "#optsMore").appendChild(label);
  });

  // 접혀 있어도 추가 항목이 몇 개 켜졌는지 보이게 해요.
  function showMoreCount() {
    const n = OPTS.filter(([key]) => !DEF.includes(key) && on[key]).length;
    $("#moreOn").textContent = n ? `${n}개 켜짐` : "";
  }

  // 체크박스·위치를 읽어 미리보기를 다시 그려요 (서버 호출 없음).
  function readOpts() {
    OPTS.forEach(([key]) => {
      on[key] = $("#o_" + key).checked;
    });
    layout = $("#pos").value;
    $("#pos").disabled = !on.recent;
    $("#cols").disabled = $("#rows").disabled = $("#chip").disabled = !on.recent;
    showMoreCount();
    if (lastV) draw(lastV);
  }

  // 다음 티어까지와 남은 시즌 기간은 같은 자리(아래 막대)에 나와서 둘 중 하나만 켤 수 있어요.
  const PAIR = { next: "season", season: "next" };

  function onOptChange(e) {
    const key = e.target.id.slice(2);
    if (e.target.checked && PAIR[key]) $("#o_" + PAIR[key]).checked = false;
    readOpts();
  }

  // 모두 선택: 짝 중에서는 다음 티어까지만 켜요.
  function setAllOpts(value) {
    OPTS.forEach(([key]) => {
      $("#o_" + key).checked = value && key !== "season";
    });
    readOpts();
  }

  // 처음 기본값으로: 기본 표시 항목만 켜고 최근 순위 위치는 오른쪽
  function resetOpts() {
    OPTS.forEach(([key]) => {
      $("#o_" + key).checked = DEF.includes(key);
    });
    $("#pos").value = "h";
    $("#cols").value = 5;
    $("#rows").value = 2;
    $("#chip").value = 100;
    readGrid();
    readOpts();
  }

  const selected = () => OPTS.map(([key]) => key).filter((key) => on[key]);

  $("#opts").addEventListener("change", onOptChange);
  $("#optsMore").addEventListener("change", onOptChange);
  $("#pos").addEventListener("change", readOpts);
  $("#reset").addEventListener("click", resetOpts);
  $("#allOn").addEventListener("click", () => setAllOpts(true));
  $("#allOff").addEventListener("click", () => setAllOpts(false));

  // ===== 설정 화면: 닉네임 조회 · 예시 =====

  // 미리보기는 조회 버튼을 누를 때만 서버를 불러요.
  // 마지막으로 조회에 성공한 닉네임을 기억해 두고, 오버레이 링크도 그 닉네임으로 만들어요.
  let queried = null; // { input: 입력한 닉네임, name: API가 돌려준 닉네임 }

  $("#go").addEventListener("click", () => {
    const nick = $("#nick").value.trim();
    if (!nick) {
      setStatus("닉네임을 입력해 주세요.", true);
      return;
    }
    curNick = "";
    queried = null;
    $("#link").value = "";
    const btn = $("#go");
    btn.disabled = true;
    had = false;
    draw({ wait: "조회 중이에요…" });
    run(nick, MAX_COUNT, false).then((ok) => {
      btn.disabled = false;
      if (ok) {
        queried = { input: nick, name: (lastV && lastV.name) || nick };
        nextAt = Date.now() + REFRESH_MS;
        if (lastV) draw(lastV);
      }
    });
  });

  $("#demo").addEventListener("click", () => {
    queried = null;
    $("#link").value = "";
    nextAt = Date.now() + REFRESH_MS;
    draw(demo(MAX_COUNT));
    setStatus("예시 데이터예요. 오버레이 링크는 닉네임을 조회한 뒤에 만들 수 있어요.");
  });

  // 닉네임을 바꾸는 것만으로는 미리보기가 바뀌지 않아요.
  $("#nick").addEventListener("input", () => {
    if (queried && $("#nick").value.trim() !== queried.input) {
      $("#link").value = "";
      setStatus("닉네임이 바뀌었어요. 조회를 눌러야 미리보기에 반영돼요.");
    }
  });

  // 닉네임 칸에서 엔터를 누르면 조회해요. 한글 입력 중(조합 중)의 엔터는 글자 확정이라 넘겨요.
  $("#nick").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (!$("#go").disabled) $("#go").click();
  });

  // 최근 순위 칸수 (가로 1~5 × 세로 1~4, 최대 20판)
  // 받아 둔 최근 순위에서 잘라 보여주기만 해서 바로 반영돼요 (서버 호출 없음).
  function readGrid() {
    cols = Number($("#cols").value);
    const rows = Number($("#rows").value);
    shown = cols * rows;
    $("#colsOut").textContent = cols;
    $("#rowsOut").textContent = rows;
    $("#gridOut").textContent = `${cols} × ${rows} = ${shown}판`;
    chipScale = Number($("#chip").value) / 100;
    $("#chipOut").textContent = `${$("#chip").value}%`;
    if (lastV) draw(lastV);
  }

  $("#cols").addEventListener("input", readGrid);
  $("#rows").addEventListener("input", readGrid);
  $("#chip").addEventListener("input", readGrid);

  // ===== 설정 화면: 오버레이 링크 =====

  // 지금 페이지 주소(?·# 앞까지)를 기준으로 링크를 만들어요.
  $("#mk").addEventListener("click", () => {
    if (!queried) {
      setStatus("먼저 닉네임을 조회해 주세요. 조회한 결과로 링크를 만들어요.", true);
      return;
    }
    if ($("#nick").value.trim() !== queried.input) {
      setStatus("닉네임이 바뀌었어요. 다시 조회한 뒤에 링크를 만들어 주세요.", true);
      return;
    }
    if (!/^https?:$/.test(location.protocol)) {
      $("#link").value = "";
      setStatus(
        "이 화면에서는 오버레이 링크를 만들 수 없어요. 웹 주소로 연 페이지에서 만들어 주세요.",
        true,
      );
      return;
    }
    const base = location.href.split(/[?#]/)[0];
    const query = [
      "nick=" + encodeURIComponent(queried.name),
      "count=" + shown,
      "cols=" + cols,
      "chip=" + Math.round(chipScale * 100),
      "show=" + selected().join(","),
      "pos=" + layout,
    ];
    if (API !== WORKER_URL) query.push("api=" + encodeURIComponent(API));
    $("#link").value = base + "?" + query.join("&");
    setStatus("링크를 만들었어요. 아래 링크를 방송 프로그램의 브라우저 소스 URL에 붙여넣으세요.");
  });

  $("#cp").addEventListener("click", () => {
    const box = $("#link");
    if (!box.value) return;
    box.select();
    try {
      navigator.clipboard.writeText(box.value);
    } catch (e) {
      document.execCommand && document.execCommand("copy");
    }
    setStatus("복사했어요.");
  });

  // ===== 시작 =====

  readGrid();
  readOpts();
  draw({ wait: "닉네임을 조회하면 여기에 미리보기가 나와요." });
})();
