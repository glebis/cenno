// Takes the still pictures of the full-screen section, one per look and colour
// scheme. Run after `npm run fullscreen`, with the site served locally:
//   npm run build && npm run preview &
//   node widgets/fullscreen/stills.cjs http://localhost:4321
// Needs Playwright, which this project doesn't install.
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");

const site = process.argv[2] ?? "http://localhost:4321";
const out = path.join(__dirname, "../../public/fullscreen/stills");
const schemes = ["classic", "signal", "amber", "phosphor", "rail", "paper"];
const jobs = [
  ...schemes.map((s) => ["flip-dot", s]),
  ...schemes.map((s) => ["split-flap", s]),
  ["plain", "classic"],
];

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
  const worker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const [look, scheme] = job;
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.goto(`${site}/fullscreen/index.html?look=${look}&scheme=${scheme}`);
      await page.waitForTimeout(4500); // the board has finished turning
      const name = look === "plain" ? "plain" : `${look}-${scheme}`;
      await page.screenshot({ path: path.join(out, `${name}.jpg`), type: "jpeg", quality: 72 });
      await page.close();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  await browser.close();
}
main();
