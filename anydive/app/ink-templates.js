// Original small line drawings. No downloaded assets or executable SVG.
const { animal } = require("./ink-animal-templates");
const line = (...p) =>
  p.reduce(
    (a, _, i) => (i % 2 ? a : [...a, [i ? "L" : "M", p[i], p[i + 1]]]),
    [],
  );
const oval = (x, y, rx, ry = rx) => [
  ["M", x, y - ry],
  ["C", x + rx * 1.34, y - ry, x + rx * 1.34, y + ry, x, y + ry],
  ["C", x - rx * 1.34, y + ry, x - rx * 1.34, y - ry, x, y - ry],
];
function template(kind) {
  const strokes = [];
  const add = (path, color = "yellow", width = 4) =>
    strokes.push({ path, color, width });
  if (kind === "sun") {
    add(oval(500, 500, 190));
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      add(
        line(
          500 + Math.cos(a) * 250,
          500 + Math.sin(a) * 250,
          500 + Math.cos(a) * 335,
          500 + Math.sin(a) * 335,
        ),
      );
    }
  } else if (kind === "moon") {
    add([
      ["M", 640, 170],
      ["C", 80, 130, 90, 900, 690, 830],
      ["C", 335, 750, 315, 330, 640, 170],
    ]);
  } else if (kind === "cloud") {
    add(
      [
        ["M", 230, 680],
        ["C", 50, 675, 70, 450, 245, 440],
        ["C", 210, 150, 605, 150, 630, 400],
        ["C", 820, 270, 960, 520, 805, 600],
        ["Q", 900, 700, 710, 700],
        ["L", 230, 680],
      ],
      "white",
    );
  } else if (kind === "star") {
    const p = [];
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5,
        r = i % 2 ? 155 : 370;
      p.push([i ? "L" : "M", 500 + Math.cos(a) * r, 500 + Math.sin(a) * r]);
    }
    add([...p, ["Z"]]);
  } else if (kind === "flower") {
    add(
      [
        ["M", 500, 490],
        ["Q", 450, 650, 500, 900],
      ],
      "green",
    );
    add(
      [
        ["M", 485, 740],
        ["Q", 270, 520, 270, 710],
        ["Q", 340, 800, 485, 740],
      ],
      "green",
    );
    add(
      [
        ["M", 485, 680],
        ["Q", 670, 475, 740, 580],
        ["Q", 640, 720, 485, 680],
      ],
      "green",
    );
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      add(oval(500 + Math.cos(a) * 130, 340 + Math.sin(a) * 130, 95), "red");
    }
    add(oval(500, 340, 85));
  } else if (kind === "house") {
    add(line(150, 430, 500, 150, 850, 430, 150, 430), "red");
    add(line(230, 430, 230, 850, 770, 850, 770, 430), "blue");
    add(line(440, 850, 440, 610, 560, 610, 560, 850));
    add(line(300, 515, 375, 515, 375, 610, 300, 610, 300, 515));
    add(line(625, 515, 700, 515, 700, 610, 625, 610, 625, 515));
  } else if (kind === "cat") {
    add(
      [
        ["M", 250, 450],
        ["L", 200, 180],
        ["L", 400, 320],
        ["Q", 500, 290, 600, 320],
        ["L", 800, 180],
        ["L", 750, 450],
        ["C", 900, 900, 100, 900, 250, 450],
      ],
      "white",
    );
    add(oval(380, 510, 23), "green");
    add(oval(620, 510, 23), "green");
    add(line(465, 590, 535, 590, 500, 625, 465, 590), "red");
    add(
      [
        ["M", 500, 625],
        ["Q", 425, 715, 380, 640],
      ],
      "white",
    );
    add(
      [
        ["M", 500, 625],
        ["Q", 575, 715, 620, 640],
      ],
      "white",
    );
    for (const y of [595, 650, 700]) {
      add(line(300, y, 115, y - 25), "white");
      add(line(700, y, 885, y - 25), "white");
    }
  } else if (kind === "fish") {
    add(
      [
        ["M", 740, 500],
        ["C", 590, 170, 260, 250, 220, 500],
        ["C", 260, 750, 590, 830, 740, 500],
      ],
      "blue",
    );
    add(line(235, 465, 95, 320, 95, 680, 235, 535), "blue");
    add(oval(610, 470, 25), "white");
    add(
      [
        ["M", 435, 380],
        ["Q", 520, 500, 435, 620],
      ],
      "blue",
    );
    add(oval(810, 340, 30), "white");
    add(oval(860, 220, 20), "white");
  } else if (kind === "butterfly") {
    add(oval(500, 510, 35, 245));
    add(
      [
        ["M", 470, 510],
        ["C", 100, 70, 90, 560, 470, 550],
      ],
      "blue",
    );
    add(
      [
        ["M", 530, 510],
        ["C", 900, 70, 910, 560, 530, 550],
      ],
      "blue",
    );
    add(
      [
        ["M", 470, 550],
        ["C", 85, 500, 220, 950, 470, 680],
      ],
      "red",
    );
    add(
      [
        ["M", 530, 550],
        ["C", 915, 500, 780, 950, 530, 680],
      ],
      "red",
    );
    add([
      ["M", 485, 280],
      ["Q", 405, 140, 350, 180],
    ]);
    add([
      ["M", 515, 280],
      ["Q", 595, 140, 650, 180],
    ]);
  } else if (kind === "smile") {
    add(oval(500, 500, 330));
    add(oval(385, 410, 25));
    add(oval(615, 410, 25));
    add([
      ["M", 310, 575],
      ["C", 350, 790, 650, 790, 690, 575],
    ]);
  } else if (!animal(kind, { add, line, oval })) return null;
  return { width: 1000, height: 1000, strokes };
}
module.exports = { template };
