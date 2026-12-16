// Configuration for the Tag's test suite (`npm test`). See README, "Running the tests".
const { defineConfig } = require("@playwright/test");

module.exports = defineConfig({
  testDir: "./test",
  outputDir: "./test-results",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  timeout: 30000,
  use: {
    // The Chrome installed on this machine; no browser is downloaded.
    channel: "chrome",
    headless: true,
    viewport: { width: 1280, height: 720 },
  },
  // Every test runs against the Tag's source and against the minified build websites load.
  projects: [
    { name: "source", use: { tagBuild: "source" } },
    { name: "minified", use: { tagBuild: "minified" } },
  ],
});
