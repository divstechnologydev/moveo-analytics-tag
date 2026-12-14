// The Options an Integrator sets in `MoveoOne.init`: predictTimeout, maxBufferSize and flushInterval.
const { test, expect, TOKEN } = require("./support/fixtures");
const { clickButton, clicksIn } = require("./support/end-user");

/** Starts `MoveoOne.predict` on the page without waiting for it; `predictionOf` reads how it ended. */
const startPredict = (page) =>
  page.evaluate(() => {
    window.prediction = undefined;
    MoveoOne.predict("model-1").then((result) => (window.prediction = result));
  });

const predictionOf = (page) => page.evaluate(() => window.prediction);

test.describe("predictTimeout", () => {
  test("predict gives up after the predictTimeout given to init and says so", async ({ page, server }) => {
    server.pagesInit(TOKEN, { predictTimeout: 800 });
    server.respond("predict", { hold: true });
    await page.goto(`${server.siteOrigin}/quiet.html`);

    const { result, ms } = await page.evaluate(async () => {
      const startedAt = performance.now();
      const result = await MoveoOne.predict("model-1");
      return { result, ms: performance.now() - startedAt };
    });

    expect(result).toEqual({ success: false, status: "timeout", message: "Request timed out after 800 milliseconds" });
    expect(ms).toBeGreaterThanOrEqual(780);
    expect(ms).toBeLessThan(1800);
  });

  // The page's clock is the test's: time passes only when the test says so, so a limit is exact to the millisecond
  for (const [given, applied] of [
    ["100", 100],
    ["99", 100],
    ["-1", 100],
    ["5000", 5000],
    ["5001", 5000],
    ["700.0", 700],
    // Not whole numbers: ignored, and the built-in 500 ms applies
    ['"800"', 500],
    ["true", 500],
    ["null", 500],
    ["NaN", 500],
    ["Infinity", 500],
    ["800.5", 500],
    ["{}", 500],
    ["undefined", 500],
  ]) {
    test(`predictTimeout: ${given} gives a predict timeout of exactly ${applied} ms`, async ({ page, server, pageOutput }) => {
      server.pagesRun(`window.moveo = MoveoOne.init("${TOKEN}", { predictTimeout: ${given} });`);
      server.respond("predict", { hold: true });
      await page.clock.install({ time: 0 });
      await page.clock.pauseAt(1000);
      await page.goto(`${server.siteOrigin}/quiet.html`);
      expect(await page.evaluate(() => window.moveo === MoveoOne.instance && !!window.moveo)).toBe(true);

      await startPredict(page);
      await server.waitForRequest("predict");
      await page.clock.runFor(applied - 1);
      await page.waitForTimeout(150);
      expect(await predictionOf(page)).toBeUndefined();

      await page.clock.runFor(1);
      await expect.poll(() => predictionOf(page)).toEqual({
        success: false,
        status: "timeout",
        message: `Request timed out after ${applied} milliseconds`,
      });
      expect(pageOutput.lines).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }
});

const hasClicks = (request) => request.json.events.some((event) => event.prop.eA === "click");

test.describe("maxBufferSize", () => {
  /** Opens the quiet page with `initArguments` (source text) and waits until the Session has started and the page is still. */
  async function openStarted(page, server, initArguments) {
    server.pagesRun(`window.moveo = MoveoOne.init(${initArguments});`);
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForEvent((event) => event.type === "start_session");
    await page.waitForTimeout(300); // the first look for visible elements, 100 ms after the page loads
  }

  // The buffer is flushed each time it reaches the size in effect, so every forced flush carries exactly that many events
  for (const [given, applied] of [
    ["10", 10],
    ["9", 10],
    ["0", 10],
    ["40.0", 40],
    ["5000", 5000],
    ["5001", 5000],
    // Not whole numbers: ignored, and the built-in 100 events apply
    ['"10"', 100],
    ["true", 100],
    ["null", 100],
    ["NaN", 100],
    ["10.5", 100],
  ]) {
    test(`maxBufferSize: ${given} forces a flush at exactly ${applied} buffered events`, async ({ page, server, pageOutput }) => {
      await openStarted(page, server, `"${TOKEN}", { maxBufferSize: ${given} }`);

      // Enough clicks to fill the buffer twice, and a few that stay behind
      await clickButton(page, 2 * applied + 5);
      await server.waitForRequest("events", (r) => hasClicks(r) && server.requestsTo("events").filter(hasClicks).length >= 2, {
        timeoutMs: 3000,
      });
      await page.waitForTimeout(300);

      const forced = server.requestsTo("events").filter(hasClicks);
      expect(forced.map((request) => request.json.events.length)).toEqual([applied, applied]);
      expect(forced.map((request) => request.authorization)).toEqual([TOKEN, TOKEN]);
      expect(pageOutput.lines).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }

  test("a full buffer still waits while the Session has not started", async ({ page, server }) => {
    server.pagesInit(TOKEN, { maxBufferSize: 10 });
    server.respond("ip", { hold: true }); // the Session of a first visit starts once the IP answer is in
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForRequest("ip");

    await clickButton(page, 25);
    await page.waitForTimeout(700);
    expect(server.requestsTo("events")).toEqual([]);

    server.release("ip");
    const first = await server.waitForRequest("events");
    expect(first.json.events.map((event) => event.type)).toContain("start_session");
    expect(clicksIn(first.json.events)).toHaveLength(25);
  });
});

test.describe("flushInterval", () => {
  const sent = (server, action) => server.events().filter((event) => event.prop.eA === action);

  // The page's clock is the test's, so the moment of each flush is exact to the millisecond
  for (const [given, applied] of [
    ["1000", 1000],
    ["999", 1000],
    ["0", 1000],
    ["2500.0", 2500],
    ["300000", 300000],
    ["300001", 300000],
    // Not given, or not a whole number: the built-in 5000 ms, the moments the released Tag flushes at
    ["undefined", 5000],
    ['"1000"', 5000],
    ["true", 5000],
    ["null", 5000],
    ["NaN", 5000],
    ["1000.5", 5000],
  ]) {
    test(`flushInterval: ${given} flushes the buffer every ${applied} ms exactly`, async ({ page, server, pageOutput }) => {
      server.pagesRun(`window.moveo = MoveoOne.init("${TOKEN}", { flushInterval: ${given} });`);
      await page.clock.install({ time: 0 });
      await page.clock.pauseAt(1000);
      await page.goto(`${server.siteOrigin}/quiet.html`);
      await server.waitForEvent((event) => event.type === "start_session");

      // First firing: the page view is buffered until `applied` ms after init
      await page.clock.runFor(applied - 1);
      await page.waitForTimeout(250);
      expect(sent(server, "page_view")).toHaveLength(0);
      await page.clock.runFor(1);
      await expect.poll(() => sent(server, "page_view")).toHaveLength(1);

      // Second and third firings: each one `applied` ms after the one before
      for (const clicks of [1, 2]) {
        await clickButton(page, 1);
        await page.clock.runFor(applied - 1);
        await page.waitForTimeout(250);
        expect(sent(server, "click")).toHaveLength(clicks - 1);
        await page.clock.runFor(1);
        await expect.poll(() => sent(server, "click")).toHaveLength(clicks);
      }
      expect(pageOutput.lines).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }
});

test("events sent at once and the send on leaving the page ignore maxBufferSize and flushInterval", async ({ page, server }) => {
  const buttonClicksIn = (events) => clicksIn(events).filter((event) => event.prop.eT === "button");
  server.pagesInit(TOKEN, { maxBufferSize: 5000, flushInterval: 300000 });
  await page.goto(`${server.siteOrigin}/quiet.html`);
  await server.waitForEvent((event) => event.type === "start_session");
  // A link to another host and a link to a file, which the End User follows without leaving this page
  await page.evaluate((href) => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<a id="partner" href="${href}">Our partner</a> <a id="price-list" href="/files/prices.pdf">Price list</a>`
    );
    document.querySelectorAll("#partner, #price-list").forEach((link) => link.addEventListener("click", (event) => event.preventDefault()));
  }, `${new URL(server.apiUrl).origin}/blank.html`);
  await page.waitForTimeout(300);

  await clickButton(page, 3);
  await page.click("#partner");
  await page.click("#price-list");

  const outbound = await server.waitForEvent((event) => event.prop.eT === "outbound_link", { timeoutMs: 1500 });
  expect(outbound.prop.eA).toBe("click");
  const download = await server.waitForEvent((event) => event.prop.eT === "download", { timeoutMs: 1500 });
  expect(download.prop.eV).toBe("prices.pdf");
  await page.waitForTimeout(300);
  expect(buttonClicksIn(server.events())).toHaveLength(0);

  await page.goto(`${server.siteOrigin}/blank.html`);
  const leaving = await server.waitForRequest("events", (r) => buttonClicksIn(r.json.events).length > 0, { timeoutMs: 2000 });
  expect(buttonClicksIn(leaving.json.events)).toHaveLength(3);
});

test("the three keys cause no warning, with any value; a key the Tag does not know still does", async ({ page, server, pageOutput }) => {
  server.pagesRun(
    `window.moveo = MoveoOne.init("${TOKEN}", { predictTimeout: "soon", maxBufferSize: -Infinity, flushInterval: [], colour: "blue" });`
  );
  await page.goto(`${server.siteOrigin}/quiet.html`);
  await server.waitForEvent((event) => event.type === "start_session");

  expect(pageOutput.lines).toEqual([
    {
      type: "warning",
      text: 'MoveoOne: Invalid meta field "colour" ignored. Allowed fields: appVersion, calculateLatency, predictTimeout, maxBufferSize, flushInterval. Note: libVersion is automatically included.',
    },
  ]);
  expect(pageOutput.errors).toEqual([]);
});
