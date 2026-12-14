// When buffered events reach the Event Service: at 100 events, every 5 seconds, and when the page is left.
const { test, expect, TOKEN } = require("./support/fixtures");

/** The End User clicks the page's button `times` times in quick succession; each click is one tracked event. */
const clickButton = (page, times) =>
  page.evaluate((times) => {
    const button = document.getElementById("count");
    for (let i = 0; i < times; i++) button.click();
  }, times);

const clicksIn = (events) => events.filter((event) => event.prop.eA === "click");

test("100 tracked events are flushed at once with the Token; fewer wait for the 5-second flush", async ({ page, server }) => {
  await page.goto(`${server.siteOrigin}/quiet.html`);
  const start = await server.waitForRequest("events");

  // What the page view itself buffered goes out with the first 5-second flush, leaving the buffer empty
  const firstTick = await server.waitForRequest("events", (r) => r.json.events.some((e) => e.prop.eA === "page_view"));
  expect(firstTick.time - start.time).toBeGreaterThan(3500);
  expect(firstTick.time - start.time).toBeLessThan(7500);

  await clickButton(page, 99);
  await page.waitForTimeout(700);
  expect(clicksIn(server.events())).toHaveLength(0);

  await clickButton(page, 1);
  const full = await server.waitForRequest("events", (r) => r.json.events.length === 100, { timeoutMs: 1500 });
  expect(full.authorization).toBe(TOKEN);
  expect(full.url).toBe(server.apiUrl);
  expect(clicksIn(full.json.events)).toHaveLength(100);

  await clickButton(page, 3);
  const rest = await server.waitForRequest("events", (r) => r.time > full.time);
  expect(clicksIn(rest.json.events)).toHaveLength(3);
  expect(rest.json.events).toHaveLength(3);
  expect(rest.authorization).toBe(TOKEN);
  // ...and it came with the next 5-second flush, not when the events were tracked
  expect(rest.time - firstTick.time).toBeGreaterThan(4500);
  expect(rest.time - firstTick.time).toBeLessThan(7500);
});

test("events still buffered when the page is left are sent, once", async ({ page, server }) => {
  await page.goto(`${server.siteOrigin}/quiet.html`);
  const start = await server.waitForRequest("events");
  await clickButton(page, 2);

  await page.goto(`${server.siteOrigin}/blank.html`);

  const leaving = await server.waitForRequest("events", (r) => clicksIn(r.json.events).length > 0, { timeoutMs: 2000 });
  expect(leaving.authorization).toBe(TOKEN);
  expect(leaving.json.events.map((event) => event.prop.eA)).toEqual(expect.arrayContaining(["page_view", "click", "click"]));
  // Well before a 5-second flush could have sent them
  expect(leaving.time - start.time).toBeLessThan(3500);

  await page.waitForTimeout(500);
  expect(clicksIn(server.events())).toHaveLength(2);
});
