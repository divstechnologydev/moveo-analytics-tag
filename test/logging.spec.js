// What the Tag prints to the console: nothing while logging is off, its log while logging is on.
// Logging is on when the Remote Config says so, otherwise when the `logging` key of init does.
const { test, expect, TOKEN } = require("./support/fixtures");
const { clickButton } = require("./support/end-user");
const { openWith, releaseRemoteConfig, initWith } = require("./support/remote-config");
const { buildTag } = require("./support/build-tag");
const path = require("node:path");

/** The text of every line the page printed. */
const printed = (pageOutput) => pageOutput.lines.map((line) => line.text);

test("the Tag prints nothing while an End User browses a website", async ({ page, server, pageOutput }) => {
  await page.goto(`${server.siteOrigin}/site/index.html`);
  await server.waitForEvent((event) => event.type === "start_session");
  await page.click("#add-to-cart");
  await page.click("#nav-about");
  await server.waitForEvent((event) => event.prop.eA === "page_view" && event.prop.eV === "/site/about.html");
  await page.evaluate(() => MoveoOne.predict("model-1"));
  // Long enough for a 5-second flush and its answer
  await page.waitForTimeout(5500);

  expect(pageOutput.lines).toEqual([]);
  expect(pageOutput.errors).toEqual([]);
});

test("an unknown init key still prints its warning", async ({ page, server, pageOutput }) => {
  server.pagesInit(TOKEN, { colour: "blue" });
  await page.goto(`${server.siteOrigin}/quiet.html`);
  await server.waitForEvent((event) => event.type === "start_session");

  expect(pageOutput.lines).toEqual([
    { type: "warning", text: expect.stringMatching(/^MoveoOne: Invalid meta field "colour" ignored\. Allowed fields: /) },
  ]);
  expect(pageOutput.errors).toEqual([]);
});

/** Opens the quiet page with `options` given to init and resolves once the Session has started. */
async function openQuiet(page, server, options) {
  server.pagesInit(TOKEN, options);
  await page.goto(`${server.siteOrigin}/quiet.html`);
  await server.waitForEvent((event) => event.type === "start_session");
}

/** One click and the flush that sends it, with a flush interval of 1 second: the Tag logs both when logging is on. */
async function clickAndFlush(page) {
  await clickButton(page, 1);
  await page.waitForTimeout(1500);
}

const settingsLine = ({ version, predictTimeout, logging, latency }) =>
  `MoveoOne: Remote Config version ${version}. Latency tracking: ${latency}. Predict timeout: ${predictTimeout}. ` +
  `Max buffer size: 100 events (default). Flush interval: 1000ms (Option). Logging: ${logging}.`;

test.describe("the logging key of init", () => {
  test("logging: true makes the Tag print its log, and is not an unknown key", async ({ page, server, pageOutput }) => {
    await openQuiet(page, server, { logging: true, flushInterval: 1000 });
    await clickAndFlush(page);

    expect(printed(pageOutput)).toContainEqual(expect.stringMatching(/^MoveoOne: Sending \d+ events?$/));
    expect(printed(pageOutput)).toContain("MoveoOne: Click tracked");
    expect(printed(pageOutput).filter((text) => text.includes("Invalid meta field"))).toEqual([]);
    expect(pageOutput.errors).toEqual([]);
  });

  for (const given of ['"true"', "1", "null", "{}"]) {
    test(`logging: ${given} is ignored: the Tag prints nothing, not even a warning about the key`, async ({ page, server, pageOutput }) => {
      server.pagesRun(`window.moveo = MoveoOne.init("${TOKEN}", { logging: ${given}, flushInterval: 1000 });`);
      await page.goto(`${server.siteOrigin}/quiet.html`);
      await server.waitForEvent((event) => event.type === "start_session");
      await clickAndFlush(page);

      expect(pageOutput.lines).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }

  for (const logging of [true, undefined]) {
    test(`the warnings init always prints are the same with logging ${logging ? "on" : "off"}`, async ({ page, server, pageOutput }) => {
      await openQuiet(page, server, { colour: "blue", libVersion: "9.9.9", logging });
      const libVersion = await page.evaluate(() => MoveoOne.getLibVersion());

      expect(pageOutput.lines.filter((line) => line.type === "warning")).toEqual([
        {
          type: "warning",
          text:
            'MoveoOne: Invalid meta field "colour" ignored. Allowed fields: appVersion, calculateLatency, predictTimeout, ' +
            "maxBufferSize, flushInterval, logging, remoteConfigEnabled. Note: libVersion is automatically included.",
        },
        {
          type: "warning",
          text: `MoveoOne: libVersion is automatically set to "${libVersion}" and cannot be overridden by client code.`,
        },
      ]);
      if (!logging) expect(pageOutput.lines).toHaveLength(2);
    });
  }

  test("an Option that was clamped or ignored is logged", async ({ page, server, pageOutput }) => {
    await openQuiet(page, server, { logging: true, predictTimeout: 99, flushInterval: 300001, maxBufferSize: "big", calculateLatency: "no" });

    expect(printed(pageOutput)).toEqual(
      expect.arrayContaining([
        "MoveoOne: Option predictTimeout: 99 is outside 100 to 5000, using 100",
        "MoveoOne: Option flushInterval: 300001 is outside 1000 to 300000, using 300000",
        "MoveoOne: Option maxBufferSize ignored: not a whole number",
        "MoveoOne: Option calculateLatency ignored: not true or false",
      ])
    );
  });

  test("an Option used as given is not logged as clamped or ignored", async ({ page, server, pageOutput }) => {
    await openQuiet(page, server, { logging: true, predictTimeout: 100, flushInterval: 300000, maxBufferSize: 10, calculateLatency: false });

    expect(printed(pageOutput).filter((text) => text.startsWith("MoveoOne: Option "))).toEqual([]);
  });
});

test("an Option that was clamped or ignored is logged again when the Remote Config turns logging on", async ({ page, server, pageOutput }) => {
  server.respond("remoteConfig", { hold: true });
  await openQuiet(page, server, { predictTimeout: 99, maxBufferSize: "big" });
  expect(pageOutput.lines).toEqual([]);

  await releaseRemoteConfig(page, server, { version: 2, logging_enabled: true });

  // The first lines of the log; whatever the Tag does next is logged after them
  expect(printed(pageOutput).slice(0, 4)).toEqual([
    "MoveoOne: Remote Config version 2 received.",
    "MoveoOne: Option predictTimeout: 99 is outside 100 to 5000, using 100",
    "MoveoOne: Option maxBufferSize ignored: not a whole number",
    "MoveoOne: Remote Config version 2. Latency tracking: on (default). Predict timeout: 100ms (Option). " +
      "Max buffer size: 100 events (default). Flush interval: 5000ms (default). Logging: on (Remote Config).",
  ]);
});

test("a Tag whose built-in event address is not an address logs that it asks for no Remote Config", async ({
  page,
  server,
  pageOutput,
  tagBuild,
}, testInfo) => {
  server.serveTag(
    buildTag({
      sourceFile: path.join(__dirname, "..", "src", "moveo-one.js"),
      apiUrl: new URL(server.apiUrl).pathname, // a path alone is no address to take an origin from
      dolphinUrl: server.dolphinUrl,
      minify: tagBuild === "minified",
      outFile: testInfo.outputPath("tag-without-event-address.js"),
    })
  );
  server.pagesInit(TOKEN, { logging: true });
  await page.goto(`${server.siteOrigin}/quiet.html`);
  await server.waitForRequest("events");

  expect(printed(pageOutput)).toContain("MoveoOne: Remote Config not fetched: the built-in event address cannot be read as an address.");
  expect(server.requestsTo("remoteConfig")).toEqual([]);
});

test.describe("the values in effect", () => {
  test("are logged with their sources once at init and again when a Remote Config is received", async ({ page, server, pageOutput }) => {
    server.respond("remoteConfig", { hold: true });
    server.pagesInit(TOKEN, { logging: true, flushInterval: 1000, predictTimeout: 800 });
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForRequest("remoteConfig");
    await page.waitForTimeout(300);

    const isSettings = (text) => text.startsWith("MoveoOne: Remote Config version");
    expect(printed(pageOutput).filter(isSettings)).toEqual([
      settingsLine({ version: 0, predictTimeout: "800ms (Option)", logging: "on (Option)", latency: "on (default)" }),
    ]);

    await releaseRemoteConfig(page, server, { version: 3, predict_timeout_ms: 900, latency_tracking_enabled: false });

    expect(printed(pageOutput).filter(isSettings)).toEqual([
      settingsLine({ version: 0, predictTimeout: "800ms (Option)", logging: "on (Option)", latency: "on (default)" }),
      "MoveoOne: Remote Config version 3 received.",
      settingsLine({ version: 3, predictTimeout: "900ms (Remote Config)", logging: "on (Option)", latency: "off (Remote Config)" }),
    ]);
  });
});

test.describe("logging_enabled in the Remote Config", () => {
  test("true turns the log on from the moment the answer arrives, with nothing set in code", async ({ page, server, pageOutput }) => {
    server.respond("remoteConfig", { hold: true });
    await openQuiet(page, server, { flushInterval: 1000 });
    await clickAndFlush(page);
    expect(pageOutput.lines).toEqual([]);

    await releaseRemoteConfig(page, server, { version: 2, logging_enabled: true });
    await clickAndFlush(page);

    expect(printed(pageOutput)).toEqual([
      "MoveoOne: Remote Config version 2 received.",
      settingsLine({ version: 2, predictTimeout: "500ms (default)", logging: "on (Remote Config)", latency: "on (default)" }),
      "MoveoOne: Click tracked",
      "MoveoOne: Sending 1 event",
    ]);
  });

  test("false turns the log off from the moment the answer arrives, with logging: true in code", async ({ page, server, pageOutput }) => {
    server.respond("remoteConfig", { hold: true });
    await openQuiet(page, server, { logging: true, flushInterval: 1000 });
    await clickAndFlush(page);
    expect(printed(pageOutput)).toContain("MoveoOne: Click tracked");
    const before = pageOutput.lines.length;

    await releaseRemoteConfig(page, server, { version: 2, logging_enabled: false });
    await clickAndFlush(page);

    expect(pageOutput.lines).toHaveLength(before);
  });

  for (const received of ['"true"', "1", "null", "[true]"]) {
    test(`${received} is ignored without discarding the rest of the answer`, async ({ page, server, pageOutput }) => {
      const answer = `{ "version": 5, "logging_enabled": ${received}, "predict_timeout_ms": 900 }`;

      // With nothing set in code, logging stays off
      await openWith(page, server, answer, initWith("{ flushInterval: 1000 }"));
      await clickAndFlush(page);
      expect(pageOutput.lines).toEqual([]);

      // With logging: true in code it stays on, and the log shows the rest was taken in
      await openWith(page, server, answer, initWith("{ logging: true, flushInterval: 1000 }"));
      expect(printed(pageOutput)).toContain(
        settingsLine({ version: 5, predictTimeout: "900ms (Remote Config)", logging: "on (Option)", latency: "on (default)" })
      );
    });
  }
});

test.describe("what the log holds", () => {
  const SECRET_TOKEN = "tok-9f3a7c21e5";

  /** An End User's visit to the website that touches every kind of tracked event the pages offer. */
  async function browse(page, server) {
    await page.goto(`${server.siteOrigin}/site/index.html`);
    await server.waitForEvent((event) => event.type === "start_session");
    await page.click("#add-to-cart");
    await page.selectOption("#topic", "harvest");
    await page.fill("#note", "ladders for cherry trees");
    await page.press("#note", "Tab");
    await page.evaluate(() => {
      document.body.insertAdjacentHTML(
        "beforeend",
        '<a id="catalogue" href="/files/catalogue-2026.pdf" download>Download the catalogue</a>' +
          '<a id="partner" href="https://partner.example/offers?code=SPRING" target="_blank">Partner offers</a>'
      );
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      // Tracked at once; the browser is kept from leaving the page
      for (const id of ["catalogue", "partner"]) {
        const link = document.getElementById(id);
        link.addEventListener("click", (event) => event.preventDefault());
        link.click();
      }
    });
    await page.evaluate(() => MoveoOne.predict("model-1"));
    await page.waitForTimeout(1500); // a flush, and the answers to everything sent
    await page.click("#nav-about");
    await server.waitForEvent((event) => event.prop.sc === "/site/about.html");
    await page.click("#contact");
    await page.waitForTimeout(1500);
  }

  /** Every value of an event the Tag sent, long enough not to be part of a log line by chance. */
  const eventValues = (server) => [...new Set(server.events().map((event) => String(event.prop.eV)).filter((value) => value.length > 3))];

  for (const [name, failing] of [
    ["answered", {}],
    ["refused with a 500 status", { status: 500, body: "Internal Server Error" }],
    ["given no answer", { drop: true }],
  ]) {
    test(`with logging on and every request ${name}, each line is one text without the Token or the value of any event`, async ({
      page,
      server,
      pageOutput,
    }) => {
      // Chrome itself reports each failed request in the console; those lines are not the Tag's
      const byTheBrowser = (message) => message.text().startsWith("Failed to load resource: ");
      const messages = [];
      page.on("console", (message) => byTheBrowser(message) || messages.push(message));
      server.pagesInit(SECRET_TOKEN, { logging: true, flushInterval: 1000 });
      if (name !== "answered") {
        for (const route of ["events", "remoteConfig", "health", "predict", "latency", "ip"]) server.respond(route, failing);
      }

      await browse(page, server);

      const lines = messages.map((message) => message.text());
      const values = eventValues(server);
      expect(values).toEqual(expect.arrayContaining(["Add to cart", "ladders for cherry trees", "https://partner.example/offers?code=SPRING"]));
      expect(lines.length).toBeGreaterThan(10);
      expect(lines.filter((text) => text.includes(SECRET_TOKEN))).toEqual([]);
      expect(lines.filter((text) => values.some((value) => text.includes(value)))).toEqual([]);
      expect(lines.filter((text) => !text.startsWith("MoveoOne: ") || text.includes("[object"))).toEqual([]);
      expect([...new Set(messages.map((message) => `${message.type()} with ${message.args().length} argument`))]).toEqual(["log with 1 argument"]);
      expect(pageOutput.errors).toEqual([]);
    });
  }

  test("the number of events sent is printed where the events were, and a failed request by its HTTP status or its error's message", async ({
    page,
    server,
    pageOutput,
  }) => {
    server.respond("events", [{ status: 200, body: {} }, { status: 500, body: "Internal Server Error" }, { drop: true }]);
    server.respond("latency", { status: 503, body: "Service Unavailable" });
    await openQuiet(page, server, { logging: true, flushInterval: 1000 });
    await page.waitForTimeout(1500); // the first flush, answered

    await clickButton(page, 3);
    await page.waitForTimeout(1200);
    await clickButton(page, 2);
    await page.waitForTimeout(1200);
    await page.evaluate(() => MoveoOne.predict("model-1"));
    await page.waitForTimeout(500);

    const lines = printed(pageOutput);
    expect(lines).toContain("MoveoOne: Sending 3 events");
    expect(lines).toContain("MoveoOne: Sending 2 events");
    expect(lines).toContain("MoveoOne: Failed to send events: HTTP status 500");
    expect(lines).toContain("MoveoOne: Failed to send events: Failed to fetch");
    expect(lines).toContain("MoveoOne: Failed to send latency data: HTTP status 503");
  });

  test("a Token the browser quotes in an error is not printed", async ({ page, server, pageOutput }) => {
    // A Token that cannot be sent as a header: every request with it is refused by the browser
    const token = `${SECRET_TOKEN}☃`;
    await page.addInitScript((token) => {
      // Some browsers quote the header's value in the error; the Chrome the tests drive does not, so it is made to
      const browserFetch = window.fetch;
      window.fetch = (address, init) =>
        init && init.headers && Object.values(init.headers).includes(token)
          ? Promise.reject(new TypeError(`Window.fetch: ${token} is an invalid header value.`))
          : browserFetch(address, init);
    }, token);
    server.pagesInit(token, { logging: true, flushInterval: 1000 });
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await page.waitForTimeout(2500);

    const lines = printed(pageOutput);
    expect(lines).toContain("MoveoOne: Failed to send events: Window.fetch: [Token] is an invalid header value.");
    expect(lines.filter((text) => text.includes(SECRET_TOKEN))).toEqual([]);
  });
});

test.describe("a Remote Config that could not be fetched", () => {
  // The retry delay and the time limit are the Tag's real ones, so these tests wait for them
  test.setTimeout(60000);

  const failures = (pageOutput) => printed(pageOutput).filter((text) => /^MoveoOne: Remote Config (fetch|retry) failed/.test(text));

  async function openAnswering(page, server, responses) {
    server.respond("remoteConfig", responses);
    server.pagesInit(TOKEN, { logging: true });
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForRequest("remoteConfig");
  }

  test("a failure that may pass is logged with its reason and the planned retry, and so is the retry's", async ({ page, server, pageOutput }) => {
    await openAnswering(page, server, [{ status: 503, body: "Service Unavailable" }, { status: 500, body: "Internal Server Error" }]);

    await expect.poll(() => failures(pageOutput)).toEqual(["MoveoOne: Remote Config fetch failed: HTTP status 503. One retry in 5000ms."]);
    await expect
      .poll(() => failures(pageOutput), { timeout: 8000 })
      .toEqual([
        "MoveoOne: Remote Config fetch failed: HTTP status 503. One retry in 5000ms.",
        "MoveoOne: Remote Config retry failed: HTTP status 500. It is not retried again.",
      ]);
  });

  test("no response from the network is logged with the browser's reason and the planned retry", async ({ page, server, pageOutput }) => {
    await openAnswering(page, server, [{ drop: true }, { body: { version: 1 } }]);

    await expect.poll(() => failures(pageOutput)).toEqual(["MoveoOne: Remote Config fetch failed: no response (Failed to fetch). One retry in 5000ms."]);
    await expect.poll(() => printed(pageOutput), { timeout: 8000 }).toContain("MoveoOne: Remote Config version 1 received.");
    expect(failures(pageOutput)).toHaveLength(1);
  });

  test("a request abandoned after 10 seconds is logged as that", async ({ page, server, pageOutput }) => {
    await openAnswering(page, server, [{ hold: true }, { body: { version: 1 } }]);

    await expect
      .poll(() => failures(pageOutput), { timeout: 12000 })
      .toEqual(["MoveoOne: Remote Config fetch failed: no response within 10000ms. One retry in 5000ms."]);
  });

  for (const [name, response, reason] of [
    ["a 401 status", { status: 401, body: { detail: "Unauthorized" } }, "HTTP status 401"],
    ["a body that is not a JSON object", { body: "[1, 2]" }, "the response is not a JSON object"],
  ]) {
    test(`${name} is logged with its reason and that it is not retried`, async ({ page, server, pageOutput }) => {
      await openAnswering(page, server, response);

      await expect.poll(() => failures(pageOutput)).toEqual([`MoveoOne: Remote Config fetch failed: ${reason}. It is not retried.`]);
    });
  }
});
