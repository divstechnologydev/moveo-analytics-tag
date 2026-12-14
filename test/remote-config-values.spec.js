// Obeying a Remote Config: for the predict timeout, the max buffer size and the flush interval,
// the received value is used if set, otherwise the Option, otherwise the built-in default.
const { test, expect, TOKEN } = require("./support/fixtures");
const { clickButton, clicksIn, hasClicks, sent, startPredict, predictionOf, timedOutAfter } = require("./support/end-user");
const { openWith, releaseRemoteConfig, initWith } = require("./support/remote-config");

const timedPredict = (page) =>
  page.evaluate(async () => {
    const startedAt = performance.now();
    const result = await MoveoOne.predict("model-1");
    return { result, ms: performance.now() - startedAt };
  });

test.describe("predict_timeout_ms", () => {
  // [the value as written in the answer, or null when the answer does not have the field; the Options; the timeout that applies]
  for (const [received, options, applied] of [
    ["800", null, 800],
    ["800", "{ predictTimeout: 300 }", 800], // a received value comes before the Option
    ["250", "{ predictTimeout: 300 }", 250],
    [null, "{ predictTimeout: 300 }", 300], // not set remotely: the Option
    [null, null, 500], // set nowhere: the built-in default
    ["100", null, 100],
    ["99", null, 100],
    ["-5", null, 100],
    ["5000", null, 5000],
    ["5001", null, 5000],
    ["700.0", null, 700],
    // Not a whole number: the field is ignored, and the Option or the default applies
    ['"800"', null, 500],
    ['"800"', "{ predictTimeout: 300 }", 300],
    ["true", "{ predictTimeout: 300 }", 300],
    ["800.5", "{ predictTimeout: 300 }", 300],
    ["null", "{ predictTimeout: 300 }", 300],
    ["[800]", null, 500],
  ]) {
    const answer = received === null ? "no value" : received;
    test(`${answer} received with ${options || "no Options"} gives a predict timeout of exactly ${applied} ms`, async ({
      page,
      server,
      pageOutput,
    }) => {
      const field = received === null ? "" : `, "predict_timeout_ms": ${received}`;
      server.respond("predict", { hold: true });
      await page.clock.install({ time: 0 });
      await page.clock.pauseAt(1000);
      await openWith(page, server, `{ "version": 3${field} }`, initWith(options));

      await startPredict(page);
      await server.waitForRequest("predict");
      await page.clock.runFor(applied - 1);
      await page.waitForTimeout(150);
      expect(await predictionOf(page)).toBeUndefined();

      await page.clock.runFor(1);
      await expect.poll(() => predictionOf(page)).toEqual(timedOutAfter(applied));
      expect(pageOutput.lines).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }
});

test.describe("max_buffer_size", () => {
  // The buffer is flushed each time it reaches the size in effect, so every forced flush carries exactly that many events
  for (const [received, options, applied] of [
    ["20", null, 20],
    ["20", "{ maxBufferSize: 40 }", 20], // a received value comes before the Option
    ["60", "{ maxBufferSize: 40 }", 60],
    [null, "{ maxBufferSize: 40 }", 40], // not set remotely: the Option
    [null, null, 100], // set nowhere: the built-in default
    ["10", null, 10],
    ["9", null, 10],
    ["0", null, 10],
    ["5000", null, 5000],
    ["5001", null, 5000],
    ["30.0", null, 30],
    // Not a whole number: the field is ignored, and the Option or the default applies
    ['"20"', null, 100],
    ['"20"', "{ maxBufferSize: 40 }", 40],
    ["true", "{ maxBufferSize: 40 }", 40],
    ["20.5", "{ maxBufferSize: 40 }", 40],
    ["null", "{ maxBufferSize: 40 }", 40],
  ]) {
    const answer = received === null ? "no value" : received;
    test(`${answer} received with ${options || "no Options"} forces a flush at exactly ${applied} buffered events`, async ({
      page,
      server,
      pageOutput,
    }) => {
      const field = received === null ? "" : `, "max_buffer_size": ${received}`;
      await openWith(page, server, `{ "version": 3${field} }`, initWith(options));
      await server.waitForEvent((event) => event.type === "start_session");
      await page.waitForTimeout(300); // the first look for visible elements, 100 ms after the page loads

      // Enough clicks to fill the buffer twice, and a few that stay behind
      await clickButton(page, 2 * applied + 5);
      await server.waitForRequest("events", (r) => hasClicks(r) && server.requestsTo("events").filter(hasClicks).length >= 2, {
        timeoutMs: 3000,
      });
      await page.waitForTimeout(300);

      const forced = server.requestsTo("events").filter(hasClicks);
      expect(forced.map((request) => request.json.events.length)).toEqual([applied, applied]);
      expect(pageOutput.lines).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }
});

test.describe("flush_interval_ms", () => {
  // The Remote Config arrives after init has started the first flush timer, which is left to fire
  // after the interval of the Options or the default. Every firing after it comes `applied` ms later.
  for (const [received, options, first, applied] of [
    ["2000", null, 5000, 2000],
    ["2000", "{ flushInterval: 3000 }", 3000, 2000], // a received value comes before the Option
    ["7000", "{ flushInterval: 3000 }", 3000, 7000],
    [null, "{ flushInterval: 3000 }", 3000, 3000], // not set remotely: the Option
    [null, null, 5000, 5000], // set nowhere: the built-in default
    ["1000", null, 5000, 1000],
    ["999", null, 5000, 1000],
    ["0", null, 5000, 1000],
    ["300000", null, 5000, 300000],
    ["300001", null, 5000, 300000],
    ["2500.0", null, 5000, 2500],
    // Not a whole number: the field is ignored, and the Option or the default applies
    ['"2000"', null, 5000, 5000],
    ['"2000"', "{ flushInterval: 3000 }", 3000, 3000],
    ["true", "{ flushInterval: 3000 }", 3000, 3000],
    ["2000.5", "{ flushInterval: 3000 }", 3000, 3000],
    ["null", "{ flushInterval: 3000 }", 3000, 3000],
  ]) {
    const answer = received === null ? "no value" : received;
    test(`${answer} received with ${options || "no Options"} flushes the buffer every ${applied} ms exactly, after the timer already running`, async ({
      page,
      server,
      pageOutput,
    }) => {
      const field = received === null ? "" : `, "flush_interval_ms": ${received}`;
      await page.clock.install({ time: 0 });
      await page.clock.pauseAt(1000);
      await openWith(page, server, `{ "version": 3${field} }`, initWith(options));
      await server.waitForEvent((event) => event.type === "start_session");

      // The timer init started: the page view is buffered until `first` ms after init
      await page.clock.runFor(first - 1);
      await page.waitForTimeout(250);
      expect(sent(server, "page_view")).toHaveLength(0);
      await page.clock.runFor(1);
      await expect.poll(() => sent(server, "page_view")).toHaveLength(1);

      // The firings scheduled since: each one `applied` ms after the one before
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

test("each value is decided on its own: a field of the wrong type and fields the Tag does not know leave the rest in effect, and no address changes", async ({
  page,
  server,
  pageOutput,
}) => {
  const elsewhere = "https://collector.example/";
  await openWith(
    page,
    server,
    {
      version: 7,
      predict_timeout_ms: "800", // a number given as text: ignored, the Option stays
      max_buffer_size: 20,
      sampling_rate: 0.5,
      api_url: elsewhere,
      event_address: elsewhere,
      dolphin_url: elsewhere,
      remote_config_url: elsewhere,
      API_URL: elsewhere,
      DOLPHIN_URL: elsewhere,
    },
    initWith("{ predictTimeout: 300, maxBufferSize: 40 }")
  );
  await server.waitForEvent((event) => event.type === "start_session");
  await page.waitForTimeout(300);

  await clickButton(page, 20);
  const forced = await server.waitForRequest("events", hasClicks, { timeoutMs: 1500 });
  expect(forced.json.events).toHaveLength(20);
  expect(forced.url).toBe(server.apiUrl);

  server.respond("predict", { hold: true });
  const { result } = await timedPredict(page);
  expect(result).toEqual(timedOutAfter(300));
  expect(server.requestsTo("predict")[0].url).toBe(`${server.dolphinUrl}/api/models/model-1/predict`);

  // Every request went where the built Tag sends it (a request to any other host fails the test)
  await page.waitForTimeout(300);
  expect(server.requestsTo("unknown")).toEqual([]);
  expect(pageOutput.lines).toEqual([]);
  expect(pageOutput.errors).toEqual([]);
});

test("a value missing from the answer leaves the Option in effect for that value only", async ({ page, server }) => {
  await openWith(page, server, { version: 5, predict_timeout_ms: 900 }, initWith("{ predictTimeout: 300, maxBufferSize: 40 }"));
  await server.waitForEvent((event) => event.type === "start_session");
  await page.waitForTimeout(300);

  await clickButton(page, 45);
  const forced = await server.waitForRequest("events", hasClicks, { timeoutMs: 1500 });
  expect(forced.json.events).toHaveLength(40);

  server.respond("predict", { hold: true });
  expect((await timedPredict(page)).result).toEqual(timedOutAfter(900));
});

test("an Organization with nothing set leaves the Options and the defaults as they are", async ({ page, server }) => {
  await openWith(page, server, { version: 0 }, initWith("{ maxBufferSize: 40 }"));
  await server.waitForEvent((event) => event.type === "start_session");
  await page.waitForTimeout(300);

  await clickButton(page, 45);
  const forced = await server.waitForRequest("events", hasClicks, { timeoutMs: 1500 });
  expect(forced.json.events).toHaveLength(40);

  server.respond("predict", { hold: true });
  expect((await timedPredict(page)).result).toEqual(timedOutAfter(500));
});

test.describe("a Remote Config that arrives while the page is open", () => {
  test("applies to the next predict call", async ({ page, server }) => {
    server.respond("remoteConfig", { hold: true });
    server.respond("predict", { hold: true });
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForRequest("remoteConfig");

    // Before it arrives: version 0 with nothing set, so the default
    const before = await timedPredict(page);
    expect(before.result).toEqual(timedOutAfter(500));

    await releaseRemoteConfig(page, server, { version: 4, predict_timeout_ms: 900 });

    const after = await timedPredict(page);
    expect(after.result).toEqual(timedOutAfter(900));
    expect(after.ms).toBeGreaterThanOrEqual(880);
    expect(after.ms).toBeLessThan(1900);
  });

  test("a max buffer size below the number of events buffered causes a flush on the next tracked event, not before", async ({
    page,
    server,
  }) => {
    server.respond("remoteConfig", { hold: true });
    // The flush timer is kept out of the way
    server.pagesInit(TOKEN, { flushInterval: 300000 });
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForEvent((event) => event.type === "start_session");
    // Until the button has been reported as appeared (800 ms after it came into view), so that
    // the next tracked event is the End User's
    await page.waitForTimeout(1500);

    await clickButton(page, 30);
    await releaseRemoteConfig(page, server, { version: 4, max_buffer_size: 10 });
    await page.waitForTimeout(500);
    expect(clicksIn(server.events())).toHaveLength(0);

    await clickButton(page, 1);
    const forced = await server.waitForRequest("events", hasClicks, { timeoutMs: 1500 });
    expect(clicksIn(forced.json.events)).toHaveLength(31);

    // From here on the buffer is checked against the new size
    await clickButton(page, 10);
    await server.waitForRequest("events", (r) => r !== forced && hasClicks(r), { timeoutMs: 1500 });
    expect(server.requestsTo("events").filter(hasClicks).map((r) => r.json.events.length)).toEqual([forced.json.events.length, 10]);
  });

  test("applies to the next scheduling of the flush timer; the timer already running is left to fire", async ({ page, server }) => {
    server.respond("remoteConfig", { hold: true });
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForEvent((event) => event.type === "start_session");

    // 2 seconds into the first 5-second timer, a flush interval of 1 second arrives
    await page.clock.runFor(2000);
    await releaseRemoteConfig(page, server, { version: 4, flush_interval_ms: 1000 });

    await page.clock.runFor(2999);
    await page.waitForTimeout(250);
    expect(sent(server, "page_view")).toHaveLength(0);
    await page.clock.runFor(1);
    await expect.poll(() => sent(server, "page_view")).toHaveLength(1);

    await clickButton(page, 1);
    await page.clock.runFor(999);
    await page.waitForTimeout(250);
    expect(sent(server, "click")).toHaveLength(0);
    await page.clock.runFor(1);
    await expect.poll(() => sent(server, "click")).toHaveLength(1);
  });
});

test.describe("latency_tracking_enabled", () => {
  /** Whether a predict on the page is followed by a latency report. */
  async function reportsLatency(page, server) {
    const before = server.requestsTo("latency").length;
    const result = await page.evaluate(() => MoveoOne.predict("model-1"));
    expect(result.status).toBe("success");
    await page.waitForTimeout(700);
    return server.requestsTo("latency").length > before;
  }

  // [the value as written in the answer, or null when the answer does not have the field; the Options; whether reports are sent]
  for (const [received, options, reported] of [
    ["true", "{ calculateLatency: false }", true], // a received value comes before the Option
    ["false", "{ calculateLatency: true }", false],
    ["false", null, false],
    ["true", null, true],
    [null, "{ calculateLatency: false }", false], // not set remotely: the Option
    [null, null, true], // set nowhere: on
    // Not true or false: the field is ignored, and the Option or the default applies
    ['"false"', null, true],
    ["0", null, true],
    ["null", null, true],
    ['"true"', "{ calculateLatency: false }", false],
    ["1", "{ calculateLatency: false }", false],
    // An Option that is not true or false is ignored as before
    [null, '{ calculateLatency: "false" }', true],
    [null, "{ calculateLatency: 0 }", true],
  ]) {
    const answer = received === null ? "no value" : received;
    test(`${answer} received with ${options || "no Options"}: a latency report is ${reported ? "sent" : "not sent"}`, async ({
      page,
      server,
      pageOutput,
    }) => {
      const field = received === null ? "" : `, "latency_tracking_enabled": ${received}`;
      await openWith(page, server, `{ "version": 3${field}, "predict_timeout_ms": 900 }`, initWith(options));

      expect(await reportsLatency(page, server)).toBe(reported);

      // The rest of the answer is in use whatever the field held
      server.respond("predict", { hold: true });
      expect(await page.evaluate(() => MoveoOne.predict("model-1"))).toEqual(timedOutAfter(900));
      expect(pageOutput.lines).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }

  test("a value that arrives while the page is open applies to the next predict", async ({ page, server }) => {
    server.respond("remoteConfig", { hold: true });
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForRequest("remoteConfig");
    expect(await reportsLatency(page, server)).toBe(true);

    await releaseRemoteConfig(page, server, { version: 4, latency_tracking_enabled: false });

    expect(await reportsLatency(page, server)).toBe(false);
  });
});
