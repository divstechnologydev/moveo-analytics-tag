// Remote Config: the request `MoveoOne.init` starts for it, when that request is made, and
// that tracking and `predict` go on without it.
const { test, expect, TOKEN } = require("./support/fixtures");
const { clickButton, hasClicks, predictTimeoutOf } = require("./support/end-user");
const { forgetSavedCopyOnceWritten } = require("./support/remote-config");
const { buildTag } = require("./support/build-tag");
const path = require("node:path");

const TAG_SOURCE = path.join(__dirname, "..", "src", "moveo-one.js");

test.describe("the request", () => {
  test("init starts one GET for the Remote Config, on the origin events go to, with the Token, the platform and the library version", async ({
    page,
    server,
    pageOutput,
  }) => {
    await page.goto(`${server.siteOrigin}/quiet.html`);
    const request = await server.waitForRequest("remoteConfig");
    const libVersion = await page.evaluate(() => MoveoOne.getLibVersion());

    expect(new URL(server.remoteConfigUrl).origin).toBe(new URL(server.apiUrl).origin);
    expect(request.url).toBe(`${server.remoteConfigUrl}?platform=tag&lib_version=${libVersion}`);
    expect(request.method).toBe("GET");
    expect(request.authorization).toBe(TOKEN);
    expect(request.body).toBe("");

    // Answered: nothing more is asked in this Launch, not even where a retry would have come
    await page.waitForTimeout(6500);
    expect(server.requestsTo("remoteConfig")).toHaveLength(1);
    expect(pageOutput.lines).toEqual([]);
    expect(pageOutput.errors).toEqual([]);
  });

  test("the request carries no cookies", async ({
    page,
    context,
    server,
    tagBuild,
  }, testInfo) => {
    // A Tag whose Event Service is on the website's own origin: the one place a browser would
    // send the website's cookies along by itself.
    const eventsPath = new URL(server.apiUrl).pathname;
    server.serveTag(
      buildTag({
        sourceFile: TAG_SOURCE,
        apiUrl: `${server.siteOrigin}${eventsPath}`,
        dolphinUrl: server.dolphinUrl,
        minify: tagBuild === "minified",
        outFile: testInfo.outputPath("tag-on-the-site-origin.js"),
      })
    );
    await context.addCookies([{ name: "visitor", value: "42", url: server.siteOrigin }]);
    const remoteConfigRequests = () => server.requestsTo("remoteConfig");

    await page.goto(`${server.siteOrigin}/quiet.html`);
    const first = await server.waitForRequest("remoteConfig");
    await page.waitForTimeout(300);
    // The cookie is there to be sent: the event request, which the Tag sends as before, carries it
    expect((await server.waitForRequest("events")).headers.cookie).toBe("visitor=42");
    expect(new URL(first.url).origin).toBe(server.siteOrigin);
    expect(first.headers.cookie).toBeUndefined();

    await forgetSavedCopyOnceWritten(page);
    await page.reload();
    await expect.poll(() => remoteConfigRequests().length).toBe(2);
    expect(remoteConfigRequests()[1].headers.cookie).toBeUndefined();
  });

  test("the request is not answered from the browser's HTTP cache and its answer is not kept in it", async ({ browser, server }) => {
    // The browser turns its HTTP cache off for a page whose requests are intercepted, as those of
    // the `page` fixture are. This page is not intercepted. To keep it on this machine all the
    // same, its End User is already in a Session, so the Tag has no IP address to ask for.
    const context = await browser.newContext();
    await context.addInitScript(() => {
      localStorage.setItem("moveo-session-id", "3f0c1d2e-0000-4000-8000-000000000001");
      localStorage.setItem("moveo-session-timestamp", Date.now().toString());
      localStorage.setItem("moveo-last-path", "/quiet.html");
    });
    const page = await context.newPage();
    // An answer the browser is free to keep and reuse for an hour
    server.respond("remoteConfig", { body: { version: 0 }, headers: { "Cache-Control": "public, max-age=3600" } });
    const asked = () => server.requestsTo("remoteConfig").length;
    /** A request from the page that takes the answer from the HTTP cache if it is there. */
    const askCacheFirst = (url) => page.evaluate((url) => fetch(url, { cache: "force-cache" }).then((response) => response.text()), url);

    try {
      await page.goto(`${server.siteOrigin}/quiet.html`);
      const first = await server.waitForRequest("remoteConfig");
      await page.waitForTimeout(300);

      // Not kept: the answer to the Tag's request is not in the cache, so the server is asked
      await askCacheFirst(first.url);
      expect(asked()).toBe(2);
      // The cache does work here: that answer was kept, and asking again does not reach the server
      await askCacheFirst(first.url);
      expect(asked()).toBe(2);

      // Not answered from it: the Tag of the next Launch, with no Saved Copy, asks the server although an answer is kept
      await forgetSavedCopyOnceWritten(page);
      await page.reload();
      await expect.poll(asked).toBe(3);
      expect(server.requestsTo("ip")).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("init returns the instance at once, and tracking and predict go on while the answer is held back", async ({
    page,
    server,
    pageOutput,
  }) => {
    server.respond("remoteConfig", { hold: true });
    server.pagesRun(
      `window.moveo = MoveoOne.init("${TOKEN}"); window.returnedAtOnce = window.moveo === MoveoOne.instance && typeof window.moveo.track === "function";`
    );
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForRequest("remoteConfig");

    expect(await page.evaluate(() => window.returnedAtOnce)).toBe(true);
    await server.waitForEvent((event) => event.type === "start_session");
    await clickButton(page, 100);
    const full = await server.waitForRequest("events", hasClicks, { timeoutMs: 1500 });
    expect(full.json.events).toHaveLength(100);
    const prediction = await page.evaluate(() => MoveoOne.predict("model-1"));
    expect(prediction).toMatchObject({ success: true, status: "success" });

    expect(server.requestsTo("remoteConfig")).toHaveLength(1);
    expect(pageOutput.errors).toEqual([]);
  });

  test("a Tag whose built-in event address is not an address asks for no Remote Config and tracks as before", async ({
    page,
    server,
    pageOutput,
    tagBuild,
  }, testInfo) => {
    // A path alone is no address to take an origin from. The browser still resolves it against
    // the page for the event request, which so reaches this server from the page's own origin.
    const eventsPath = new URL(server.apiUrl).pathname;
    server.serveTag(
      buildTag({
        sourceFile: TAG_SOURCE,
        apiUrl: eventsPath,
        dolphinUrl: server.dolphinUrl,
        minify: tagBuild === "minified",
        outFile: testInfo.outputPath("tag-without-event-address.js"),
      })
    );

    await page.goto(`${server.siteOrigin}/quiet.html`);
    const start = await server.waitForRequest("events");
    expect(start.url).toBe(`${server.siteOrigin}${eventsPath}`);
    expect(start.json.events[0].type).toBe("start_session");
    expect(await page.evaluate(() => window.moveo === MoveoOne.instance && !!window.moveo)).toBe(true);
    expect(await page.evaluate(() => MoveoOne.predict("model-1"))).toMatchObject({ status: "success" });

    await page.waitForTimeout(6500);
    expect(server.requestsTo("remoteConfig")).toEqual([]);
    expect(pageOutput.lines).toEqual([]);
    expect(pageOutput.errors).toEqual([]);
  });
});

test.describe("when it is fetched", () => {
  test("a second MoveoOne.init starts no request", async ({ page, server }) => {
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForRequest("remoteConfig");

    const same = await page.evaluate(() => MoveoOne.init("another-token", { predictTimeout: 900 }) === window.moveo);
    await page.waitForTimeout(500);

    expect(same).toBe(true);
    expect(server.requestsTo("remoteConfig").map((request) => request.authorization)).toEqual([TOKEN]);
  });

  // Each of these starts a Launch. Whether a Launch with a Saved Copy fetches is in saved-copy.spec.js.
  test("a reload, a move to another page of the website and a new tab each make one request when there is no Saved Copy", async ({
    page,
    context,
    server,
  }) => {
    const requests = () => server.requestsTo("remoteConfig").length;

    await page.goto(`${server.siteOrigin}/site/index.html`);
    await expect.poll(requests).toBe(1);

    await forgetSavedCopyOnceWritten(page);
    await page.reload();
    await expect.poll(requests).toBe(2);

    await forgetSavedCopyOnceWritten(page);
    await page.click("#nav-about");
    await expect(page).toHaveTitle("About Orchard Supplies");
    await expect.poll(requests).toBe(3);

    const tab = await context.newPage();
    await tab.goto(`${server.siteOrigin}/site/index.html`);
    await expect.poll(requests).toBe(4);

    await page.waitForTimeout(500);
    expect(requests()).toBe(4);
  });

  test("route changes in a single-page app make no request", async ({ page, server }) => {
    await page.goto(`${server.siteOrigin}/app/`);
    await server.waitForRequest("remoteConfig");

    await page.click("#go-plots"); // history.pushState
    await page.click("#go-settings"); // history.replaceState
    await page.goBack(); // popstate
    await expect(page).toHaveURL(`${server.siteOrigin}/app/`);
    await page.waitForTimeout(500);

    expect(server.requestsTo("remoteConfig")).toHaveLength(1);
  });

  // The browser the tests drive keeps no back/forward cache and its tab cannot be hidden, so the
  // page is told what a browser tells it at those moments. A listener that fetched would answer.
  test("a tab hidden and shown again, a page restored from the back/forward cache, focus and connectivity make no request", async ({
    page,
    server,
  }) => {
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForRequest("remoteConfig");
    await page.waitForTimeout(300);

    await page.evaluate(() => {
      const visibility = (state) => {
        Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
        Object.defineProperty(document, "hidden", { value: state === "hidden", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      };
      visibility("hidden");
      visibility("visible");
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await page.waitForTimeout(500);

    expect(server.requestsTo("remoteConfig")).toHaveLength(1);
  });
});

test.describe("failure and retry", () => {
  // The retry delay and the time limit are the Tag's real ones, so these tests wait for them
  test.setTimeout(60000);

  const RECEIVED = { version: 2, predict_timeout_ms: 900 };
  const LONGER_THAN_THE_RETRY_DELAY = 6500;

  /** Opens the quiet page, where the Integrator set a predict timeout of 300 ms, with the Remote Config route answering `responses`. */
  async function openAnswering(page, server, responses) {
    server.respond("remoteConfig", responses);
    server.pagesInit(TOKEN, { predictTimeout: 300 });
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForRequest("remoteConfig");
  }

  const secondRequest = (server, timeoutMs = 8000) =>
    server.waitForRequest("remoteConfig", (request) => request !== server.requestsTo("remoteConfig")[0], { timeoutMs });

  const elsewhere = (server) => `${new URL(server.dolphinUrl).origin}/dolphin/elsewhere`;

  for (const [name, failure] of [
    ["no response from the network", () => ({ drop: true })],
    ["a 500 status", () => ({ status: 500, body: RECEIVED })],
    ["a 503 status", () => ({ status: 503, body: "Service Unavailable" })],
    ["a redirect", (server) => ({ redirectTo: elsewhere(server), status: 302 })],
  ]) {
    test(`after ${name} the fetch is retried once, 5 seconds later, and nothing waits for it`, async ({ page, server, pageOutput }) => {
      await openAnswering(page, server, [failure(server), { body: RECEIVED }]);
      const [first] = server.requestsTo("remoteConfig");

      // Before the retry: the values the Tag had, and tracking and predict as usual
      await server.waitForEvent((event) => event.type === "start_session");
      expect(await predictTimeoutOf(page, server)).toBe(300);
      await clickButton(page, 100);
      await server.waitForRequest("events", hasClicks, { timeoutMs: 1500 });
      expect(server.requestsTo("remoteConfig")).toHaveLength(1);

      const second = await secondRequest(server);
      expect(second.time - first.time).toBeGreaterThanOrEqual(4900);
      expect(second.time - first.time).toBeLessThan(7000);
      expect(second.url).toBe(first.url);
      expect(second.authorization).toBe(TOKEN);

      // The retry was answered: its values are in use, and nothing more is asked
      await expect.poll(() => predictTimeoutOf(page, server)).toBe(900);
      await page.waitForTimeout(LONGER_THAN_THE_RETRY_DELAY);
      expect(server.requestsTo("remoteConfig")).toHaveLength(2);
      expect(server.requestsTo("unknown")).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }

  test("a request not answered within 10 seconds is abandoned and retried once, 5 seconds later", async ({ page, server, pageOutput }) => {
    await openAnswering(page, server, [{ hold: true }, { body: RECEIVED }]);
    const [first] = server.requestsTo("remoteConfig");

    const second = await secondRequest(server, 20000);
    expect(second.time - first.time).toBeGreaterThanOrEqual(14900);
    expect(second.time - first.time).toBeLessThan(17500);

    await expect.poll(() => predictTimeoutOf(page, server)).toBe(900);
    expect(pageOutput.errors).toEqual([]);
  });

  test("the 10 seconds are for the whole request: a body that arrives later is not used", async ({ page, server, pageOutput }) => {
    // The status and headers come at once; the body, with a value in it, 12 seconds later
    await openAnswering(page, server, [{ body: RECEIVED, bodyDelayMs: 12000 }, { body: { version: 2 } }]);
    const [first] = server.requestsTo("remoteConfig");

    const second = await secondRequest(server, 20000);
    expect(second.time - first.time).toBeGreaterThanOrEqual(14900);
    expect(second.time - first.time).toBeLessThan(17500);

    await page.waitForTimeout(300);
    expect(await predictTimeoutOf(page, server)).toBe(300);
    expect(pageOutput.errors).toEqual([]);
  });

  for (const [name, failure] of [
    ["a 503 status", () => ({ status: 503 })],
    ["no response from the network", () => ({ drop: true })],
    ["a redirect", (server) => ({ redirectTo: elsewhere(server), status: 307 })],
  ]) {
    test(`a retry that fails with ${name} is not retried again, and the values the Tag had stay`, async ({ page, server, pageOutput }) => {
      await openAnswering(page, server, failure(server));

      await secondRequest(server);
      await page.waitForTimeout(LONGER_THAN_THE_RETRY_DELAY);

      expect(server.requestsTo("remoteConfig")).toHaveLength(2);
      // The address a redirect pointed to was never asked
      expect(server.requestsTo("unknown")).toEqual([]);
      expect(await predictTimeoutOf(page, server)).toBe(300);
      expect(await page.evaluate(() => window.moveo === MoveoOne.instance && !!window.moveo)).toBe(true);
      expect(pageOutput.errors).toEqual([]);
    });
  }

  test("a retry that is not answered within 10 seconds is not retried again", async ({ page, server, pageOutput }) => {
    await openAnswering(page, server, [{ status: 503 }, { hold: true }]);

    await secondRequest(server);
    await page.waitForTimeout(10000 + LONGER_THAN_THE_RETRY_DELAY);

    expect(server.requestsTo("remoteConfig")).toHaveLength(2);
    expect(await predictTimeoutOf(page, server)).toBe(300);
    expect(pageOutput.errors).toEqual([]);
  });

  for (const [name, answer] of [
    ["a 400 status", { status: 400, body: RECEIVED }],
    ["a rejected Token (401)", { status: 401, body: { detail: "Unauthorized" } }],
    ["a 403 status", { status: 403, body: RECEIVED }],
    ["a 404 status", { status: 404, body: "Not found" }],
    ["a 429 status", { status: 429, body: RECEIVED }],
    ["a 201 status", { status: 201, body: RECEIVED }],
    ["a body that is not JSON", { body: "<html><body>Maintenance</body></html>" }],
    ["an empty body", { body: "" }],
    ["a JSON body cut short", { body: '{ "version": 2, "predict_timeout_ms": 900' }],
    ["a JSON list", { body: `[${JSON.stringify(RECEIVED)}]` }],
    ["a JSON null", { body: "null" }],
    ["a JSON number", { body: "900" }],
    ["a JSON text", { body: '"predict_timeout_ms"' }],
  ]) {
    test(`${name} is not retried, and the values the Tag had stay`, async ({ page, server, pageOutput }) => {
      await openAnswering(page, server, answer);

      await page.waitForTimeout(LONGER_THAN_THE_RETRY_DELAY);

      expect(server.requestsTo("remoteConfig")).toHaveLength(1);
      expect(await predictTimeoutOf(page, server)).toBe(300);
      expect(await page.evaluate(() => window.moveo === MoveoOne.instance && !!window.moveo)).toBe(true);
      expect(pageOutput.errors).toEqual([]);
    });
  }
});
