import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";

const fixture = "tests/fixtures/generated/mixed-droplet-emulsion-1024.jpg";

test.beforeEach(async ({ page }) => {
  await page.goto("http://127.0.0.1:8766/");
  await page.locator("#runtimeLoader.hidden").waitFor({ state: "attached" });
  await page.locator("#imageInput").setInputFiles(fixture);
  await page.locator("#micronsPerPixel").fill("0.5");
  await page.locator("#advancedSettings summary").click();
  await page.locator("#sensitivity").fill("0.75");
});

// Hold just one real response so each test controls the order of completion.
async function holdResponse(page, endpoint) {
  const pending = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route(`**/api/${endpoint}?*`, async (route) => {
    const response = await route.fetch();
    pending.resolve(route.request());
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  return {
    ready: pending.promise,
    async finish() {
      const request = await pending.promise;
      release.resolve();
      await (await request.response()).finished();
      await page.evaluate(() => new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))));
    },
  };
}

async function replaceImage(page) {
  await page.locator("#imageInput").setInputFiles("tests/fixtures/public/waterflea-500.jpg");
  await page.locator("#replaceContinue").click();
  await expect(page.locator("#imageName")).toHaveText("waterflea-500.jpg");
}

test("replacing an image discards the previous analysis", async ({ page }) => {
  const first = await holdResponse(page, "analyze");
  await page.locator("#runDetect").click();
  await first.ready;
  await replaceImage(page);
  await first.finish();
  await expect(page.locator("#countStat")).toHaveText("0");
  await expect(page.locator("#particleTable tr")).toHaveCount(0);
  await expect(page.locator("#micronsPerPixel")).toHaveValue("");
  await expect(page.locator("#runDetect")).toBeDisabled();
});

test("manual corrections survive a pending detection", async ({ page }) => {
  const first = await holdResponse(page, "analyze");
  await page.locator("#runDetect").click();
  await first.ready;
  const box = await page.locator("#imageCanvas").boundingBox();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 4 });
  await page.mouse.up({ button: "right" });
  await first.finish();
  const rows = page.locator("#particleTable tr");
  await expect(rows).toHaveCount(1);
  await expect(rows.locator("td").nth(1)).toHaveText(/手绘|Manual/);
  await expect(page.locator("#runDetect")).toBeEnabled();
});

test("a later calibration wins and clearing it preserves pixels only", async ({ page }) => {
  const first = await holdResponse(page, "analyze");
  await page.locator("#runDetect").click();
  await first.ready;
  await page.locator("#micronsPerPixel").fill("0.75");
  await page.locator("#runDetect").click();
  await expect(page.locator("#countStat")).toHaveText("131");
  await first.finish();
  await expect(page.locator("#countStat")).toHaveText("131");
  await expect(page.locator("#scaleReadout")).toHaveAttribute("data-microns-per-px", "0.75");
  for (const invalid of ["0", "-1", ""]) {
    await page.locator("#micronsPerPixel").fill(invalid);
    await expect(page.locator("#runDetect")).toBeDisabled();
    await expect(page.locator("#meanStat")).toHaveText("-");
  }
  await expect(page.locator("#downloadPareto")).toBeDisabled();
  await page.locator("#rightToggle").click();
  await page.locator("#rightTabExport").click();
  const download = page.waitForEvent("download");
  await page.locator("#exportCsv").click();
  const csv = await readFile(await (await download).path(), "utf8");
  const rows = csv.trim().split("\n").slice(1);
  expect(rows).toHaveLength(135);
  for (const row of rows) {
    const cells = row.split(",");
    expect(Number(cells[4])).toBeGreaterThan(0);
    expect(cells.slice(5, 7)).toEqual(["", ""]);
  }
});

test("PNG export retains the original image, filename and annotations", async ({ page }) => {
  await page.locator("#runDetect").click();
  await expect(page.locator("#countStat")).toHaveText("128");
  await page.locator("#previewStatus[data-rendered-generation]").waitFor({ state: "attached" });
  await page.locator("#rightToggle").click();
  await page.locator("#rightTabExport").click();
  const pending = await holdResponse(page, "render");
  const download = page.waitForEvent("download");
  await page.locator("#exportPng").click();
  await pending.ready;
  await replaceImage(page);
  await pending.finish();
  const png = await download;
  expect(png.suggestedFilename()).toBe("mixed-droplet-emulsion-1024.jpg_annotated.png");
  const bytes = await readFile(await png.path());
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1024, 1024]);
  const hasAnnotations = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > 220 && pixels[i + 1] > 180 && pixels[i + 2] < 100) return true;
    }
    return false;
  }, bytes.toString("base64"));
  expect(hasAnnotations).toBe(true);
});
