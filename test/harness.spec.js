// The test harness itself: what the server records and plays back, what is captured from
// the page, and that one test cannot see another's Session, storage or requests.
const { test, expect, TOKEN } = require("./support/fixtures");

const PREDICT = "/api/models/model-1/predict";

/** fetch from the page, reporting the outcome and how long it took */
const fetchFromPage = (page, url, init) =>
  page.evaluate(
    async ([url, init]) => {
      const startedAt = performance.now();
      try {
        const response = await fetch(url, init);
        return { status: response.status, type: response.type, body: await response.text(), ms: performance.now() - startedAt };
      } catch (error) {
        return { failed: error.name, ms: performance.now() - startedAt };
      }
    },
    [url, init]
  );

test("the server records the address, method, Authorization header, body and time of each request the Tag sends", async ({ page, server }) => {
  const before = Date.now();
  await page.goto(`${server.siteOrigin}/quiet.html`);
  const request = await server.waitForRequest("events");

  expect(request.url).toBe(server.apiUrl);
  expect(request.method).toBe("POST");
  expect(request.authorization).toBe(TOKEN);
  expect(JSON.parse(request.body).events[0].type).toBe("start_session");
  expect(request.json.events[0].type).toBe("start_session");
  expect(request.time).toBeGreaterThanOrEqual(before);
  expect(request.time).toBeLessThanOrEqual(Date.now());
});

test("the End User IP request is answered by the server, which can be told what to answer", async ({ page, server }) => {
  server.respond("ip", { body: { ip: "198.51.100.9" } });
  await page.goto(`${server.siteOrigin}/quiet.html`);

  const start = await server.waitForEvent((event) => event.type === "start_session");

  expect(start.additionalMeta.ipAddress).toBe("198.51.100.9");
  expect(server.requestsTo("ip").map((request) => request.url)).toEqual(["https://api.moveo.one/api/my-ip"]);
});

test("a dropped IP request still starts the Session, with the address unknown", async ({ page, server }) => {
  server.respond("ip", { drop: true });
  await page.goto(`${server.siteOrigin}/quiet.html`);

  const start = await server.waitForEvent((event) => event.type === "start_session");

  expect(start.additionalMeta.ipAddress).toBe("Unknown");
});

test.describe("playing back configured responses", () => {
  test.beforeEach(async ({ page, server }) => {
    await page.goto(`${server.siteOrigin}/blank.html`);
  });

  test("an error status with a body", async ({ page, server }) => {
    server.respond("predict", { status: 503, body: { detail: "busy" } });

    const outcome = await fetchFromPage(page, server.dolphinUrl + PREDICT, { method: "POST" });

    expect(outcome).toMatchObject({ status: 503, body: '{"detail":"busy"}' });
  });

  test("a delayed response", async ({ page, server }) => {
    server.respond("predict", { delayMs: 400, body: "late" });

    const outcome = await fetchFromPage(page, server.dolphinUrl + PREDICT, { method: "POST" });

    expect(outcome).toMatchObject({ status: 200, body: "late" });
    expect(outcome.ms).toBeGreaterThanOrEqual(390);
  });

  test("a response held until it is released", async ({ page, server }) => {
    server.respond("predict", { hold: true });

    const pending = fetchFromPage(page, server.dolphinUrl + PREDICT, { method: "POST" });
    await server.waitForRequest("predict");
    await page.waitForTimeout(600);
    server.release("predict", { status: 200, body: "released" });
    const outcome = await pending;

    expect(outcome).toMatchObject({ status: 200, body: "released" });
    expect(outcome.ms).toBeGreaterThanOrEqual(590);
  });

  test("a redirect to another address", async ({ page, server }) => {
    server.respond("predict", { redirectTo: `${server.dolphinUrl}/health`, status: 307 });

    const notFollowed = await fetchFromPage(page, server.dolphinUrl + PREDICT, { redirect: "manual" });
    const followed = await fetchFromPage(page, server.dolphinUrl + PREDICT);

    expect(notFollowed.type).toBe("opaqueredirect");
    expect(followed).toMatchObject({ status: 200, body: '{"status":"ok"}' });
    expect(server.requestsTo("health")).toHaveLength(1);
  });

  test("a dropped connection", async ({ page, server }) => {
    server.respond("predict", { drop: true });

    const outcome = await fetchFromPage(page, server.dolphinUrl + PREDICT, { method: "POST" });

    expect(outcome.failed).toBe("TypeError");
    expect(server.requestsTo("predict")).toHaveLength(1);
  });

  test("a different response for each successive request", async ({ page, server }) => {
    server.respond("predict", [{ status: 500 }, { status: 200, body: "second" }]);

    const statuses = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await fetchFromPage(page, server.dolphinUrl + PREDICT, { method: "POST" })).status);
    }

    expect(statuses).toEqual([500, 200, 200]);
  });
});

test("every console line, uncaught error and unhandled promise rejection of the page is captured", async ({ page, server, pageOutput }) => {
  await page.goto(`${server.siteOrigin}/blank.html`);

  await page.evaluate(() => {
    console.log("a line");
    console.warn("a warning", 42);
    setTimeout(() => {
      throw new Error("uncaught in a timer");
    }, 0);
    Promise.reject(new Error("nobody handled this"));
  });

  await expect.poll(() => pageOutput.errors.map((error) => error.message).sort()).toEqual(["nobody handled this", "uncaught in a timer"]);
  expect(pageOutput.lines).toEqual([
    { type: "log", text: "a line" },
    { type: "warning", text: "a warning 42" },
  ]);
});

test.describe("isolation between tests", () => {
  // Same worker, one after the other: whichever runs second would see what the first left behind
  test.describe.configure({ mode: "serial" });

  for (const name of ["one test", "the next test"]) {
    test(`${name} starts with empty storage and an empty server, and gets a Session of its own`, async ({ page, server }) => {
      expect(server.requests).toEqual([]);
      await page.goto(`${server.siteOrigin}/blank.html`);
      expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);

      await page.goto(`${server.siteOrigin}/quiet.html`);
      const start = await server.waitForEvent((event) => event.type === "start_session");

      expect(start.additionalMeta.returningVisitor).toBe(false);
      expect(await page.evaluate(() => localStorage.getItem("moveo-session-id"))).toBe(start.sId);
    });
  }
});
