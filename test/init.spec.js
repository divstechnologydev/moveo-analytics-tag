const { test, expect, TOKEN } = require("./support/fixtures");

test("a second MoveoOne.init returns the existing instance and changes nothing", async ({ page, server }) => {
  server.pagesInit(TOKEN, { appVersion: "1.2.3" });
  await page.goto(`${server.siteOrigin}/quiet.html`);
  const start = await server.waitForEvent((event) => event.type === "start_session");

  const sameInstance = await page.evaluate(() => {
    const second = MoveoOne.init("another-token", { appVersion: "9.9.9", calculateLatency: false, type: "WEB_APP" });
    return second === window.moveo && second === MoveoOne.instance;
  });
  expect(sameInstance).toBe(true);

  // Everything sent afterwards is what the first init asked for
  await page.evaluate(() => document.getElementById("count").click());
  await page.evaluate(() => MoveoOne.predict("model-1"));
  await server.waitForRequest("latency");
  await page.goto(`${server.siteOrigin}/blank.html`);
  const click = await server.waitForEvent((event) => event.prop.eA === "click");

  expect(click).toMatchObject({ c: "WEB_STATIC", sId: start.sId });
  expect(start.meta.appVersion).toBe("1.2.3");
  expect(server.events().filter((event) => event.type !== "track")).toEqual([start]);
  expect([...new Set(server.requests.filter((r) => r.route !== "ip").map((r) => r.authorization))]).toEqual([TOKEN]);
});
