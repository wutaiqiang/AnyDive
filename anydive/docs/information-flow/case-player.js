"use strict";

// Deterministic synthetic case renderer. It consumes the SAME seek/play clock
// as the architecture view. No own timers, model API, media or desktop access.
(() => {
  const $ = (id) => document.getElementById(id);
  const clamp = (n) => Math.min(1, Math.max(0, n));
  const smooth = (n) => {
    const p = clamp(n);
    return p * p * (3 - 2 * p);
  };
  const text = (id, value) => {
    const e = $(id);
    if (e && e.textContent !== value) e.textContent = value;
  };
  const show = (id, on) =>
    $(id)?.setAttribute("visibility", on ? "visible" : "hidden");
  const typing = (value, progress) =>
    value.slice(0, Math.floor(value.length * clamp(progress)));
  const make = (tag, cls, value) => {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (value !== undefined) item.textContent = value;
    return item;
  };

  const browser = `
    <rect width="960" height="560" fill="#dbe7ec"/>
    <rect x="18" y="18" width="924" height="524" rx="15" fill="#fff" stroke="#a7bac8"/>
    <path d="M18 70H942" stroke="#c7d5df"/>
    <circle cx="44" cy="44" r="7" fill="#ed7c78"/><circle cx="68" cy="44" r="7" fill="#ebbe5e"/><circle cx="92" cy="44" r="7" fill="#74bc96"/>
    <rect x="190" y="30" width="550" height="28" rx="7" fill="#eef3f7"/>
    <text x="225" y="50" fill="#637383" font-size="15">news.example.test · 合成网页，不访问网络</text>
    <text x="50" y="113" fill="#273f53" font-size="25" font-weight="700">晨间简报</text>
    <text x="738" y="111" fill="#647889" font-size="16">示例新闻 / 非真实报道</text>
    <g id="case-news-list">
      <text x="50" y="157" fill="#748491" font-size="17">今日关注</text>
      <rect x="48" y="177" width="652" height="86" rx="9" fill="#eaf4f1"/>
      <rect x="62" y="191" width="57" height="57" rx="7" fill="#79b6a6"/><path d="M73 234V204H91V234M95 216H109V234" fill="none" stroke="#e7fff2" stroke-width="4"/>
      <text x="140" y="213" fill="#163c36" font-size="23" font-weight="650">城市图书馆延时开放</text>
      <text x="140" y="243" fill="#6a8581" font-size="16">本地资讯 · 合成文章 A</text>
      <rect x="48" y="276" width="652" height="86" rx="9" fill="#f2f4f7"/>
      <rect x="62" y="290" width="57" height="57" rx="7" fill="#91a5d0"/>
      <text x="140" y="312" fill="#354a62" font-size="23">周末运动会报名开启</text>
      <text x="140" y="342" fill="#7c8999" font-size="16">文体资讯 · 合成文章 B</text>
      <rect x="48" y="375" width="652" height="86" rx="9" fill="#f7f2ec"/>
      <rect x="62" y="389" width="57" height="57" rx="7" fill="#d7b18b"/>
      <text x="140" y="411" fill="#655243" font-size="23">公园摄影展本周开展</text>
      <text x="140" y="441" fill="#9b8978" font-size="16">文化资讯 · 合成文章 C</text>
      <rect x="725" y="178" width="190" height="286" rx="10" fill="#f0f4f8"/>
      <text x="745" y="207" fill="#6e8498" font-size="16">定位证据（示意）</text>
      <g id="case-crops">
        <rect x="739" y="228" width="161" height="51" rx="6" fill="#dcece6" stroke="#56a087"/>
        <text id="case-crop-label" x="750" y="259" fill="#326c5c" font-size="17">refine #1</text>
        <g id="case-extra-crops"><rect x="739" y="298" width="161" height="51" rx="6" fill="#e2e5f2" stroke="#9d8fc5"/><text x="750" y="329" fill="#72668d" font-size="17">crop #2</text><rect x="739" y="368" width="161" height="51" rx="6" fill="#f2e6d5" stroke="#b99d6b"/><text x="750" y="399" fill="#8d733d" font-size="17">local zoom</text></g>
      </g>
    </g>
    <g id="case-article" visibility="hidden">
      <rect x="33" y="129" width="894" height="352" fill="#fff"/>
      <text x="52" y="158" fill="#638b92" font-size="16">← 返回列表 · 页面导航（模拟）</text>
      <text id="case-article-title" x="70" y="231" fill="#1b3c44" font-size="33" font-weight="700">城市图书馆延时开放</text>
      <text x="70" y="273" fill="#83939c" font-size="17">合成文章 · 只演示“是否打开了目标页面”</text>
      <text x="70" y="329" fill="#556a75" font-size="21">这是用于演示定位和导航的占位内容。</text>
      <text x="70" y="369" fill="#556a75" font-size="21">不包含真实新闻事实，也不连接真实网站。</text>
      <path d="M70 414H708M70 435H630" stroke="#edf1f4" stroke-width="10" stroke-linecap="round"/>
    </g>
    <rect id="case-target" x="45" y="174" width="658" height="92" rx="12" fill="none" stroke="#2b9775" stroke-width="4" stroke-dasharray="10 6"/>
    <g id="case-candidates"><circle id="case-point-a" r="10" fill="#f5bc6c" stroke="#966023" stroke-width="2"/><circle id="case-point-b" r="8" fill="#b7a0f4"/><circle id="case-point-c" r="7" fill="#69d5b0"/></g>
    <rect x="45" y="487" width="867" height="35" rx="7" fill="#edf5f4"/>
    <text id="case-browser-status" x="61" y="511" fill="#426d68" font-size="17">等待用户指令</text>
    <circle id="case-click-ring" fill="none" stroke="#e5ac4f" stroke-width="5"/>
    <g id="case-cursor"><path d="M0 0L0 30L8 23L15 39L22 36L15 21L26 20Z" fill="#fff" stroke="#243c52" stroke-width="2"/></g>
    <g id="case-speech-bubble"><rect x="87" y="315" width="786" height="139" rx="16" fill="#132e44" fill-opacity=".96"/><text x="112" y="346" fill="#89bcd8" font-size="16">助手朗读 / 文本输出（模拟）</text><text id="case-bubble-text" x="112" y="391" fill="#dcf4ed" font-size="25"/><path id="case-wave" d="M114 427H834" fill="none" stroke="#6ee2bd" stroke-width="3"/></g>
  `;

  const person = (
    id,
    x,
    color,
    name,
  ) => `<g id="${id}" transform="translate(${x} 68)">
    <rect x="-85" y="200" width="170" height="212" rx="55" fill="${color}"/>
    <rect x="-24" y="166" width="48" height="58" rx="15" fill="#d6a585"/>
    <ellipse cx="0" cy="118" rx="67" ry="83" fill="#e9b997"/>
    <path d="M-65 128Q-87 22 -18 30Q61 -2 71 83L59 112Q26 43 -10 83Q-50 62 -65 128" fill="#333b49"/>
    <path d="M-38 118Q-28 110 -18 118M19 118Q29 110 39 118" fill="none" stroke="#5c433b" stroke-width="5" stroke-linecap="round"/>
    <path d="M-17 151Q0 164 20 150" fill="none" stroke="#b37165" stroke-width="4" stroke-linecap="round"/>
    <text x="0" y="446" text-anchor="middle" fill="#c6dbe5" font-size="19">${name}</text>
  </g>`;
  const handPaths = {
    rock: "M-38 24L-39 -7Q-40 -21 -28 -21Q-15 -21 -15 -8L-15 -25Q-12 -37 0 -31L5 -9L8 -29Q17 -41 27 -28L30 -4Q41 -26 48 -8L49 27Q47 53 17 56L-12 52Z",
    scissors:
      "M-25 26L-40 -64Q-43 -81 -29 -79L-7 -16L7 -86Q10 -102 23 -95L14 -5Q42 -26 47 -8L47 28Q38 55 5 55L-28 42Z",
    paper:
      "M-37 26L-62 -23Q-64 -38 -51 -35L-28 -7L-32 -66Q-30 -81 -17 -74L-10 -19L-5 -90Q0 -104 11 -92L12 -22L26 -83Q35 -96 43 -82L33 -12L49 -57Q61 -70 68 -54L48 31Q37 59 3 57Z",
  };
  const camera = (mark) => `
    <defs><linearGradient id="case-room" x2="1" y2="1"><stop stop-color="#19364a"/><stop offset="1" stop-color="#42756f"/></linearGradient></defs>
    <rect width="960" height="560" fill="url(#case-room)"/>
    <rect x="42" y="42" width="876" height="422" rx="21" fill="#5f8992" fill-opacity=".3" stroke="#92b6ba" stroke-opacity=".3"/>
    <path d="M50 455H910" stroke="#a2c1c4" stroke-opacity=".3"/>
    <text x="40" y="32" fill="#d3e9ec" font-size="16">相机画面（矢量模拟）</text>
    <text id="case-frame-label" x="664" y="32" fill="#badfe2" font-size="16">采样帧 F01</text>
    ${mark ? person("case-owner-avatar", 423, "#3a677b", "主人（示意，不做身份识别）") : person("case-avatar-left", 250, "#567d93", "人物 A（示意）") + person("case-avatar-right", 697, "#9a7192", "人物 B（示意）")}
    ${mark ? `<path d="M697 421L781 339" stroke="#193a5b" stroke-width="15" stroke-linecap="round"/><path d="M697 421L687 435L706 429" fill="#edd4ad"/><rect x="32" y="498" width="896" height="35" rx="8" fill="#10293d"/><text id="case-camera-status" x="50" y="522" fill="#b9e0df" font-size="18"></text><g id="case-camera-mini"><rect x="778" y="378" width="137" height="92" rx="9" fill="#1e4654" stroke="#89c3c1"/><circle id="case-mini-head" cx="845" cy="414" r="19" fill="#dcad8d"/><text x="789" y="459" fill="#b3d6d7" font-size="12">相机仍在采样</text></g><ellipse id="case-mark-circle" cx="423" cy="129" rx="83" ry="57" fill="#b692ff" fill-opacity=".12" stroke="#c4a9ff" stroke-width="6" stroke-dasharray="440"/><rect id="case-mark-time" x="307" y="219" width="235" height="6" rx="3" fill="#c4a9ff"/>` : `<path d="M311 337L361 344" stroke="#e9b997" stroke-width="37" stroke-linecap="round"/><path d="M634 337L588 344" stroke="#e9b997" stroke-width="37" stroke-linecap="round"/><g id="case-hand-left"><path id="case-hand-left-path" fill="#e9b997" stroke="#b67b61" stroke-width="3" stroke-linejoin="round"/></g><g id="case-hand-right"><path id="case-hand-right-path" fill="#e9b997" stroke="#b67b61" stroke-width="3" stroke-linejoin="round"/></g><text id="case-pose-left" x="300" y="452" fill="#d2edeb" font-size="18"></text><text id="case-pose-right" x="600" y="452" fill="#eedbea" font-size="18"></text><rect x="247" y="482" width="466" height="52" rx="12" fill="#10293d"/><text id="case-verdict" x="480" y="516" text-anchor="middle" fill="#a9f0cc" font-size="23"></text>`}
  `;

  const video = `
    <rect width="960" height="560" fill="#0b192d"/>
    <rect x="24" y="24" width="912" height="465" rx="16" fill="#91b7c2"/>
    <circle id="case-video-sun" cx="745" cy="125" r="45" fill="#f5d491"/>
    <path d="M24 385L226 117L435 388L607 185L846 407L936 260V489H24Z" fill="#477e7c"/>
    <path d="M24 433L321 289L601 473L780 312L936 433V489H24Z" fill="#2d615e"/>
    <text x="52" y="66" fill="#f0fcff" font-size="20">外放视频 · 合成片段</text>
    <rect x="94" y="347" width="772" height="111" rx="12" fill="#07192c" fill-opacity=".86"/>
    <text id="case-source-caption" x="124" y="389" fill="#d5e5ee" font-size="23"></text>
    <text id="case-translated-caption" x="124" y="429" fill="#9af1d0" font-size="26"></text>
    <path d="M55 520H902" stroke="#2a4359" stroke-width="7" stroke-linecap="round"/>
    <path id="case-video-progress" d="M55 520H55" stroke="#83e6c5" stroke-width="7" stroke-linecap="round"/>
  `;

  const glyphs = {
    M: "M0 44V0L14 23L28 0V44",
    E: "M27 0H0V44H27M0 22H23",
    R: "M0 44V0H16Q30 0 28 12Q28 23 13 23H0M13 23L29 44",
    Y: "M0 0L14 24L29 0M14 24V44",
    C: "M29 7Q20 -3 8 2Q-3 9 1 32Q7 49 29 38",
    H: "M0 0V44M28 0V44M0 22H28",
    I: "M0 0H24M12 0V44M0 44H24",
    S: "M29 6Q4 -6 1 12Q1 23 22 23Q38 43 12 44L0 38",
    T: "M0 0H30M15 0V44",
    A: "M0 44L15 0L30 44M7 26H23",
  };
  function drawing() {
    const strokes = [
      ["M468 78Q466 37 511 39L529 73", "#ac1e35", 12],
      ["M451 85Q484 72 521 84", "#a92735", 13],
      [
        "M477 100L465 136L439 163L459 160L420 204L450 199L392 249L429 243L371 301Q480 327 589 301L533 243L569 250L511 198L540 204L502 160L521 164L495 135Z",
        "#185f40",
        10,
      ],
      ["M458 309V344H499V310", "#714833", 10],
      ["M443 178Q481 207 519 178", "#b32039", 7],
      ["M418 229Q480 269 544 229", "#b32039", 7],
      ["M397 284Q480 316 565 282", "#b32039", 7],
      ["M455 139A7 7 0 1 0 469 139A7 7 0 1 0 455 139", "#b92539", 6],
      ["M493 211A7 7 0 1 0 507 211A7 7 0 1 0 493 211", "#c38325", 6],
      ["M434 261A8 8 0 1 0 450 261A8 8 0 1 0 434 261", "#af2140", 6],
      ["M520 285A7 7 0 1 0 534 285A7 7 0 1 0 520 285", "#c38325", 6],
      ["M534 67A10 10 0 1 0 554 67A10 10 0 1 0 534 67", "#b32039", 7],
    ].map(([d, color, width]) => ({ d, color, width, x: 0, y: 0 }));
    let x = 183;
    for (const letter of "MERRY CHRISTMAS") {
      if (letter === " ") {
        x += 23;
        continue;
      }
      strokes.push({
        d: glyphs[letter],
        color: x < 400 ? "#a72239" : "#175c3c",
        width: 5,
        x,
        y: 394,
      });
      x += 44;
    }
    return {
      strokes,
      html: `<rect width="960" height="560" fill="#f6f0e0"/><path d="M20 365H940M20 470H940" stroke="#e6d9c2" stroke-width="1"/><text x="30" y="32" fill="#89775c" font-size="17">桌面透明绘制层 · 矢量模拟</text><g id="case-ink-strokes">${strokes.map((s, i) => `<path id="case-stroke-${i}" transform="translate(${s.x} ${s.y})" d="${s.d}" fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-linecap="round" stroke-linejoin="round"/>`).join("")}</g><circle id="case-pen" r="7" fill="#163e4c" stroke="#fff" stroke-width="2"/><text id="case-ink-status" x="34" y="521" fill="#7b6449" font-size="19">等待绘制工具</text>`,
    };
  }

  function create() {
    let scene = "";
    let miss = false;
    let round = 1;
    let cleared = false;
    let signature = "";
    let strokes = [];
    let rows = [];
    const get = () => ({ miss, round, cleared });

    function reset(id, tracks) {
      scene = id;
      miss = false;
      round = 1;
      cleared = false;
      signature = "";
      strokes = [];
      const draw = id === "draw" ? drawing() : null;
      $("case-art").innerHTML = draw
        ? draw.html
        : id === "watch" || id === "mark"
          ? camera(id === "mark")
          : id === "translation"
            ? video
            : browser;
      if (draw)
        strokes = draw.strokes.map((s, i) => ({
          ...s,
          path: $(`case-stroke-${i}`),
          length: $(`case-stroke-${i}`).getTotalLength(),
        }));
      const title =
        id === "watch"
          ? "合成相机：石头剪刀布裁判"
          : id === "mark"
            ? "合成相机：头发短时圈注"
            : id === "draw"
              ? "合成桌面：圣诞树和手写字母"
              : id === "translation"
                ? "合成视频：系统音翻译"
                : "合成网页：指令、定位和结果";
      text("case-scene-title", title);
      $("case-miss").hidden = !["click", "parallel"].includes(id);
      $("case-round").hidden = id !== "watch";
      $("case-clear").hidden = id !== "draw";
      $("case-interrupt").hidden = [
        "watch",
        "mark",
        "draw",
        "translation",
      ].includes(id);
      $("case-miss").setAttribute("aria-pressed", "false");
      $("case-requests").replaceChildren();
      rows = tracks.map((track) => {
        const row = make("div", "case-request");
        const head = make("div", "case-request-heading");
        const status = make("span", "");
        head.append(make("span", track.color, track.name), status);
        const bar = make("div", "case-request-track");
        const fill = make("div", track.color);
        bar.append(fill);
        row.append(head, bar);
        $("case-requests").append(row);
        return { row, status, fill, track };
      });
      $("case-scene").dataset.scenario = scene;
    }

    function drawBrowser(u) {
      const click = scene === "click" || scene === "parallel";
      const article = click && u >= 6.65;
      const wrong = miss && u >= 6.65 && u < 8.55;
      show("case-news-list", !article);
      show("case-article", article);
      show("case-target", click && u >= 3 && u < 6.65);
      show("case-crops", click && u >= 4 && u < 6.65);
      show("case-extra-crops", scene === "parallel");
      text("case-crop-label", scene === "parallel" ? "crop #1" : "refine #1");
      show("case-candidates", click && u >= 4 && u < 6);
      show("case-cursor", click && u >= 3);
      show("case-speech-bubble", scene === "interrupt" || scene === "text");
      text(
        "case-article-title",
        wrong ? "周末运动会报名开启" : "城市图书馆延时开放",
      );
      $("case-article-title").setAttribute(
        "fill",
        wrong ? "#a44a4a" : "#1b3c44",
      );
      const p = smooth((u - 4) / 2);
      let x = 780 + (302 - 780) * p;
      let y = 442 + ((miss && u < 8 ? 318 : 219) - 442) * p;
      if (miss && u >= 8) {
        x = 302;
        y = 318 - 99 * smooth((u - 8) / 0.5);
      }
      $("case-cursor").setAttribute("transform", `translate(${x} ${y})`);
      $("case-cursor").dataset.x = x.toFixed(2);
      $("case-cursor").dataset.y = y.toFixed(2);
      const spread = 24 * (1 - clamp((u - 4) / 1.6));
      for (const [id, dx, dy] of [
        ["a", -1, 0.3],
        ["b", 1, -0.5],
        ["c", 0.3, 1],
      ]) {
        $(`case-point-${id}`).setAttribute("cx", 302 + spread * dx);
        $(`case-point-${id}`).setAttribute("cy", 219 + spread * dy);
        show(`case-point-${id}`, scene === "parallel" || id === "a");
      }
      const localClick = miss && u >= 8 ? u - 8.3 : u - 6;
      show("case-click-ring", click && localClick >= 0 && localClick < 0.65);
      $("case-click-ring").setAttribute("cx", x);
      $("case-click-ring").setAttribute("cy", y);
      $("case-click-ring").setAttribute(
        "r",
        12 + 36 * clamp(localClick / 0.65),
      );
      $("case-click-ring").setAttribute(
        "opacity",
        1 - clamp(localClick / 0.65),
      );
      $("case-scene").dataset.page = article
        ? wrong
          ? "wrong-article"
          : "target-article"
        : "list";
      const state = !click
        ? "文本显示 / 音量变化均为合成演示"
        : u < 2
          ? "等待意图准入"
          : u < 4
            ? "Pilot 选定：城市图书馆延时开放"
            : u < 6
              ? scene === "parallel"
                ? "crop #1 / crop #2 / zoom 并行定位"
                : "默认 refine：一路局部细化"
              : u < 7
                ? "commit：租约通过，执行一次点击"
                : wrong
                  ? "导航复核：目标不符 → 保留原 Goal，有限修正"
                  : u < 9
                    ? "目标页面已打开 → 导航复核"
                    : "目标通过复核 → 输出简短回执";
      text("case-browser-status", state);
      return wrong;
    }

    function drawWatch(u) {
      const settled = u >= 4;
      const left = round % 2 ? "rock" : "scissors";
      const right = round % 2 ? "scissors" : "paper";
      const offset = settled ? 0 : Math.sin(u * 8) * 16;
      $("case-hand-left-path").setAttribute(
        "d",
        handPaths[settled ? left : "paper"],
      );
      $("case-hand-right-path").setAttribute(
        "d",
        handPaths[settled ? right : "rock"],
      );
      $("case-hand-left").setAttribute(
        "transform",
        `translate(${377 + offset} ${333 - offset / 3}) scale(.85)`,
      );
      $("case-hand-right").setAttribute(
        "transform",
        `translate(${578 - offset} ${333 + offset / 3}) scale(.85)`,
      );
      text(
        "case-frame-label",
        `第 ${round} 局 · 合成帧 F${String(1 + Math.floor(u * 4)).padStart(2, "0")}`,
      );
      const labels = { rock: "石头", scissors: "剪刀", paper: "布" };
      text("case-pose-left", settled ? `左：${labels[left]}` : "动作尚未稳定");
      text(
        "case-pose-right",
        settled ? `右：${labels[right]}` : "动作尚未稳定",
      );
      text(
        "case-verdict",
        u < 4
          ? "waiting · 继续观察"
          : u < 6
            ? "稳定局面 → 判断 / 去重"
            : u < 7
              ? "左边赢了"
              : "同一局面：不重复播报",
      );
      $("case-scene").dataset.pose = settled ? `${left}:${right}` : "moving";
      $("case-scene").dataset.verdictCount = u >= 6 ? "1" : "0";
    }

    function drawMark(u) {
      // Once the request samples the scene, the large image stays frozen. The
      // small preview still changes: do not imply real object tracking.
      const frozen = u >= 3;
      const offset = frozen ? Math.sin(3 * 2) * 13 : Math.sin(u * 2) * 13;
      $("case-owner-avatar").setAttribute(
        "transform",
        `translate(${423 + offset} 68)`,
      );
      const visible = u >= 5 && u < 5.97;
      show("case-mark-circle", visible);
      show("case-mark-time", visible);
      $("case-mark-circle").setAttribute("cx", 423 + offset);
      $("case-mark-circle").setAttribute(
        "stroke-dashoffset",
        440 * (1 - clamp((u - 5) * 3)),
      );
      $("case-mark-time").setAttribute("width", 235 * (1 - clamp(u - 5)));
      $("case-mini-head").setAttribute("cx", 845 + Math.sin(u * 4) * 8);
      text(
        "case-frame-label",
        frozen
          ? "定位证据：采样帧 F13 · 已固定"
          : `采样帧 F${String(1 + Math.floor(u * 4)).padStart(2, "0")}`,
      );
      text(
        "case-camera-status",
        u < 3
          ? "Pilot 选择 visual_hint(target=头发, source=camera)"
          : u < 5
            ? "冻结本次定位证据，等待有效结果"
            : visible
              ? "显示圈注快照 · 2.5 s 生命周期（此处加速演示）"
              : "本次圈注消退，相机继续采样",
      );
      $("case-scene").dataset.mark = visible ? "visible" : "absent";
      $("case-scene").dataset.frame = frozen
        ? "F13"
        : `F${1 + Math.floor(u * 4)}`;
    }

    function drawInk(u) {
      const progress = cleared ? 0 : clamp((u - 2.15) / 1.65);
      const amount = progress * strokes.length;
      let visible = 0;
      for (const [i, stroke] of strokes.entries()) {
        const fraction = clamp(amount - i);
        stroke.path.setAttribute(
          "stroke-dasharray",
          `${stroke.length} ${stroke.length}`,
        );
        stroke.path.setAttribute(
          "stroke-dashoffset",
          stroke.length * (1 - fraction),
        );
        stroke.path.setAttribute(
          "visibility",
          fraction > 0 ? "visible" : "hidden",
        );
        if (fraction > 0) visible++;
        if (fraction > 0 && fraction < 1) {
          const point = stroke.path.getPointAtLength(stroke.length * fraction);
          $("case-pen").setAttribute("cx", point.x + stroke.x);
          $("case-pen").setAttribute("cy", point.y + stroke.y);
        }
      }
      show("case-pen", progress > 0 && progress < 1);
      text(
        "case-ink-status",
        cleared
          ? "已清除绘图（模拟指令）"
          : progress === 0
            ? "等待模型绘制工具参数"
            : progress === 1
              ? "圣诞树 + MERRY CHRISTMAS · 完成"
              : `逐笔绘制：${visible} / ${strokes.length} 笔`,
      );
      $("case-scene").dataset.drawnStrokes = String(visible);
      $("case-scene").dataset.cleared = String(cleared);
    }

    function drawVideo(u) {
      const x = 745 + Math.sin(u * 0.4) * 28;
      $("case-video-sun").setAttribute("cx", x);
      $("case-video-progress").setAttribute(
        "d",
        `M55 520H${55 + 847 * clamp(u / 6)}`,
      );
      text(
        "case-source-caption",
        typing("Welcome to the evening news.", (u - 0.2) / 1.2),
      );
      text(
        "case-translated-caption",
        u >= 3 ? typing("欢迎收看晚间新闻。", (u - 3) * 2) : "",
      );
    }

    function render({ id, position, scenario, index }) {
      if (scene !== id) reset(id, scenario.tracks);
      const u = position * scenario.steps.length;
      let owner = "",
        answer = "",
        volume = 0,
        outcome = "",
        target = "desktop";
      let wrong = false;
      if (["click", "parallel", "interrupt", "text"].includes(scene))
        wrong = drawBrowser(u);
      if (scene === "click" || scene === "parallel") {
        owner = typing("打开“城市图书馆延时开放”这条新闻。", u * 1.5);
        answer = u >= 9 ? typing("已打开目标新闻。", (u - 9) * 2) : "";
        volume = u >= 9 ? 0.8 : 0;
        outcome = wrong
          ? "偏点被发现：下一步只修正同一导航目标"
          : u >= 9
            ? `已打开正确目标 · ${miss ? "2 次点击（含一次修正）" : "1 次点击"}（模拟）`
            : miss
              ? "已注入偏点分支；不代表所有动作都有通用恢复"
              : "观察鼠标移动、候选收敛、点击与页面切换";
      } else if (scene === "interrupt") {
        owner =
          u < 1
            ? "（主人尚未开口，旧语音正在播放）"
            : u < 4
              ? typing("不，打开第二条新闻。", (u - 1) / 2.4)
              : "不，打开第二条新闻。";
        const old = typing("这篇新闻介绍了图书馆的开放安排……", (u + 0.5) / 4);
        answer =
          u < 4
            ? old
            : u < 7
              ? "旧语音已停；新的指令正在独立处理。"
              : typing("好的，改为第二条新闻。", (u - 7) * 1.6);
        volume = u < 2 ? 1 : u < 4 ? 0.22 : u < 7 ? 0 : 0.8;
        outcome =
          u < 2
            ? "旧回复播放中；耳 / 眼仍可接收输入"
            : u < 4
              ? "有效 partial → duck 到 22%（示意）"
              : u < 7
                ? "有效 final → 旧 speech token 作废"
                : "新 token 的回复开始输出";
        text("case-bubble-text", answer);
        const wave = Array.from(
          { length: 49 },
          (_, i) =>
            `${i ? "L" : "M"}${114 + i * 15} ${424 + Math.sin(i * 1.7 + u * 13) * 9 * volume}`,
        ).join(" ");
        $("case-wave").setAttribute("d", wave);
        $("case-speech-bubble").setAttribute(
          "opacity",
          u >= 4 && u < 7 ? 0.65 : 1,
        );
      } else if (scene === "text") {
        owner = typing("这条新闻讲了什么？", (u + 0.05) * 1.4);
        answer =
          u >= 2
            ? typing("这是一条关于图书馆延时开放的示例新闻。", (u - 2) / 1.3)
            : "";
        outcome = "ASR / TTS 都关闭；文本和图片通道仍在工作";
        text("case-bubble-text", answer || "模型正在读取本轮相关画面……");
        show("case-wave", false);
      } else if (scene === "watch") {
        drawWatch(u);
        target = "camera-observation";
        owner =
          round === 1
            ? "请你担任石头剪刀布裁判。"
            : `第 ${round} 局：没有新的文字 / 语音输入，只改变相机画面。`;
        answer =
          u >= 6 && u < 7
            ? "左边赢了。"
            : u >= 7
              ? "（同一局面，不重复回应）"
              : "（等待清晰、稳定的动作）";
        volume = u >= 6 && u < 7 ? 0.8 : 0;
        outcome =
          u >= 7
            ? "同一个事件仅播报一次；可以点击“下一局”"
            : "只有显式观察 Goal，画面才可触发判断";
      } else if (scene === "mark") {
        drawMark(u);
        target = "camera";
        owner = typing("圈出我的头发。", u * 1.5);
        answer = u >= 5 ? "已在本次相机采样画面上圈出。" : "";
        outcome =
          u >= 5
            ? "冻结快照圈注，不是跟头实时追踪"
            : "原话 → visual_hint → 独立定位 → 版本校验 → 显示";
      } else if (scene === "draw") {
        drawInk(u);
        owner = cleared
          ? "清除画面。"
          : typing("在屏幕画圣诞树，再写 Merry Christmas。", (u + 0.1) * 1.2);
        answer = cleared ? "已清除。（模拟）" : u >= 3.8 ? "画好了。" : "";
        outcome = cleared
          ? "演示画层已清除；重播可重新绘制"
          : "一笔一笔画完树，再在下方写字母";
      } else if (scene === "translation") {
        drawVideo(u);
        target = "system-audio + desktop";
        owner =
          u >= 2
            ? typing("保留字幕，别继续念了。", (u - 2) * 1.5)
            : "（外放媒体已进入独立翻译通道）";
        answer = u >= 5 ? "好的，保留字幕。" : "";
        volume = u >= 3 && u < 4 ? 0.22 : 0;
        outcome = "字幕与主人指令各走各的请求；媒体声音不是控制指令";
      }
      text("case-input", owner || "…");
      text("case-output", answer || "（此时不抢话）");
      text("case-outcome", outcome);
      text("case-volume-number", `${Math.round(volume * 100)}%`);
      text(
        "case-audio-label",
        scene === "text" ? "TTS 已关闭" : "TTS 音量（模拟）",
      );
      $("case-volume").style.width = `${volume * 100}%`;
      $("case-volume").dataset.volume = String(volume);
      text("case-clock", `演示进度 ${Math.round(position * 100)}%`);
      const rev = scene === "interrupt" && u >= 4 ? 13 : 12;
      text("case-revision", `revision ${rev}`);
      text(
        "case-state-title",
        wrong
          ? "导航复核发现偏点"
          : cleared
            ? "绘图已清除"
            : scenario.steps[index].title,
      );
      text(
        "case-state-note",
        wrong
          ? "这是特定导航路径的合成修正示例，不能外推为任何操作都可自动重试。"
          : scenario.steps[index].detail,
      );
      $("case-seek").value = Math.round(position * 1000);
      $("case-seek").setAttribute(
        "aria-valuetext",
        `步骤 ${index + 1}：${scenario.steps[index].title}`,
      );
      text(
        "case-progress-caption",
        `步骤 ${index + 1} / ${scenario.steps.length} · 拖动可回看同一时刻`,
      );
      for (const row of rows) {
        const { track } = row;
        const state =
          u < track.start
            ? "等待"
            : u < track.end
              ? "独立运行"
              : track.cancelled
                ? "已取消"
                : "已结束";
        row.status.textContent = state;
        row.row.dataset.state = state;
        row.fill.style.width = `${clamp((u - track.start) / (track.end - track.start)) * 100}%`;
      }
      const key = `${scene}:${index}:${miss}:${round}:${cleared}`;
      if (key !== signature) {
        signature = key;
        $("case-events").replaceChildren();
        for (let i = Math.max(0, index - 3); i <= index; i++) {
          const item = make(
            "li",
            i === index ? "current" : "",
            `${String(i + 1).padStart(2, "0")} · ${scenario.steps[i].title}`,
          );
          $("case-events").append(item);
        }
        $("case-packet").textContent = JSON.stringify(
          {
            synthetic: true,
            scope: target,
            revision: rev,
            input:
              scene === "watch" && round > 1
                ? { newUserCommand: false, round, source: "camera.frame" }
                : owner,
            evidence: target.includes("camera")
              ? scene === "mark" && index >= 3
                ? "camera:F13"
                : `camera:F${1 + index * 4}`
              : "screen:synthetic-current-frame",
            stage: scenario.steps[index].phase,
            independentWork: rows
              .filter((r) => u >= r.track.start && u < r.track.end)
              .map((r) => r.track.name),
            ...(scene === "interrupt" && index >= 4
              ? { oldSpeechToken: "cancelled", newIntentRevision: 13 }
              : {}),
            ...(miss ? { simulatedNavigationMiss: true } : {}),
          },
          null,
          2,
        );
      }
    }

    return {
      reset,
      render,
      get,
      toggleMiss() {
        miss = !miss;
        signature = "";
        $("case-miss").setAttribute("aria-pressed", String(miss));
        return miss;
      },
      nextRound() {
        round++;
        signature = "";
      },
      clear() {
        cleared = true;
        signature = "";
      },
    };
  }
  window.AnyDiveCasePlayer = Object.freeze({ create });
})();
