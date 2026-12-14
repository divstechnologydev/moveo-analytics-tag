const { test, expect, TOKEN } = require("./support/fixtures");

test("a second MoveoOne.init returns the existing instance and changes nothing", async ({ page, server }) => {
  server.pagesInit(TOKEN);
  await page.goto(`${server.siteOrigin}/quiet.html`);
  const start = await server.waitForEvent((event) => event.type === "start_session");

  const sameInstance = await page.evaluate(() => {
    const second = MoveoOne.init("another-token", { calculateLatency: false, exclude_detailed_tracking: true });
    return second === window.moveo && second === MoveoOne.instance;
  });
  expect(sameInstance).toBe(true);

  // Everything sent afterwards is what the first init asked for: the first Token, a latency
  // report after predict, and detailed tracking of an element that comes into view
  await page.evaluate(() => {
    document.getElementById("count").click();
    document.body.insertAdjacentHTML("beforeend", "<h2>Added after the second init</h2>");
  });
  await page.evaluate(() => MoveoOne.predict("model-1"));
  await server.waitForRequest("latency");
  await page.waitForTimeout(1500); // an element that came into view is reported after 800 ms
  await page.goto(`${server.siteOrigin}/blank.html`);
  const click = await server.waitForEvent((event) => event.prop.eA === "click");
  const appeared = await server.waitForEvent((event) => event.prop.eA === "appear" && event.prop.eT === "h2");

  expect(click.sId).toBe(start.sId);
  expect(appeared.prop.eV).toBe("Added after the second init");
  expect(server.events().filter((event) => event.type !== "track")).toEqual([start]);
  expect([...new Set(server.requests.filter((r) => r.route !== "ip").map((r) => r.authorization))]).toEqual([TOKEN]);
});
