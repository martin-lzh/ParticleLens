import { test, expect } from "@playwright/test";

for (const [mode, port] of [["dev", 4175], ["native", 8766]]) {
  test(`${mode} server loads and analyzes the tutorial image`, async ({ page }) => {
    const analyses = [];
    page.on("request", (request) => {
      if (request.method() === "POST") analyses.push(new URL(request.url()).pathname);
    });
    await page.goto(`http://127.0.0.1:${port}/`);
    await expect(page.locator("#runtimeLoader")).toHaveClass(/hidden/, { timeout: 90_000 });
    await page.locator("#imageInput").setInputFiles(
      "tests/fixtures/generated/mixed-droplet-emulsion-1024.jpg",
    );
    await page.locator("#micronsPerPixel").fill("0.5");
    await page.locator("#advancedSettings summary").click();
    await page.locator("#sensitivity").fill("0.75");
    await page.locator("#runDetect").click();
    await expect(page.locator("#countStat")).toHaveText("128", { timeout: 60_000 });
    await expect(page.locator("#meanStat")).toContainText("15.66");
    expect(analyses.includes("/api/analyze")).toBe(mode === "native");
  });
}
