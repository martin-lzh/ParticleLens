import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/launch",
  timeout: 180_000,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: [
    {
      command: "npm run dev -- --host 127.0.0.1 --port 4175 --strictPort",
      url: "http://127.0.0.1:4175",
      timeout: 180_000,
    },
    {
      command: "uv run --locked python particle_web_app.py --port 8766",
      url: "http://127.0.0.1:8766",
    },
  ],
});
