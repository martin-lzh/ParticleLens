import { expect, test } from "@playwright/test";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import path from "node:path";

const MIME_TYPES = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".mjs": "text/javascript",
  ".png": "image/png",
  ".py": "text/x-python",
  ".wasm": "application/wasm",
  ".whl": "application/octet-stream",
};

async function startStaticServer() {
  const root = path.resolve("dist/web");
  const overrides = new Map();
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
      const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const target = path.resolve(root, relative);
      if (!target.startsWith(`${root}${path.sep}`) && target !== root) {
        response.writeHead(403).end();
        return;
      }
      if (!(await stat(target)).isFile()) {
        response.writeHead(404).end();
        return;
      }
      const body = overrides.get(relative) ?? await readFile(target);
      response.writeHead(200, {
        "Cache-Control": "no-store",
        "Content-Length": body.byteLength,
        "Content-Type": MIME_TYPES[path.extname(target)] || "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let closed = false;
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    async updateDetector() {
      const manifestPath = "runtime/runtime-manifest.json";
      const manifest = JSON.parse(await readFile(path.join(root, manifestPath), "utf8"));
      const core = manifest.assets.find((asset) => asset.file === "particle_detection_core.py");
      const file = `runtime/${core.file}`;
      const body = Buffer.concat([await readFile(path.join(root, file)), Buffer.from("\n# updated\n")]);
      manifest.totalBytes += body.length - core.size;
      core.size = body.length;
      core.sha256 = createHash("sha256").update(body).digest("hex");
      overrides.set(file, body);
      overrides.set(manifestPath, Buffer.from(JSON.stringify(manifest)));
      return core.sha256;
    },
    async close() {
      if (closed) return;
      closed = true;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function syntheticBitmap() {
  const width = 800;
  const height = 600;
  const rowBytes = width * 3;
  const pixelBytes = rowBytes * height;
  const buffer = Buffer.alloc(54 + pixelBytes);
  buffer.write("BM", 0, "ascii");
  buffer.writeUInt32LE(buffer.length, 2);
  buffer.writeUInt32LE(54, 10);
  buffer.writeUInt32LE(40, 14);
  buffer.writeInt32LE(width, 18);
  buffer.writeInt32LE(height, 22);
  buffer.writeUInt16LE(1, 26);
  buffer.writeUInt16LE(24, 28);
  buffer.writeUInt32LE(pixelBytes, 34);

  const circles = [
    { x: 150, y: 150, r: 30 },
    { x: 350, y: 220, r: 48 },
    { x: 590, y: 310, r: 40 },
  ];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let value = 232;
      for (const circle of circles) {
        if ((x - circle.x) ** 2 + (y - circle.y) ** 2 <= circle.r ** 2) {
          value = 100;
        }
      }
      if (x >= 700 && x <= 779 && y >= 548 && y <= 552) value = 0;
      const bmpY = height - 1 - y;
      const offset = 54 + bmpY * rowBytes + x * 3;
      buffer[offset] = value;
      buffer[offset + 1] = value;
      buffer[offset + 2] = value;
    }
  }
  return buffer;
}

async function openReadyApp(page, url = "./") {
  await page.goto(url);
  await page.locator("#runtimeLoader.hidden, #runtimeLoader.failed").waitFor({
    state: "attached",
    timeout: 180_000,
  });
  if (await page.locator("#runtimeLoader").evaluate((element) => element.classList.contains("failed"))) {
    throw new Error(await page.locator("#runtimePhase").textContent());
  }
  await expect(page.locator("#imageMenuTrigger")).toBeEnabled();
}

async function dragMobileDrawer(page, direction, requestedDistance = null) {
  const handle = page.locator("#mobileDrawerToggle");
  const handleBox = await handle.boundingBox();
  const drawerBox = await page.locator("#mobileTuningDrawer").boundingBox();
  expect(handleBox).toBeTruthy();
  expect(drawerBox).toBeTruthy();
  const startX = handleBox.x + handleBox.width / 2;
  const startY = handleBox.y + Math.min(18, handleBox.height / 2);
  const distance = (requestedDistance ?? Math.min(220, drawerBox.height * 0.66))
    * (direction === "collapse" ? 1 : -1);
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, startY + distance, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
}

async function openAdvancedSettings(page) {
  const settings = page.locator("#advancedSettings");
  if (!(await settings.evaluate((element) => element.open))) {
    await settings.locator("summary").click();
  }
  await expect(settings).toHaveAttribute("open", "");
}

async function uploadAndDetect(page) {
  await page.locator("#imageInput").setInputFiles({
    name: "synthetic.bmp",
    mimeType: "image/bmp",
    buffer: syntheticBitmap(),
  });
  await expect(page.locator("#imageName")).toHaveText("synthetic.bmp");
  await expect(page.locator("#micronsPerPixel")).toHaveValue("");
  await expect(page.locator("#runDetect")).toBeDisabled();
  await page.locator("#micronsPerPixel").fill("0.625");
  await expect(page.locator("#micronsPerPixelInfo")).toBeHidden();
  await expect(page.locator("#runDetect")).toBeEnabled();

  await openAdvancedSettings(page);
  await page.locator("#contrastMode").selectOption("none");
  await page.locator("#sensitivity").fill("0.7");
  await page.locator("#minDiameter").fill("15");
  await page.locator("#maxDiameter").fill("80");
  await page.locator("#runDetect").click();
  await expect(page.locator("#statusBadge")).toHaveText(/已识别|Detected/, {
    timeout: 60_000,
  });
}

test("keeps detector tuning controls in collapsed advanced settings", async ({ page }) => {
  await openReadyApp(page);

  const settings = page.locator("#advancedSettings");
  await expect(settings).not.toHaveAttribute("open", "");
  await expect(page.locator("#sensitivity")).not.toBeVisible();
  await settings.locator("summary").click();
  await expect(page.locator("#sensitivity")).toBeVisible();
  await expect(page.locator("#edgeThresholdLow")).toHaveValue("50");
  await expect(page.locator("#edgeThresholdHigh")).toHaveValue("140");
  await expect(page.locator("#minimumEdgeSupport")).toHaveValue("0.10");
  await expect(page.locator("#circleFitTolerance")).toHaveValue("0.08");
  await expect(page.locator("#minimumContourCoverage")).toHaveValue("0.30");
  await expect(page.locator("#edgeSettingsTitle")).toHaveText(/边缘提取|Edge extraction/);
  await expect(page.locator("#contourSettingsTitle")).toHaveText(/轮廓判定|Contour acceptance/);
  for (const tooltipId of [
    "edgeThresholdLowInfo",
    "edgeThresholdHighInfo",
    "minimumEdgeSupportInfo",
    "circleFitToleranceInfo",
    "minimumContourCoverageInfo",
  ]) {
    await expect(page.locator(`[aria-describedby="${tooltipId}"]`)).toBeVisible();
  }
  const disclosureIndicator = await settings.locator("summary").evaluate(
    (element) => getComputedStyle(element, "::after").content,
  );
  expect(disclosureIndicator).toMatch(/[>›]/);
});

async function summarizeExportedPng(page) {
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#exportPng").click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  if (!downloadPath) throw new Error("Exported PNG was not available for inspection.");
  const base64 = (await readFile(downloadPath)).toString("base64");

  return page.evaluate(async (encoded) => {
    const response = await fetch(`data:image/png;base64,${encoded}`);
    const bitmap = await createImageBitmap(await response.blob());
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const countColor = (red, green, blue) => {
      let count = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        if (pixels[index] === red && pixels[index + 1] === green && pixels[index + 2] === blue) {
          count += 1;
        }
      }
      return count;
    };
    const legendPixelOffset = (20 * canvas.width + 20) * 4;
    return {
      width: canvas.width,
      height: canvas.height,
      selectionBlue: countColor(90, 167, 255),
      scaleBlue: countColor(47, 120, 255),
      legendGreen: countColor(116, 198, 157),
      paddingMagenta: countColor(217, 70, 239),
      legendPixel: Array.from(pixels.slice(legendPixelOffset, legendPixelOffset + 3)),
    };
  }, base64);
}

test("falls back to the browser detector when native configuration is stale", async ({ page }) => {
  await page.route("**/runtime-config.json*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ detector: "native" }),
    }),
  );
  await page.route("**/api/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>ParticleLens</title>",
    }),
  );

  await openReadyApp(page);
  await expect(page.locator("#runtimeLoader")).toHaveClass(/hidden/);
  await expect(page.locator("#runDetect")).toBeDisabled();
  await expect(page.locator("#micronsPerPixelLabel")).toHaveCSS("color", "rgb(230, 213, 74)");
  await expect(page.locator("#micronsPerPixelInfo")).toBeVisible();
  await expect(page.locator("#micronsPerPixelInfoText")).toContainText(
    /Open an image|请先打开图片/,
  );
});

test("keeps information tooltips inside narrow viewports", async ({ page }) => {
  for (const viewport of [
    { width: 320, height: 640 },
    { width: 540, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await openReadyApp(page);
    await dragMobileDrawer(page, "expand");
    await page.locator("#mobileAllSettings").click();
    await openAdvancedSettings(page);

    for (const trigger of await page.locator(".info-point:not([hidden]) .info-point-trigger").all()) {
      if (!(await trigger.isVisible())) continue;
      await trigger.click();
      const tooltipId = await trigger.getAttribute("aria-describedby");
      const bounds = await page.locator(`#${tooltipId}`).evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        };
      });
      expect(bounds.left).toBeGreaterThanOrEqual(7);
      expect(bounds.top).toBeGreaterThanOrEqual(7);
      expect(bounds.right).toBeLessThanOrEqual(bounds.viewportWidth - 7);
      expect(bounds.bottom).toBeLessThanOrEqual(bounds.viewportHeight - 7);
    }
  }
});

test("aligns advanced controls and keeps the local-processing note visible on desktop", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openReadyApp(page);

  const leftPanel = page.locator("#leftPanel");
  const note = page.locator("#leftPanel .detection-note");
  const panelBox = await leftPanel.boundingBox();
  const noteBox = await note.boundingBox();
  expect(panelBox).toBeTruthy();
  expect(noteBox).toBeTruthy();
  expect(noteBox.y + noteBox.height).toBeCloseTo(panelBox.y + panelBox.height - 16, 0);
  await expect(note).toBeInViewport();

  const settings = page.locator("#advancedSettings");
  const settingsStyles = await settings.evaluate((element) => {
    const styles = getComputedStyle(element);
    return {
      backgroundColor: styles.backgroundColor,
      borderLeftWidth: styles.borderLeftWidth,
      borderRadius: styles.borderRadius,
    };
  });
  expect(settingsStyles).toEqual({
    backgroundColor: "rgba(0, 0, 0, 0)",
    borderLeftWidth: "0px",
    borderRadius: "0px",
  });

  await openAdvancedSettings(page);
  const baseGridBox = await page.locator("#leftPanel .control-group.first > .grid-two").boundingBox();
  const advancedGridBox = await page.locator("#advancedSettings .advanced-grid").first().boundingBox();
  expect(baseGridBox).toBeTruthy();
  expect(advancedGridBox).toBeTruthy();
  expect(advancedGridBox.x).toBeCloseTo(baseGridBox.x, 0);
  expect(advancedGridBox.width).toBeCloseTo(baseGridBox.width, 0);
  await expect(note).toBeInViewport();
});

test("aligns the calibration inputs when the length-per-pixel label wraps", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openReadyApp(page);

  const scaleInput = await page.locator("#scaleUm").boundingBox();
  const directScaleInput = await page.locator("#micronsPerPixel").boundingBox();

  expect(scaleInput).not.toBeNull();
  expect(directScaleInput).not.toBeNull();
  expect(Math.abs(scaleInput.y - directScaleInput.y)).toBeLessThan(1);
});

test("removes legacy local-image parameters without requesting local files", async ({ page }) => {
  const dialogs = [];
  const localImageRequests = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/local-image") {
      localImageRequests.push(request.url());
    }
  });

  await openReadyApp(
    page,
    "./?image=D%3A%5Cmicroscope%5Csample.jpg",
  );

  expect(new URL(page.url()).searchParams.has("image")).toBe(false);
  expect(localImageRequests).toEqual([]);
  expect(dialogs).toEqual([]);
  await expect(page.locator("#imageName")).toHaveText(/No image selected|未选择图片/);
});

test("runs detection locally and exports corrected results", async ({ page }) => {
  const requestsAfterUpload = [];
  await openReadyApp(page);
  page.on("request", (request) => requestsAfterUpload.push(request));
  await uploadAndDetect(page);

  const rows = page.locator("#particleTable tr");
  await expect(rows).toHaveCount(3);
  const centers = await rows.evaluateAll((items) =>
    items.map((row) => {
      const cells = [...row.querySelectorAll("td")];
      return {
        x: Number(cells[2].textContent),
        y: Number(cells[3].textContent),
        radius: Number(row.dataset.radiusPx),
      };
    }),
  );
  const expectedCenters = [
    { x: 150, y: 150, radius: 30 },
    { x: 350, y: 220, radius: 48 },
    { x: 590, y: 310, radius: 40 },
  ];
  for (const expectedCenter of expectedCenters) {
    const match = centers.find(
      (center) =>
        Math.abs(center.x - expectedCenter.x) <= 2 &&
        Math.abs(center.y - expectedCenter.y) <= 2 &&
        Math.abs(center.radius - expectedCenter.radius) <= 2,
    );
    expect(match).toBeTruthy();
  }
  const micronsPerPx = Number(
    await page.locator("#scaleReadout").getAttribute("data-microns-per-px"),
  );
  expect(Math.abs(micronsPerPx - 0.625)).toBeLessThanOrEqual(1e-9);

  await page.locator("#rightToggle").click();
  await page.locator("[data-right-tab='export']").click();
  const csvDownload = page.waitForEvent("download");
  await page.locator("#exportCsv").click();
  expect((await csvDownload).suggestedFilename()).toMatch(/_corrected\.csv$/);

  const pngDownload = page.waitForEvent("download");
  await page.locator("#exportPng").click();
  expect((await pngDownload).suggestedFilename()).toMatch(/_annotated\.png$/);

  expect(requestsAfterUpload.filter((request) => request.method() !== "GET")).toEqual([]);
});

test("previews image adjustments and keeps detection results until rerun", async ({ page }) => {
  await openReadyApp(page);
  await expect(page.locator("#brightness")).toBeDisabled();
  await expect(page.locator("#colorMode")).toBeDisabled();

  await uploadAndDetect(page);
  await expect(page.locator("#brightness")).toBeEnabled();
  await expect(page.locator("#brightness")).toHaveValue("0");
  await expect(page.locator("#contrastAdjustment")).toHaveValue("0");
  await expect(page.locator("#gamma")).toHaveValue("1");
  await expect(page.locator("#colorMode")).toHaveValue("color");

  await expect.poll(
    async () => Number(
      await page.locator("#previewStatus").getAttribute("data-rendered-generation") || 0,
    ),
  ).toBeGreaterThan(0);
  const initialPreviewGeneration = Number(
    await page.locator("#previewStatus").getAttribute("data-rendered-generation"),
  );
  const canvas = page.locator("#imageCanvas");
  const before = await canvas.evaluate((element) => element.toDataURL("image/png"));
  const resultRows = await page.locator("#particleTable tr").count();
  await page.locator("#brightness").evaluate((input) => {
    input.value = "35";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await expect(page.locator("#brightnessValue")).toHaveText("35");
  await expect(page.locator("#statusBadge")).toHaveText(/设置已更改|Settings changed/);
  await expect(page.locator("#particleTable tr")).toHaveCount(resultRows);
  await expect.poll(
    async () => Number(
      await page.locator("#previewStatus").getAttribute("data-rendered-generation") || 0,
    ),
    { timeout: 30_000 },
  ).toBeGreaterThan(initialPreviewGeneration);
  const adjusted = await canvas.evaluate((element) => element.toDataURL("image/png"));
  expect(adjusted).not.toBe(before);

  const originalPreview = page.locator("#quickOriginalPreview");
  await originalPreview.dispatchEvent("pointerdown", { button: 0, pointerId: 41 });
  await expect(originalPreview).toHaveAttribute("aria-pressed", "true");
  const original = await canvas.evaluate((element) => element.toDataURL("image/png"));
  expect(original).not.toBe(adjusted);
  await originalPreview.dispatchEvent("pointerup", { button: 0, pointerId: 41 });
  await expect(originalPreview).toHaveAttribute("aria-pressed", "false");
  await expect.poll(
    async () => canvas.evaluate((element) => element.toDataURL("image/png")),
  ).toBe(adjusted);

  await page.locator("#resetAdjustments").click();
  await expect(page.locator("#brightness")).toHaveValue("0");
  await expect(page.locator("#contrastAdjustment")).toHaveValue("0");
  await expect(page.locator("#gamma")).toHaveValue("1");

  await page.locator("#runDetect").click();
  await expect(page.locator("#statusBadge")).toHaveText(/已识别|Detected/, {
    timeout: 60_000,
  });
  const colorPreviewGeneration = Number(
    await page.locator("#previewStatus").getAttribute("data-rendered-generation"),
  );
  await page.locator("#colorMode").selectOption("grayscale");
  await expect(page.locator("#statusBadge")).toHaveText(/已识别|Detected/);
  await expect.poll(
    async () => Number(
      await page.locator("#previewStatus").getAttribute("data-rendered-generation") || 0,
    ),
    { timeout: 30_000 },
  ).toBeGreaterThan(colorPreviewGeneration);
});

test("exports optional annotations and outer margins only when requested", async ({ page }) => {
  await openReadyApp(page);
  await uploadAndDetect(page);

  const canvas = page.locator("#imageCanvas");
  const box = await canvas.boundingBox();
  expect(box).toBeTruthy();
  await page.locator("#quickScaleTool").click();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.8, { steps: 5 });
  await page.mouse.up();
  await page.locator("#rightToggle").click();
  await page.locator("#particleTable tr").first().click();
  await page.locator("[data-right-tab='export']").click();
  await expect(page.locator("#exportSelection")).not.toBeChecked();
  await expect(page.locator("#exportScale")).not.toBeChecked();
  await expect(page.locator("#exportLegend")).not.toBeChecked();
  await expect(page.locator("#exportPaddingColor")).toHaveValue("#ffffff");
  await expect(page.locator("#exportPaddingWidth")).toHaveValue("0");
  await expect(page.locator("#exportScale")).toBeEnabled();
  await expect(page.locator("#exportLegend")).toBeEnabled();

  const defaultExport = await summarizeExportedPng(page);
  expect(defaultExport.width).toBe(800);
  expect(defaultExport.height).toBe(600);
  expect(defaultExport.selectionBlue).toBe(0);
  expect(defaultExport.scaleBlue).toBe(0);
  expect(defaultExport.legendGreen).toBe(0);
  expect(defaultExport.paddingMagenta).toBe(0);

  await page.locator("#exportSelection").check();
  const selectionExport = await summarizeExportedPng(page);
  expect(selectionExport.selectionBlue).toBeGreaterThan(0);
  expect(selectionExport.scaleBlue).toBe(0);
  expect(selectionExport.legendGreen).toBe(0);
  expect(selectionExport.legendPixel).toEqual(defaultExport.legendPixel);

  await page.locator("#exportSelection").uncheck();
  await page.locator("#exportScale").check();
  const scaleExport = await summarizeExportedPng(page);
  expect(scaleExport.selectionBlue).toBe(0);
  expect(scaleExport.scaleBlue).toBeGreaterThan(0);
  expect(scaleExport.legendGreen).toBe(0);
  expect(scaleExport.legendPixel).toEqual(defaultExport.legendPixel);

  await page.locator("#exportScale").uncheck();
  await page.locator("#exportLegend").check();
  const legendExport = await summarizeExportedPng(page);
  expect(legendExport.scaleBlue).toBe(0);
  expect(legendExport.legendGreen).toBeGreaterThan(0);
  expect(legendExport.legendPixel).not.toEqual(defaultExport.legendPixel);

  await page.locator("#exportLegend").uncheck();
  await page.locator("#exportPaddingColor").fill("#d946ef");
  await page.locator("#exportPaddingWidth").fill("8");
  const paddingExport = await summarizeExportedPng(page);
  expect(paddingExport.width).toBe(816);
  expect(paddingExport.height).toBe(616);
  expect(paddingExport.selectionBlue).toBe(0);
  expect(paddingExport.scaleBlue).toBe(0);
  expect(paddingExport.legendGreen).toBe(0);
  expect(paddingExport.paddingMagenta).toBeGreaterThan(22_000);

  // Exercise Safari's null toBlob result and verify the actual exported pixels.
  await page.evaluate(() => {
    HTMLCanvasElement.prototype.toBlob = (callback) => queueMicrotask(() => callback(null));
  });
  const fallbackExport = await summarizeExportedPng(page);
  expect(fallbackExport).toEqual(paddingExport);
});

test("opens images from the canvas and warns before replacing current work", async ({ page }) => {
  await openReadyApp(page);
  await openAdvancedSettings(page);

  const firstChooser = page.waitForEvent("filechooser");
  await page.locator("#emptyState").click();
  await (await firstChooser).setFiles({
    name: "first.bmp",
    mimeType: "image/bmp",
    buffer: syntheticBitmap(),
  });
  await expect(page.locator("#imageName")).toHaveText("first.bmp");
  await page.locator("#micronsPerPixel").fill("0.5");
  await expect(page.locator("#imageAction")).toHaveText("Upload a new image");
  await page.locator("#brightness").evaluate((input) => {
    input.value = "40";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator("#colorMode").selectOption("grayscale");

  await page.locator("#imageMenuTrigger").click();
  await expect(page.locator("#replaceImageDialog")).toBeVisible();
  await expect(page.locator("#replaceImageDialog")).toContainText("clear all detected particles");
  await page.locator("#replaceImageDialog [value='cancel']").click();
  await expect(page.locator("#replaceImageDialog")).not.toBeVisible();

  await page.locator("#imageMenuTrigger").click();
  const replacementChooser = page.waitForEvent("filechooser");
  await page.locator("#replaceContinue").click();
  await (await replacementChooser).setFiles({
    name: "replacement.bmp",
    mimeType: "image/bmp",
    buffer: syntheticBitmap(),
  });
  await expect(page.locator("#imageName")).toHaveText("replacement.bmp");
  await expect(page.locator("#micronsPerPixel")).toHaveValue("");
  await expect(page.locator("#runDetect")).toBeDisabled();
  await expect(page.locator("#brightness")).toHaveValue("0");
  await expect(page.locator("#contrastAdjustment")).toHaveValue("0");
  await expect(page.locator("#gamma")).toHaveValue("1");
  await expect(page.locator("#contrastMode")).toHaveValue("clahe");
  await expect(page.locator("#colorMode")).toHaveValue("color");
  await expect(page.locator("#quickOriginalPreview")).toHaveAttribute("aria-pressed", "false");
});

test("renders a configurable Pareto diagram and live overlay", async ({ page }) => {
  await openReadyApp(page);
  await uploadAndDetect(page);

  await expect(page.locator("#paretoOverlay")).toBeVisible();
  await expect(page.locator("#scaleLegendOverlay")).toBeVisible();
  await expect(page.locator("#scaleLegendDescription")).toContainText(/80\.0 px/);
  const scaleLengthBeforeZoom = Number(
    await page.locator("#scaleLegendOverlay").getAttribute("data-scale-screen-px"),
  );
  const legendWidthBeforeZoom = (await page.locator("#scaleLegendOverlay").boundingBox()).width;
  await page.locator("#zoomIn").click();
  await expect.poll(
    async () => Number(
      await page.locator("#scaleLegendOverlay").getAttribute("data-scale-screen-px"),
    ),
  ).toBeCloseTo(scaleLengthBeforeZoom * 1.25, 2);
  for (let index = 0; index < 7; index += 1) await page.locator("#zoomIn").click();
  await expect(page.locator("#scaleLegendNotice")).toBeVisible();
  await expect(page.locator("#scaleLegendOverlay")).toHaveAttribute("data-overflow", "true");
  expect((await page.locator("#scaleLegendOverlay").boundingBox()).width)
    .toBeCloseTo(legendWidthBeforeZoom, 1);
  await page.locator("#quickFitView").click();
  await expect(page.locator("#scaleLegendNotice")).toBeHidden();

  const legendBefore = await page.locator("#scaleLegendOverlay").boundingBox();
  const legendHandle = await page.locator("#scaleLegendOverlay .overlay-drag-handle").boundingBox();
  expect(legendBefore).toBeTruthy();
  expect(legendHandle).toBeTruthy();
  await page.mouse.move(legendHandle.x + 28, legendHandle.y + 14);
  await page.mouse.down();
  await page.mouse.move(legendHandle.x + 78, legendHandle.y + 74, { steps: 5 });
  await page.mouse.up();
  const legendAfter = await page.locator("#scaleLegendOverlay").boundingBox();
  expect(legendAfter.x).not.toBe(legendBefore.x);
  expect(legendAfter.y).not.toBe(legendBefore.y);

  await page.locator("#hideScaleLegend").click();
  await expect(page.locator("#scaleLegendOverlay")).toBeHidden();
  await page.locator("#showScaleLegend").check();
  await expect(page.locator("#scaleLegendOverlay")).toBeVisible();

  const paretoBefore = await page.locator("#paretoOverlay").boundingBox();
  const paretoHandle = await page.locator("#paretoOverlay .overlay-drag-handle").boundingBox();
  await page.mouse.move(paretoHandle.x + 35, paretoHandle.y + 14);
  await page.mouse.down();
  await page.mouse.move(paretoHandle.x - 35, paretoHandle.y + 65, { steps: 5 });
  await page.mouse.up();
  const paretoAfter = await page.locator("#paretoOverlay").boundingBox();
  expect(paretoAfter.x).not.toBe(paretoBefore.x);
  expect(paretoAfter.y).not.toBe(paretoBefore.y);
  expect(await page.evaluate(() => localStorage.getItem("particleLensOverlayPositions")))
    .toContain("scale-legend");

  await page.locator("#rightToggle").click();
  await page.locator("[data-right-tab='pareto']").click();
  await expect(page.locator("#paretoPlot .plot-container")).toBeVisible();

  await page.locator("#paretoBinCount").fill("14");
  await expect(page.locator("#paretoBinCountValue")).toHaveText("14");
  expect(await page.evaluate(() => localStorage.getItem("particleLensParetoBins"))).toBe("14");

  await page.locator("#showHistogram").uncheck();
  await expect.poll(
    async () => page.locator("#paretoPlot").evaluate((element) => element.data?.[0]?.visible),
  ).toBe(false);
  await page.locator("#showHistogram").check();

  const chartDownload = page.waitForEvent("download");
  await page.locator("#downloadPareto").click();
  expect((await chartDownload).suggestedFilename()).toMatch(/_pareto\.png$/);
});

test("supports manual correction, scale redraw, zoom, pan, move, and delete", async ({ page }) => {
  await openReadyApp(page);
  await uploadAndDetect(page);

  const rows = page.locator("#particleTable tr");
  await expect(rows).toHaveCount(3);
  const canvas = page.locator("#imageCanvas");
  const box = await canvas.boundingBox();
  expect(box).toBeTruthy();

  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.7);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(box.x + box.width * 0.48, box.y + box.height * 0.7, { steps: 5 });
  await page.mouse.up({ button: "right" });
  await expect(rows).toHaveCount(4);
  await expect(rows.last().locator("td").nth(1)).toHaveText(/手绘|Manual/);

  const manualX = Number(await rows.last().locator("td").nth(2).textContent());
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Number(await rows.last().locator("td").nth(2).textContent())).toBe(
    manualX + 1,
  );

  const initialScale = Number(
    await page.locator("#scaleReadout").getAttribute("data-microns-per-px"),
  );
  await page.locator("#quickScaleTool").click();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.8);
  await page.mouse.down({ button: "left" });
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.8, { steps: 5 });
  await page.mouse.up({ button: "left" });
  const correctedScale = Number(
    await page.locator("#scaleReadout").getAttribute("data-microns-per-px"),
  );
  expect(correctedScale).not.toBe(initialScale);
  await expect(page.locator("#scaleReadout")).toContainText(/Scale bar|比例尺/);
  await expect(page.locator("#micronsPerPixel")).toBeDisabled();
  await expect(page.locator("#micronsPerPixel")).toHaveValue("0.625");
  await expect(page.locator("#micronsPerPixelLabel")).toHaveCSS("color", "rgb(230, 213, 74)");
  await expect(page.locator("#micronsPerPixelLabel")).toContainText(
    /remove the drawn scale bar|移除手绘标尺/,
  );
  await expect(page.locator("#micronsPerPixelInfo")).toBeVisible();
  await expect(page.locator("#micronsPerPixelInfoText")).toContainText(
    /drawn scale bar currently controls|当前比例由手绘标尺计算/,
  );

  await page.locator("#removeScaleLine").click();
  await expect(page.locator("#micronsPerPixel")).toBeEnabled();
  await expect(page.locator("#scaleReadout")).toContainText(/Direct input|直接输入/);
  await page.locator("#micronsPerPixel").fill("0.5");
  await page.locator("#micronsPerPixel").press("Tab");
  await expect(page.locator("#scaleReadout")).toContainText(/Direct input|直接输入/);
  await expect.poll(
    async () => Number(await page.locator("#scaleReadout").getAttribute("data-microns-per-px")),
  ).toBe(0.5);

  await page.locator("#quickDeleteSelected").click();
  await expect(rows).toHaveCount(3);

  const beforeZoom = await canvas.screenshot();
  await page.locator("#zoomIn").click();
  await expect(page.locator("#zoomReadout")).not.toHaveText("100%");
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.55, { steps: 5 });
  await page.mouse.up({ button: "middle" });
  const afterPan = await canvas.screenshot();
  expect(Buffer.compare(beforeZoom, afterPan)).not.toBe(0);
});

test("presents sidebars as panel toggles and analysis views as tabs", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openReadyApp(page);

  const leftToggle = page.locator("#leftToggle");
  const rightToggle = page.locator("#rightToggle");
  await expect(leftToggle).toHaveAttribute("aria-controls", "leftPanel");
  await expect(leftToggle).toHaveAttribute("aria-expanded", "true");
  await expect(leftToggle.locator(".lucide-scan-line")).toBeVisible();
  const activeIndicator = await leftToggle.evaluate(
    (element) => getComputedStyle(element, "::after").backgroundColor,
  );

  await leftToggle.click();
  await expect(leftToggle).toHaveAttribute("aria-expanded", "false");
  await expect(leftToggle.locator(".lucide-scan-line")).toBeVisible();
  await expect.poll(
    async () => leftToggle.evaluate(
      (element) => getComputedStyle(element, "::after").backgroundColor,
    ),
  ).not.toBe(activeIndicator);

  await expect(rightToggle).toHaveAttribute("aria-controls", "rightPanel");
  await expect(rightToggle).toHaveAttribute("aria-expanded", "false");
  await expect(rightToggle.locator(".lucide-bar-chart-3")).toBeVisible();
  await rightToggle.click();
  await expect(rightToggle).toHaveAttribute("aria-expanded", "true");
  await expect(rightToggle.locator(".lucide-bar-chart-3")).toBeVisible();

  const rightTabs = page.getByRole("tab");
  await expect(rightTabs).toHaveCount(3);
  const tableTab = page.locator("#rightTabTable");
  const paretoTab = page.locator("#rightTabPareto");
  await expect(tableTab.locator(".desktop-data-label")).toBeVisible();
  await expect(paretoTab.locator(".tab-label")).toBeVisible();
  await expect(tableTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#rightPanelTable")).toBeVisible();
  await expect(page.locator("#rightPanelPareto")).toBeHidden();

  await tableTab.press("ArrowRight");
  await expect(paretoTab).toBeFocused();
  await expect(paretoTab).toHaveAttribute("aria-selected", "true");
  await expect(tableTab).toHaveAttribute("aria-selected", "false");
  await expect(page.locator("#rightPanelTable")).toBeHidden();
  await expect(page.locator("#rightPanelPareto")).toBeVisible();

  const selectedBorder = await paretoTab.evaluate(
    (element) => getComputedStyle(element).borderBottomColor,
  );
  const inactiveBorder = await tableTab.evaluate(
    (element) => getComputedStyle(element).borderBottomColor,
  );
  expect(selectedBorder).not.toBe(inactiveBorder);

  await page.locator("#actionManualTrigger").click();
  await expect(page.locator("#actionManualDialog")).toBeVisible();
  const mouseTab = page.locator("#mouseManualTab");
  const touchTab = page.locator("#touchManualTab");
  await expect(mouseTab).toHaveClass(/navigation-tab/);
  await expect(mouseTab).toHaveAttribute("aria-selected", "true");
  await expect(
    page.locator("[data-i18n='manual.mouse.selectInput']"),
  ).toBeVisible();
  const manualSelectedBorder = await mouseTab.evaluate(
    (element) => getComputedStyle(element).borderBottomColor,
  );
  const manualInactiveBorder = await touchTab.evaluate(
    (element) => getComputedStyle(element).borderBottomColor,
  );
  expect(manualSelectedBorder).not.toBe(manualInactiveBorder);
  await mouseTab.press("ArrowRight");
  await expect(touchTab).toBeFocused();
  await expect(touchTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#touchManualPanel")).toBeVisible();
  await expect(
    page.locator("[data-i18n='manual.touch.selectInput']"),
  ).toBeVisible();
});

test("keeps the analysis entry visible across transitional navbar widths", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 768 });
  await openReadyApp(page);

  await expect(page.locator(".topbar #zoomIn")).toHaveCount(0);
  await expect(page.locator(".quick-toolbar #zoomOut")).toHaveCount(1);
  await expect(page.locator(".quick-toolbar #zoomIn")).toHaveCount(1);
  await expect(page.locator(".quick-toolbar #quickFitView")).toHaveCount(1);
  await expect(page.locator(".quick-toolbar #quickOriginalPreview")).toHaveCount(1);
  await expect(page.locator("#leftPanel #quickOriginalPreview")).toHaveCount(0);

  for (const width of [1280, 1180, 1024, 900, 821]) {
    await page.setViewportSize({ width, height: 768 });
    await expect(page.locator("#rightToggle")).toBeVisible();
    const rightEdge = await page.locator("#rightToggle").evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.right;
    });
    expect(rightEdge).toBeLessThanOrEqual(width);
    const topbarOverflow = await page.locator(".topbar").evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    );
    expect(topbarOverflow).toBeLessThanOrEqual(1);
  }
});

test("resizes desktop sidebars from their inner edges and restores their widths", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openReadyApp(page);

  const leftPanel = page.locator("#leftPanel");
  const leftHandle = page.locator("#leftPanelResizeHandle");
  const detectionGrid = page.locator("#leftPanel .control-group.first > .grid-two");
  const gridColumnCount = () => detectionGrid.evaluate(
    (element) => getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/).length,
  );
  const leftBefore = await leftPanel.boundingBox();
  const leftHandleBox = await leftHandle.boundingBox();
  expect(leftBefore).toBeTruthy();
  expect(leftHandleBox).toBeTruthy();
  await expect.poll(gridColumnCount).toBe(2);
  await page.mouse.move(leftHandleBox.x + leftHandleBox.width / 2, leftHandleBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(leftHandleBox.x + leftHandleBox.width / 2 - 50, leftHandleBox.y + 120, {
    steps: 5,
  });
  await page.mouse.up();
  await expect.poll(async () => (await leftPanel.boundingBox()).width)
    .toBeCloseTo(leftBefore.width - 50, 0);
  await expect.poll(gridColumnCount).toBe(1);

  const narrowHandleBox = await leftHandle.boundingBox();
  expect(narrowHandleBox).toBeTruthy();
  await page.mouse.move(narrowHandleBox.x + narrowHandleBox.width / 2, narrowHandleBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(narrowHandleBox.x + narrowHandleBox.width / 2 + 140, narrowHandleBox.y + 120, {
    steps: 5,
  });
  await page.mouse.up();
  await expect.poll(async () => (await leftPanel.boundingBox()).width)
    .toBeCloseTo(leftBefore.width + 90, 0);
  await expect.poll(gridColumnCount).toBe(2);

  await page.locator("#rightToggle").click();
  const rightPanel = page.locator("#rightPanel");
  const rightHandle = page.locator("#rightPanelResizeHandle");
  await expect.poll(async () => {
    const box = await rightPanel.boundingBox();
    return box ? Math.round(box.x + box.width) : null;
  }).toBe(1280);
  const rightBefore = await rightPanel.boundingBox();
  const rightHandleBox = await rightHandle.boundingBox();
  expect(rightBefore).toBeTruthy();
  expect(rightHandleBox).toBeTruthy();
  await page.mouse.move(rightHandleBox.x + rightHandleBox.width / 2, rightHandleBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(rightHandleBox.x + rightHandleBox.width / 2 - 80, rightHandleBox.y + 120, {
    steps: 5,
  });
  await page.mouse.up();
  await expect.poll(async () => (await rightPanel.boundingBox()).width)
    .toBeCloseTo(rightBefore.width + 80, 0);

  const savedWidths = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("particleLensPanelWidths")),
  );
  expect(savedWidths.left).toBeCloseTo(leftBefore.width + 90, 0);
  expect(savedWidths.right).toBeCloseTo(rightBefore.width + 80, 0);

  await page.reload();
  await openReadyApp(page);
  await expect.poll(async () => (await leftPanel.boundingBox()).width)
    .toBeCloseTo(savedWidths.left, 0);
  await page.locator("#rightToggle").click();
  await expect.poll(async () => (await rightPanel.boundingBox()).width)
    .toBeCloseTo(savedWidths.right, 0);
});

test("uses the canvas-first mobile workspace, collapsible tuning drawer, and hold-for-original preview", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openReadyApp(page);

  await expect(page.locator("#leftPanel")).toHaveClass(/collapsed/);
  await expect(page.locator("#leftPanelResizeHandle")).toBeHidden();
  await expect(page.locator("#rightPanelResizeHandle")).toBeHidden();
  await expect(page.locator("#leftToggle")).toHaveAttribute("aria-expanded", "false");
  const topbarBox = await page.locator(".topbar").boundingBox();
  expect(topbarBox?.height).toBeCloseTo(64, 0);
  const mobileToolbar = page.locator(".quick-toolbar");
  await expect(mobileToolbar).toBeVisible();
  await expect(page.locator("#quickToolbarPosition")).toBeHidden();
  await expect(page.locator(".quick-toolbar [data-canvas-tool]")).toHaveCount(4);
  const mobileToolbarBox = await mobileToolbar.boundingBox();
  const mobileToolbarOverflow = await mobileToolbar.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  expect(mobileToolbarBox.x).toBeGreaterThanOrEqual(0);
  expect(mobileToolbarBox.x + mobileToolbarBox.width).toBeLessThanOrEqual(390);
  expect(mobileToolbarOverflow.scrollWidth).toBeGreaterThan(mobileToolbarOverflow.clientWidth);
  await expect(page.locator("#mobileTuningDrawer")).toBeVisible();
  await expect(page.locator("#mobileTuningDrawer")).toHaveClass(/collapsed/);
  await expect(page.locator("#mobileDrawerToggle")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#mobileDrawerCollapsedLabel")).toBeVisible();
  const emptyStateBox = await page.locator("#emptyState > span:last-child").boundingBox();
  const closedDrawerBox = await page.locator("#mobileTuningDrawer").boundingBox();
  expect(emptyStateBox.y + emptyStateBox.height).toBeLessThanOrEqual(closedDrawerBox.y);
  await page.locator("#mobileDrawerToggle").click();
  await expect(page.locator("#mobileDrawerToggle")).toHaveAttribute("aria-expanded", "false");
  await dragMobileDrawer(page, "expand", 70);
  await expect(page.locator("#mobileDrawerToggle")).toHaveAttribute("aria-expanded", "false");
  await dragMobileDrawer(page, "expand");
  await expect(page.locator("#mobileDrawerToggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("[data-mobile-parameter='brightness']")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.locator(".mobile-parameter-tab")).toHaveCount(5);

  for (const parameter of ["contrast", "gamma", "sensitivity", "diameter", "brightness"]) {
    await page.locator(`[data-mobile-parameter='${parameter}']`).click();
    await expect(page.locator(`[data-mobile-parameter='${parameter}']`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
  }

  await dragMobileDrawer(page, "collapse", 70);
  await expect(page.locator("#mobileDrawerToggle")).toHaveAttribute("aria-expanded", "true");
  await dragMobileDrawer(page, "collapse");
  await expect(page.locator("#mobileTuningDrawer")).toHaveClass(/collapsed/);
  await expect(page.locator("#mobileDrawerToggle")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#mobileTuningContent")).toHaveAttribute("aria-hidden", "true");
  await expect(page.locator("#mobileDrawerCollapsedLabel")).toBeVisible();
  await dragMobileDrawer(page, "expand", 70);
  await expect(page.locator("#mobileDrawerToggle")).toHaveAttribute("aria-expanded", "false");
  await dragMobileDrawer(page, "expand");
  await expect(page.locator("#mobileTuningDrawer")).not.toHaveClass(/collapsed/);
  await expect(page.locator("#mobileDrawerCollapsedLabel")).toBeHidden();

  await page.locator("#imageInput").setInputFiles({
    name: "synthetic.bmp",
    mimeType: "image/bmp",
    buffer: syntheticBitmap(),
  });
  await expect(page.locator("#imageName")).toHaveText("synthetic.bmp");
  await expect(page.locator("#mobileOriginalPreview")).toBeEnabled();
  await page.locator("#quickPanTool").click();
  await expect(page.locator("#quickPanTool")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#quickSelectTool").click();
  await expect(page.locator("#quickSelectTool")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#mobileParameterRange").fill("35");
  await expect(page.locator("#brightness")).toHaveValue("35");
  await expect(page.locator("#mobileParameterValue")).toHaveText("35");
  const indicatorCenter = async () => {
    const box = await page.locator("#mobileParameterValue").boundingBox();
    return box.x + box.width / 2;
  };
  const sliderBox = await page.locator("#mobileParameterRange").boundingBox();
  const centerAt35 = await indicatorCenter();
  expect(centerAt35).toBeCloseTo(sliderBox.x + sliderBox.width / 2, 0);
  await page.locator("#mobileParameterRange").fill("-80");
  await expect(page.locator("#mobileParameterValue")).toHaveText("-80");
  const centerAtMinus80 = await indicatorCenter();
  expect(centerAtMinus80).toBeCloseTo(centerAt35, 0);
  await page.locator("#mobileParameterRange").fill("80");
  await expect(page.locator("#mobileParameterValue")).toHaveText("80");
  const centerAt80 = await indicatorCenter();
  expect(centerAt80).toBeCloseTo(centerAt35, 0);
  await page.locator("[data-mobile-parameter='gamma']").click();
  await expect(page.locator("#mobileParameterValue")).toHaveText("1.00");
  const gammaSliderBox = await page.locator("#mobileParameterRange").boundingBox();
  expect(await indicatorCenter()).toBeCloseTo(gammaSliderBox.x + gammaSliderBox.width / 2, 0);
  await page.locator("#mobileParameterRange").fill("2.25");
  await expect(page.locator("#gamma")).toHaveValue("2.25");
  await expect(page.locator("#mobileParameterValue")).toHaveText("2.25");
  expect(await indicatorCenter()).toBeCloseTo(gammaSliderBox.x + gammaSliderBox.width / 2, 0);
  const processedPreview = await page.locator("#imageCanvas").screenshot();
  await page.locator("#mobileOriginalPreview").dispatchEvent("pointerdown", {
    bubbles: true,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
    button: 0,
    buttons: 1,
  });
  await expect(page.locator("#mobileOriginalPreview")).toHaveAttribute("aria-pressed", "true");
  const originalPreview = await page.locator("#imageCanvas").screenshot();
  expect(Buffer.compare(processedPreview, originalPreview)).not.toBe(0);
  await page.locator("#mobileOriginalPreview").dispatchEvent("pointerup", {
    bubbles: true,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
    button: 0,
    buttons: 0,
  });
  await expect(page.locator("#mobileOriginalPreview")).toHaveAttribute("aria-pressed", "false");

  await page.locator("#mobileAllSettings").click();
  await expect(page.locator("#leftToggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".workspace")).toHaveAttribute("aria-hidden", "true");
  await expect.poll(async () => (await page.locator("#leftPanel").boundingBox()).x)
    .toBeCloseTo(0, 0);
  const portraitPanelBox = await page.locator("#leftPanel").boundingBox();
  expect(portraitPanelBox.x).toBeCloseTo(0, 0);
  expect(portraitPanelBox.y).toBeCloseTo(0, 0);
  expect(portraitPanelBox.width).toBeCloseTo(390, 0);
  expect(portraitPanelBox.height).toBeCloseTo(844, 0);
  await openAdvancedSettings(page);
  await page.locator("#contrastMode").selectOption("none");
  await page.locator("#sensitivity").fill("0.7");
  await page.locator("#minDiameter").fill("15");
  await page.locator("#maxDiameter").fill("80");
  await page.locator("#micronsPerPixel").fill("0.625");
  await expect(page.locator("#runDetect")).toBeEnabled();
  await page.locator("#mobileSettingsBack").click();
  await expect(page.locator("#leftToggle")).toHaveAttribute("aria-expanded", "false");
  await page.locator("#mobileRunDetect").click();
  await expect(page.locator("#statusBadge")).toHaveText(/已识别|Detected/, {
    timeout: 60_000,
  });

  await page.locator("#rightToggle").click();
  await expect(page.locator("#rightToggle")).toHaveAttribute("aria-expanded", "true");
  await expect.poll(async () => (await page.locator("#rightPanel").boundingBox()).x)
    .toBeCloseTo(0, 0);
  const rightPageBox = await page.locator("#rightPanel").boundingBox();
  expect(rightPageBox.x).toBeCloseTo(0, 0);
  expect(rightPageBox.width).toBeCloseTo(390, 0);
  await expect(page.locator("#rightPanel .navigation-tab")).toHaveCount(3);
  for (const tab of ["pareto", "export", "table"]) {
    await page.locator(`.navigation-tab[data-right-tab='${tab}']`).click();
    await expect(page.locator(`.navigation-tab[data-right-tab='${tab}']`)).toHaveClass(/active/);
  }
  await page.locator("#mobileAnalysisBack").click();
  await expect(page.locator("#rightToggle")).toHaveAttribute("aria-expanded", "false");

  await dragMobileDrawer(page, "collapse");
  const canvas = page.locator("#imageCanvas");
  const box = await canvas.boundingBox();
  expect(box).toBeTruthy();
  const point = (x, y) => ({ clientX: box.x + x, clientY: box.y + y });
  const pointer = (pointerId, x, y, isPrimary = false) => ({
    bubbles: true,
    cancelable: true,
    pointerId,
    pointerType: "touch",
    isPrimary,
    button: 0,
    buttons: 1,
    ...point(x, y),
  });

  const zoomBefore = await page.locator("#zoomReadout").textContent();
  await canvas.dispatchEvent("pointerdown", pointer(1, 150, 380, true));
  await canvas.dispatchEvent("pointerdown", pointer(2, 240, 380));
  await canvas.dispatchEvent("pointermove", pointer(2, 300, 380));
  await canvas.dispatchEvent("pointerup", { ...pointer(2, 300, 380), buttons: 0 });
  await canvas.dispatchEvent("pointerup", { ...pointer(1, 150, 380, true), buttons: 0 });
  await expect(page.locator("#zoomReadout")).not.toHaveText(zoomBefore);

  await dragMobileDrawer(page, "expand");
  await page.locator("#mobileFitView").click();
  await expect(page.locator("#zoomReadout")).toHaveText("100%");
});

test("keeps the complete mobile workflow usable in an iPhone SE viewport", async ({ page }) => {
  const viewport = { width: 375, height: 667 };
  await page.setViewportSize(viewport);
  await openReadyApp(page);

  const expectInsideViewport = async (selector) => {
    const box = await page.locator(selector).boundingBox();
    expect(box, `${selector} should be visible`).toBeTruthy();
    expect(box.x, `${selector} should not be clipped on the left`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${selector} should not be clipped on the right`).toBeLessThanOrEqual(
      viewport.width + 1,
    );
    expect(box.y, `${selector} should not be clipped above the viewport`).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, `${selector} should fit above the fold`).toBeLessThanOrEqual(
      viewport.height + 1,
    );
  };

  await expect(page.locator("#mobileDrawerToggle")).toHaveAttribute("aria-expanded", "false");
  await expectInsideViewport("#mobileDrawerCollapsedLabel");
  await expectInsideViewport(".quick-toolbar");
  const initialEmptyBox = await page.locator("#emptyState > span:last-child").boundingBox();
  const initialDrawerBox = await page.locator("#mobileTuningDrawer").boundingBox();
  const initialToolbarBox = await page.locator(".quick-toolbar").boundingBox();
  expect(initialEmptyBox.y + initialEmptyBox.height).toBeLessThanOrEqual(initialDrawerBox.y);
  expect(initialToolbarBox.y + initialToolbarBox.height).toBeLessThan(initialDrawerBox.y);
  await dragMobileDrawer(page, "expand");

  await page.locator("#imageInput").setInputFiles({
    name: "synthetic.bmp",
    mimeType: "image/bmp",
    buffer: syntheticBitmap(),
  });
  await expect(page.locator("#imageName")).toHaveText("synthetic.bmp");

  await expect(page.locator("#mobileRunDetect")).toBeDisabled();
  await page.locator("#mobileScaleButton").click();
  await expect(page.locator("#micronsPerPixel")).toBeFocused();
  await page.locator("#micronsPerPixel").fill("0.625");
  await page.locator("#mobileSettingsBack").click();
  await expect(page.locator("#mobileRunDetect")).toBeEnabled();

  for (const parameter of ["brightness", "contrast", "gamma", "sensitivity", "diameter"]) {
    await page.locator(`[data-mobile-parameter='${parameter}']`).click();
    await expectInsideViewport("#mobileParameterDescription");
    await expectInsideViewport("#mobileAllSettings");
    await expectInsideViewport("#mobileFitView");
    await expectInsideViewport("#mobileRunDetect");
  }

  await dragMobileDrawer(page, "collapse");
  await expectInsideViewport("#mobileDrawerToggle");
  await expectInsideViewport("#mobileDrawerCollapsedLabel");
  await dragMobileDrawer(page, "expand");
  await expectInsideViewport("#mobileRunDetect");

  await page.locator("#mobileRunDetect").click();
  await expect(page.locator("#statusBadge")).toHaveText(/已识别|Detected/, {
    timeout: 60_000,
  });
  await page.locator("#rightToggle").click();
  await page.waitForTimeout(250);

  await expectInsideViewport(".right-panel-heading");
  await expectInsideViewport(".mobile-results-overview");
  await expectInsideViewport(".right-panel .stats");
  await expectInsideViewport(".right-panel .navigation-tabs");
  await expectInsideViewport(".mobile-table-summary");
  await expect(page.locator(".mobile-results-overview")).not.toContainText(/Detection complete|识别完成/);
  const resultIconBox = await page.locator(".mobile-results-overview > svg").boundingBox();
  const resultCountBox = await page.locator(".mobile-results-overview strong").boundingBox();
  expect(Math.abs(resultIconBox.height - resultCountBox.height)).toBeLessThanOrEqual(2);
  await expect(page.locator(".right-panel .navigation-tabs")).toHaveCSS("border-top-width", "1px");
  const statsBox = await page.locator(".right-panel .stats").boundingBox();
  const tabsBox = await page.locator(".right-panel .navigation-tabs").boundingBox();
  expect(tabsBox.y - (statsBox.y + statsBox.height)).toBeGreaterThanOrEqual(6);

  await page.locator("#rightTabPareto").click();
  await expectInsideViewport(".pareto-controls");
  await expect(page.locator(".pareto-controls")).toHaveCSS("border-top-width", "0px");
  await expect(page.locator(".pareto-controls")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expectInsideViewport("#paretoPlot");
  await expectInsideViewport("#downloadPareto");
  await expect(page.locator("#mobileParetoExport")).toHaveCount(0);

  await page.locator("#rightTabExport").click();
  await expectInsideViewport("#labelLimit");
  await expectInsideViewport(".export-options");
  await expectInsideViewport(".export-padding-options");
  await expectInsideViewport(".export-actions");
  await expectInsideViewport("#exportAll");
  const colorInputBox = await page.locator("#exportPaddingColor").boundingBox();
  const paddingInputBox = await page.locator("#exportPaddingWidth").boundingBox();
  expect(colorInputBox.height).toBeCloseTo(paddingInputBox.height, 0);
  const exportActionBox = await page.locator("#exportCsv").boundingBox();
  const exportAllBox = await page.locator("#exportAll").boundingBox();
  expect(exportActionBox.height).toBeCloseTo(exportAllBox.height, 0);

  for (const [trigger, tooltip] of [
    ["[aria-describedby='exportContentsInfo']", "#exportContentsInfo"],
    ["[aria-describedby='exportMarginInfo']", "#exportMarginInfo"],
  ]) {
    await page.locator(trigger).click();
    await expect(page.locator(tooltip)).toBeVisible();
    await expectInsideViewport(tooltip);
    await expect(page.locator(`${tooltip} img`)).toHaveJSProperty("complete", true);
  }
});

test("switches language and restores the app shell offline", async ({ page }) => {
  const origin = await startStaticServer();
  try {
    await openReadyApp(page, origin.url);
    await expect(page.locator("#runDetect")).toHaveText("Run Detection");
    await page.locator("#languageToggle").click();
    await expect(page.locator("#runDetect")).toHaveText("自动识别");

    await page.locator("#runtimeLoader[data-offline-ready='true']").waitFor({
      state: "attached",
      timeout: 30_000,
    });
    const cacheState = await page.evaluate(async () => {
      const shell = await caches.open("particlelens-shell-v0.2.7");
      const runtime = await caches.open("particlelens-runtime-v0.2.3");
      const moduleUrl = document.querySelector("script[type='module']").src;
      return {
        shellModule: Boolean(await shell.match(moduleUrl)),
        shellDocument: Boolean(await shell.match(window.location.href)),
        runtimeEntries: (await runtime.keys()).length,
      };
    });
    expect(cacheState).toEqual({
      shellModule: true,
      shellDocument: true,
      runtimeEntries: 9,
    });

    const updatedDigest = await origin.updateDetector();
    await openReadyApp(page, origin.url);
    await page.locator("#runtimeLoader[data-offline-ready='true']").waitFor({ state: "attached" });
    const cachedCore = await page.evaluate(async (digest) => {
      const response = await caches.match(`./runtime/particle_detection_core.py?sha256=${digest}`);
      return response?.text();
    }, updatedDigest);
    expect(cachedCore).toContain("# updated");
    await origin.close();
    await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
    await Promise.race([
      page.locator("#runtimeLoader.hidden").waitFor({ state: "attached", timeout: 120_000 }),
      page.locator("#runtimeLoader.failed").waitFor({ state: "attached", timeout: 120_000 }).then(
        async () => {
          throw new Error(`Offline initialization failed: ${await page.locator("#runtimePhase").textContent()}`);
        },
      ),
    ]);
    await expect(page.locator("#runDetect")).toHaveText("自动识别");
  } finally {
    await origin.close();
  }
});

test("repairs a failed runtime download on retry", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "The recovery path is engine-independent.");
  await openReadyApp(page);
  await page.evaluate(async () => {
    const cache = await caches.open("particlelens-runtime-v0.2.3");
    const manifest = await (await fetch(
      new URL("./runtime/runtime-manifest.json", document.baseURI),
    )).json();
    const core = manifest.assets.find((asset) => asset.file === "particle_detection_core.py");
    await cache.put(
      new URL(
        `./runtime/particle_detection_core.py?sha256=${core.sha256}`,
        document.baseURI,
      ),
      new Response("corrupt", { headers: { "Content-Type": "text/x-python" } }),
    );
  });
  await page.reload();
  await page.locator("#runtimeLoader.failed").waitFor({ state: "attached", timeout: 60_000 });

  await page.locator("#runtimeRetry").click();
  await page.locator("#runtimeLoader.hidden").waitFor({ state: "attached", timeout: 180_000 });
  await expect(page.locator("#runDetect")).toBeDisabled();
});
