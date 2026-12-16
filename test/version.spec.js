// The library version: one number per release, the one in package.json, wherever the Tag
// reports it.
const { test, expect } = require("./support/fixtures");
const { version } = require("../package.json");

test("the Tag reports the version in package.json in its events, in getLibVersion and in the Remote Config request", async ({
  page,
  server,
}) => {
  await page.goto(`${server.siteOrigin}/quiet.html`);
  const start = await server.waitForEvent((event) => event.type === "start_session");
  const remoteConfig = await server.waitForRequest("remoteConfig");

  expect(start.meta.libVersion).toBe(version);
  expect(await page.evaluate(() => MoveoOne.getLibVersion())).toBe(version);
  expect(new URL(remoteConfig.url).searchParams.get("lib_version")).toBe(version);
});
