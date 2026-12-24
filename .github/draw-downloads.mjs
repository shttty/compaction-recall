// Draws the package's cumulative npm downloads as light.svg and dark.svg: node .github/draw-downloads.mjs <output dir>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const COLORS = {
  light: { page: "#ffffff", title: "#1f2328", label: "#59636e", grid: "#d1d9e0", line: "#0969da" },
  dark: { page: "#0d1117", title: "#f0f6fc", label: "#9198a1", grid: "#3d444d", line: "#4493f8" },
};
const WIDTH = 760, HEIGHT = 240, LEFT = 52, RIGHT = 20, TOP = 48, BOTTOM = 30;
const DAY = 86_400_000;

const output = process.argv[2];
const { name } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const totals = cumulate(await fetchDays(name));
for (const [theme, colors] of Object.entries(COLORS)) writeFileSync(join(output, `${theme}.svg`), draw(totals, colors));
console.log(`${name}: ${totals.at(-1).total} downloads through ${totals.at(-1).day}`);

async function fetchDays(name) {
  const { time } = await getJson(`https://registry.npmjs.org/${name}`);
  const days = [];
  // The API answers at most 18 months at once.
  for (let from = Date.parse(isoDay(Date.parse(time.created))); from <= Date.now(); from += 365 * DAY) {
    const to = Math.min(from + 364 * DAY, Date.now());
    const range = await getJson(`https://api.npmjs.org/downloads/range/${isoDay(from)}:${isoDay(to)}/${name}`);
    days.push(...range.downloads);
  }
  // Days that npm has not counted yet are reported as 0.
  return days.slice(0, days.findLastIndex((each) => each.downloads > 0) + 1);
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}

function isoDay(time) {
  return new Date(time).toISOString().slice(0, 10);
}

function cumulate(days) {
  let total = 0;
  return days.map(({ day, downloads }) => ({ day, total: (total += downloads) }));
}

function draw(totals, colors) {
  const last = totals.at(-1);
  const step = gridStep(last.total);
  const highest = Math.ceil(last.total / step) * step;
  const x = (index) => (LEFT + ((WIDTH - LEFT - RIGHT) * index) / Math.max(totals.length - 1, 1)).toFixed(1);
  const y = (value) => (TOP + (HEIGHT - TOP - BOTTOM) * (1 - value / highest)).toFixed(1);
  const line = totals.map(({ total }, index) => `${x(index)},${y(total)}`).join(" ");
  const text = (attributes, words) => `<text fill="${colors.label}" ${attributes}>${words}</text>`;

  const grid = Array.from({ length: highest / step + 1 }, (_, index) => index * step).map((value) =>
    `<line x1="${LEFT}" x2="${WIDTH - RIGHT}" y1="${y(value)}" y2="${y(value)}" stroke="${colors.grid}"/>` +
    text(`x="${LEFT - 8}" y="${Number(y(value)) + 4}" text-anchor="end"`, shortNumber(value)));
  const dates = dateTicks(totals).map((index) =>
    text(`x="${x(index)}" y="${HEIGHT - 10}" text-anchor="${index === 0 ? "start" : "middle"}"`, dateLabel(totals[index].day)));

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}" font-family="-apple-system,Segoe UI,Helvetica,Arial,sans-serif" font-size="12">
<rect width="${WIDTH}" height="${HEIGHT}" fill="${colors.page}"/>
<text x="${LEFT}" y="24" fill="${colors.title}" font-size="15" font-weight="600">npm downloads: ${last.total.toLocaleString("en-US")}</text>
${text(`x="${WIDTH - RIGHT}" y="24" text-anchor="end"`, `through ${last.day}`)}
${grid.join("\n")}
<polygon points="${LEFT},${y(0)} ${line} ${x(totals.length - 1)},${y(0)}" fill="${colors.line}" opacity="0.1"/>
<polyline points="${line}" fill="none" stroke="${colors.line}" stroke-width="2.5" stroke-linejoin="round"/>
${dates.join("\n")}
</svg>
`;
}

/** 1, 2 or 5 times a power of ten, for three to five steps or so. */
function gridStep(total) {
  const rough = Math.max(total / 4, 1);
  const power = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 5, 10].map((times) => times * power).find((step) => step >= rough);
}

function shortNumber(value) {
  return value >= 1000 ? `${value / 1000}k` : String(value);
}

/** The first day, then the first of a month: every month, or fewer when there are many. */
function dateTicks(totals) {
  const months = totals.flatMap(({ day }, index) => (index > 0 && day.endsWith("-01") ? [index] : []));
  const every = Math.ceil(months.length / 8);
  const spaced = months.filter((index, position) => position % every === 0 && index / totals.length > 0.08);
  return [0, ...spaced];
}

function dateLabel(day) {
  return new Date(day).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}
