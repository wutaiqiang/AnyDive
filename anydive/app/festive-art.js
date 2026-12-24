(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AnyDiveFestiveArt = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  const shapes = Object.freeze(["tree", "heart", "text"]);
  const aliases = new Map([
    ["tree", "tree"],
    ["christmas", "tree"],
    ["christmas-tree", "tree"],
    ["christmas tree", "tree"],
    ["xmas", "tree"],
    ["heart", "heart"],
    ["love", "heart"],
    ["text", "text"],
    ["name", "text"],
  ]);
  const labels = {
    tree: "Christmas tree",
    heart: "Heart",
    text: "Name card",
  };

  function normalize(shape) {
    if (typeof shape !== "string") return null;
    return aliases.get(shape.trim().toLowerCase().replace(/\s+/g, " ")) || null;
  }

  function treeMarkup() {
    const ornaments = [
      [185, 128, 8, "#ef4444", "orn1"],
      [235, 122, 8, "#fbbf24", "orn2"],
      [211, 151, 7, "#38bdf8", "orn3"],
      [164, 207, 9, "#38bdf8", "orn4"],
      [202, 190, 8, "#ef4444", "orn1"],
      [248, 213, 9, "#fbbf24", "orn2"],
      [220, 242, 8, "#f8fafc", "orn3"],
      [151, 247, 7, "#ef4444", "orn4"],
      [155, 302, 9, "#fbbf24", "orn2"],
      [196, 282, 8, "#ef4444", "orn1"],
      [230, 301, 9, "#38bdf8", "orn3"],
      [270, 326, 9, "#ef4444", "orn4"],
      [211, 338, 9, "#fbbf24", "orn2"],
      [171, 348, 8, "#38bdf8", "orn1"],
    ]
      .map(
        ([x, y, r, color, kind]) => `
          <g class="ornament ${kind}">
            <circle cx="${x}" cy="${y}" r="${r + 7}" fill="${color}" opacity=".16"/>
            <circle cx="${x}" cy="${y}" r="${r}" fill="${color}" stroke="#fff" stroke-opacity=".45" stroke-width="1.5"/>
            <circle cx="${x - r * 0.28}" cy="${y - r * 0.3}" r="${r * 0.3}" fill="#fff" opacity=".65"/>
          </g>`,
      )
      .join("");
    const snow = [
      [62, 90, 3.2, "s1"],
      [112, 48, 2.5, "s2"],
      [292, 62, 3, "s3"],
      [354, 112, 2.6, "s4"],
      [48, 196, 2.4, "s5"],
      [377, 214, 3.1, "s6"],
      [90, 292, 2.8, "s7"],
      [336, 304, 2.2, "s8"],
      [120, 386, 2.5, "s6"],
      [288, 396, 2.7, "s3"],
      [344, 52, 1.8, "s2"],
      [72, 342, 2, "s4"],
    ]
      .map(
        ([cx, cy, r, cls]) =>
          `<circle class="snow ${cls}" cx="${cx}" cy="${cy}" r="${r}" fill="#f0f9ff" opacity=".85"/>`,
      )
      .join("");
    const sparkles = [
      [82, 118, 1.05, "sp1", "#fff2b2"],
      [340, 154, 0.9, "sp2", "#fde68a"],
      [69, 258, 0.7, "sp3", "#bae6fd"],
      [350, 270, 0.85, "sp4", "#fde68a"],
      [142, 68, 0.55, "sp5", "#ffffff"],
      [280, 78, 0.65, "sp2", "#fff2b2"],
    ]
      .map(
        ([x, y, scale, cls, color]) => `
          <g transform="translate(${x} ${y}) scale(${scale})">
            <path class="spark ${cls}"
              d="M0 -11 Q2 -2 11 0 Q2 2 0 11 Q-2 2 -11 0 Q-2 -2 0 -11Z" fill="${color}"/>
          </g>`,
      )
      .join("");
    return `
      <svg viewBox="0 0 420 440" aria-hidden="true">
        <defs>
          <radialGradient id="holidayHalo" cx="50%" cy="45%" r="52%">
            <stop offset="0" stop-color="#fff4b8" stop-opacity=".34"/>
            <stop offset=".55" stop-color="#38bdf8" stop-opacity=".1"/>
            <stop offset="1" stop-color="#38bdf8" stop-opacity="0"/>
          </radialGradient>
          <linearGradient id="treeTierA" x1="0" y1="0" x2=".2" y2="1">
            <stop offset="0" stop-color="#5ee6ad"/>
            <stop offset="1" stop-color="#16a37a"/>
          </linearGradient>
          <linearGradient id="treeTierB" x1="0" y1="0" x2=".25" y2="1">
            <stop offset="0" stop-color="#31c98e"/>
            <stop offset="1" stop-color="#0c8067"/>
          </linearGradient>
          <linearGradient id="treeTierC" x1="0" y1="0" x2=".25" y2="1">
            <stop offset="0" stop-color="#12a679"/>
            <stop offset="1" stop-color="#075e54"/>
          </linearGradient>
          <linearGradient id="treeTrunk" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stop-color="#6b3f24"/>
            <stop offset=".5" stop-color="#9a5b32"/>
            <stop offset="1" stop-color="#5a321d"/>
          </linearGradient>
          <radialGradient id="starGold" cx="42%" cy="36%" r="68%">
            <stop offset="0" stop-color="#fffde7"/>
            <stop offset=".42" stop-color="#ffe066"/>
            <stop offset="1" stop-color="#f59e0b"/>
          </radialGradient>
          <filter id="treeStarGlow" x="-80%" y="-80%" width="260%" height="260%">
            <feGaussianBlur stdDeviation="5" result="blur"/>
            <feMerge>
              <feMergeNode in="blur"/>
              <feMergeNode in="SourceGraphic"/>
            </feMerge>
          </filter>
        </defs>
        <g class="festiveHalo">
          <circle cx="210" cy="224" r="198" fill="url(#holidayHalo)"/>
          <circle cx="210" cy="224" r="166" fill="none" stroke="#ffe8a3" stroke-opacity=".2" stroke-width="1.5" stroke-dasharray="2 10"/>
        </g>
        <g class="snowField">${snow}</g>
        ${sparkles}
        <ellipse cx="210" cy="404" rx="124" ry="17" fill="#020617" opacity=".34"/>
        <g class="treeBody">
          <rect x="188" y="338" width="44" height="66" rx="12" fill="url(#treeTrunk)"/>
          <g class="treeTiers">
            <path class="treeTier tier1" d="M210 78 Q204 90 195 104 L168 148 Q158 164 177 166 L243 166 Q262 164 252 148 L225 104 Q216 90 210 78Z" fill="url(#treeTierA)" stroke="#d1fae5" stroke-opacity=".55" stroke-width="2"/>
            <path class="treeTier tier2" d="M210 126 Q203 140 193 154 L146 238 Q134 258 158 259 L262 259 Q286 258 274 238 L227 154 Q217 140 210 126Z" fill="url(#treeTierB)" stroke="#d1fae5" stroke-opacity=".45" stroke-width="2"/>
            <path class="treeTier tier3" d="M210 200 Q202 216 190 232 L124 342 Q110 366 141 367 L279 367 Q310 366 296 342 L230 232 Q218 216 210 200Z" fill="url(#treeTierC)" stroke="#d1fae5" stroke-opacity=".38" stroke-width="2"/>
          </g>
          <g class="treeRidges" fill="none" stroke="#b7f7dc" stroke-width="4" stroke-linecap="round" opacity=".34">
            <path d="M210 112 Q202 126 187 146"/>
            <path d="M224 130 Q233 142 243 154"/>
            <path d="M206 164 Q191 184 174 210"/>
            <path d="M236 184 Q249 200 258 218"/>
            <path d="M198 254 Q176 286 153 318"/>
            <path d="M246 272 Q261 294 274 318"/>
          </g>
          <g class="treeGarlands" fill="none" stroke="#ffd166" stroke-width="4.5" stroke-linecap="round">
            <path class="treeGarland g1" pathLength="100" d="M174 152 Q191 162 211 153 Q231 144 249 156"/>
            <path class="treeGarland g2" pathLength="100" d="M157 239 Q183 252 211 240 Q240 228 265 243"/>
            <path class="treeGarland g3" pathLength="100" d="M143 342 Q176 358 211 344 Q247 330 280 346"/>
          </g>
          ${ornaments}
          <circle class="starHalo" cx="210" cy="67" r="43" fill="#fde68a" opacity=".22"/>
          <g class="treeStar" filter="url(#treeStarGlow)">
            <path d="M210 30 L219.5 53 L243 56 L225.5 71.5 L230.5 95 L210 83 L189.5 95 L194.5 71.5 L177 56 L200.5 53Z" fill="url(#starGold)" stroke="#fff8d6" stroke-width="2" stroke-linejoin="round"/>
            <circle cx="206" cy="57" r="3.5" fill="#fff" opacity=".72"/>
          </g>
          <g class="starRays" fill="none" stroke="#fff2a8" stroke-width="2" stroke-linecap="round" opacity=".8">
            <path d="M210 16 V10"/>
            <path d="M165 48 L159 43"/>
            <path d="M255 48 L261 43"/>
          </g>
        </g>
      </svg>`;
  }

  function heartMarkup() {
    const sparkles = [
      [86, 110, 1.05, "hp1", "#fff1f2"],
      [340, 122, 0.95, "hp2", "#ffe4e6"],
      [112, 294, 0.82, "hp3", "#fecdd3"],
      [326, 286, 0.88, "hp4", "#fff1f2"],
      [214, 44, 0.62, "hp2", "#ffe4e6"],
      [70, 226, 0.58, "hp5", "#fecdd3"],
      [344, 214, 0.56, "hp1", "#ffe4e6"],
    ]
      .map(
        ([x, y, scale, cls, color]) => `
          <g transform="translate(${x} ${y}) scale(${scale})">
            <path class="spark ${cls}"
              d="M0 -11 Q2 -2 11 0 Q2 2 0 11 Q-2 2 -11 0 Q-2 -2 0 -11Z" fill="${color}"/>
          </g>`,
      )
      .join("");
    return `
      <svg viewBox="0 0 420 420" aria-hidden="true">
        <defs>
          <radialGradient id="heartHalo" cx="50%" cy="48%" r="54%">
            <stop offset="0" stop-color="#ffe4ec" stop-opacity=".35"/>
            <stop offset=".55" stop-color="#fb7185" stop-opacity=".14"/>
            <stop offset="1" stop-color="#fb7185" stop-opacity="0"/>
          </radialGradient>
          <linearGradient id="heartFill" x1=".15" y1="0" x2=".85" y2="1">
            <stop offset="0" stop-color="#ff9db7"/>
            <stop offset=".45" stop-color="#ff4d7d"/>
            <stop offset="1" stop-color="#e11d48"/>
          </linearGradient>
          <linearGradient id="heartStroke" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#fff1f5"/>
            <stop offset=".4" stop-color="#ff8fab"/>
            <stop offset="1" stop-color="#fb7185"/>
          </linearGradient>
          <filter id="heartAuraBlur" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="16"/>
          </filter>
        </defs>
        <g class="festiveHalo">
          <circle cx="210" cy="214" r="196" fill="url(#heartHalo)"/>
          <circle cx="210" cy="214" r="164" fill="none" stroke="#fecdd3" stroke-opacity=".22" stroke-width="1.5" stroke-dasharray="2 10"/>
        </g>
        ${sparkles}
        <g class="heartBody">
          <path class="heartAura" d="M210 350 C160 310 74 254 74 160 C74 107 114 76 155 76 C182 76 201 92 210 113 C219 92 238 76 265 76 C306 76 346 107 346 160 C346 254 260 310 210 350Z" fill="#fb7185" opacity=".46" filter="url(#heartAuraBlur)"/>
          <path class="heartFill" d="M210 350 C160 310 74 254 74 160 C74 107 114 76 155 76 C182 76 201 92 210 113 C219 92 238 76 265 76 C306 76 346 107 346 160 C346 254 260 310 210 350Z" fill="url(#heartFill)"/>
          <path class="heartOutline" pathLength="100" d="M210 350 C160 310 74 254 74 160 C74 107 114 76 155 76 C182 76 201 92 210 113 C219 92 238 76 265 76 C306 76 346 107 346 160 C346 254 260 310 210 350Z" fill="none" stroke="url(#heartStroke)" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>
          <path class="heartInner" d="M129 159 C130 120 157 98 190 103" fill="none" stroke="#ffe4e6" stroke-width="10" stroke-linecap="round" opacity=".72"/>
          <circle class="heartDot" cx="151" cy="129" r="6" fill="#fff" opacity=".75"/>
          <path class="heartGloss" d="M274 102 C298 116 314 140 315 170" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity=".22"/>
          <path class="miniHeart mh1" transform="translate(318 162) scale(.72)" d="M0 11 C-15 0 -20 -11 -15 -18 C-11 -25 0 -24 4 -15 C8 -24 19 -25 23 -18 C28 -11 23 0 8 11 L4 15Z" fill="#ffd1dc" opacity=".88"/>
          <path class="miniHeart mh2" transform="translate(101 190) scale(.55)" d="M0 11 C-15 0 -20 -11 -15 -18 C-11 -25 0 -24 4 -15 C8 -24 19 -25 23 -18 C28 -11 23 0 8 11 L4 15Z" fill="#ffb3c7" opacity=".78"/>
        </g>
      </svg>`;
  }

  function normalizeText(value) {
    if (typeof value !== "string") return "";
    const text = value
      .replace(/[\u0000-\u001f\u007f]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim();
    if (!text || Array.from(text).length > 16) return "";
    return text;
  }

  function escapeXml(value) {
    return value.replace(
      /[&<>"']/gu,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&apos;",
        })[char],
    );
  }

  function textMarkup(value) {
    const text = normalizeText(value);
    if (!text) return "";
    const chars = Array.from(text);
    const count = chars.length;
    const size =
      count <= 3
        ? 112
        : count <= 5
          ? 94
          : count <= 8
            ? 76
            : count <= 11
              ? 60
              : 48;
    const step =
      count <= 1 ? 0 : Math.min(size * 1.08, 560 / Math.max(count - 1, 1));
    const start = 360 - ((count - 1) * step) / 2;
    const glyphs = chars
      .map((char, index) => {
        if (char === " ") return "";
        const x = Math.round((start + index * step) * 10) / 10;
        return `<text class="nameChar" x="${x}" y="218" text-anchor="middle" style="font-size:${size}px;animation-delay:${120 + index * 85}ms">${escapeXml(char)}</text>`;
      })
      .join("");
    const sparkles = [
      [108, 88, 1.05, "sp1", "#fff2b2"],
      [612, 92, 0.95, "sp2", "#fde68a"],
      [88, 284, 0.72, "sp3", "#bae6fd"],
      [634, 276, 0.82, "sp4", "#fde68a"],
      [360, 42, 0.65, "sp5", "#ffffff"],
    ]
      .map(
        ([x, y, scale, cls, color]) => `
          <g transform="translate(${x} ${y}) scale(${scale})">
            <path class="spark ${cls}"
              d="M0 -11 Q2 -2 11 0 Q2 2 0 11 Q-2 2 -11 0 Q-2 -2 0 -11Z" fill="${color}"/>
          </g>`,
      )
      .join("");
    return `
      <svg viewBox="0 0 720 380" aria-hidden="true">
        <defs>
          <radialGradient id="nameHalo" cx="50%" cy="50%" r="55%">
            <stop offset="0" stop-color="#fff3b8" stop-opacity=".28"/>
            <stop offset=".6" stop-color="#38bdf8" stop-opacity=".1"/>
            <stop offset="1" stop-color="#38bdf8" stop-opacity="0"/>
          </radialGradient>
          <linearGradient id="nameCard" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#102a43f2"/>
            <stop offset=".55" stop-color="#0f3d35f2"/>
            <stop offset="1" stop-color="#3a1622f2"/>
          </linearGradient>
          <linearGradient id="nameGold" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#fffde7"/>
            <stop offset=".42" stop-color="#ffd166"/>
            <stop offset=".78" stop-color="#ff9f43"/>
            <stop offset="1" stop-color="#fff1a8"/>
          </linearGradient>
          <filter id="nameGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="4" result="blur"/>
            <feMerge>
              <feMergeNode in="blur"/>
              <feMergeNode in="SourceGraphic"/>
            </feMerge>
          </filter>
        </defs>
        <g class="festiveHalo">
          <circle cx="360" cy="190" r="292" fill="url(#nameHalo)"/>
          <circle cx="360" cy="190" r="244" fill="none" stroke="#ffe7a3" stroke-opacity=".2" stroke-width="1.5" stroke-dasharray="2 11"/>
        </g>
        <g class="nameCard">
          <rect x="56" y="70" width="608" height="240" rx="52" fill="url(#nameCard)" stroke="#ffe7a3" stroke-opacity=".8" stroke-width="3"/>
          <rect x="68" y="82" width="584" height="216" rx="42" fill="none" stroke="#fff" stroke-opacity=".13" stroke-width="1.5"/>
          <path d="M116 106 Q360 86 604 106" fill="none" stroke="#ffe7a3" stroke-opacity=".32" stroke-width="2" stroke-linecap="round"/>
          <g class="nameText">${glyphs}</g>
          <path class="nameUnderline" pathLength="100" d="M154 286 Q360 306 566 286" fill="none" stroke="#ffd166" stroke-width="5" stroke-linecap="round"/>
        </g>
        ${sparkles}
      </svg>`;
  }

  const markup = {
    tree: treeMarkup(),
    heart: heartMarkup(),
  };

  function createElement(shape, options = {}) {
    const name = normalize(shape);
    const doc = options.document || globalThis.document;
    if (!name || !doc) return null;
    const text = name === "text" ? normalizeText(options.text) : "";
    if (name === "text" && !text) return null;
    const node = doc.createElement("div");
    node.className = "festiveArt " + name + (options.compact ? " compact" : "");
    node.dataset.shape = name;
    node.setAttribute("role", "img");
    node.setAttribute("aria-label", name === "text" ? text : labels[name]);
    node.innerHTML = name === "text" ? textMarkup(text) : markup[name];
    return node;
  }

  return {
    shapes,
    labels,
    normalize,
    normalizeText,
    markup: (shape, text) => {
      const name = normalize(shape);
      return name === "text" ? textMarkup(text) : markup[name] || "";
    },
    createElement,
  };
});
