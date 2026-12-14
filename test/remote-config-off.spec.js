// Remote Config turned off with `remoteConfigEnabled: false` in the object given to MoveoOne.init:
// no request, no Saved Copy, and only Options and built-in defaults in effect.
const { test, expect, TOKEN } = require("./support/fixtures");
const { clickButton, hasClicks, timedOutAfter, predictTimeoutOf } = require("./support/end-user");
const { SAVED_COPY_KEY: KEY, openAndFetch } = require("./support/remote-config");

const asked = (server) => server.requestsTo("remoteConfig").length;

const OFF = { remoteConfigEnabled: false };

/** The text under the Saved Copy's key in the tab's sessionStorage, or null. */
const entryText = (page) => page.evaluate((key) => sessionStorage.getItem(key), KEY);

/**
 * Pages call `MoveoOne.init(TOKEN, options)` and then, before anything else can happen,
 * `MoveoOne.predict`: its result, in `window.firstPrediction`, shows the predict timeout in effect
 * when init returned. No prediction is answered.
 */
function pagesPredictAtOnce(server, options) {
  server.respond("predict", { hold: true });
  server.pagesRun(
    `window.moveo = MoveoOne.init("${TOKEN}", ${JSON.stringify(options)}); MoveoOne.predict("model-1").then((result) => (window.firstPrediction = result));`
  );
}

/** Resolves with the result of the predict the page made right after init. */
async function firstPredictionOf(page) {
  await page.waitForFunction(() => window.firstPrediction !== undefined);
  return page.evaluate(() => window.firstPrediction);
}

/** A first Launch in the tab, with Remote Config on, that leaves a young Saved Copy of `remoteConfig`. */
async function launchLeavingSavedCopy(page, server, remoteConfig) {
  server.respond("remoteConfig", { body: remoteConfig });
  await openAndFetch(page, server);
  expect(await entryText(page)).not.toBeNull();
}

test("remoteConfigEnabled: false makes no Remote Config request, at init or later, and plans no retry", async ({ page, server, pageOutput }) => {
  test.setTimeout(30000); // waits past the Tag's real retry delay
  server.pagesInit(TOKEN, OFF);
  // An Event Service that would call for a retry, were anything asked
  server.respond("remoteConfig", { status: 503, body: "Service Unavailable" });

  await page.goto(`${server.siteOrigin}/quiet.html`);
  await server.waitForEvent((event) => event.type === "start_session");
  await page.waitForTimeout(5500);

  expect(asked(server)).toBe(0);
  expect(pageOutput.lines).toEqual([]);
  expect(pageOutput.errors).toEqual([]);
});

test.describe("the Saved Copy", () => {
  test("a young Saved Copy left by an earlier page is not used, and it is removed", async ({ page, server, pageOutput }) => {
    await launchLeavingSavedCopy(page, server, { version: 3, predict_timeout_ms: 900 });

    pagesPredictAtOnce(server, OFF);
    await page.reload();

    expect(await firstPredictionOf(page)).toEqual(timedOutAfter(500));
    expect(await entryText(page)).toBeNull();
    await page.waitForTimeout(500);
    expect(asked(server)).toBe(1);
    expect(pageOutput.lines).toEqual([]);
    expect(pageOutput.errors).toEqual([]);
  });

  test("the Tag does not read the entry and does not write it: it only removes it", async ({ page, server }) => {
    await launchLeavingSavedCopy(page, server, { version: 3, predict_timeout_ms: 900 });
    // From the next Launch on, every call the page makes on sessionStorage is recorded
    await page.addInitScript(() => {
      window.sessionStorageCalls = [];
      for (const method of ["getItem", "setItem", "removeItem", "key", "clear"]) {
        const original = Storage.prototype[method];
        Storage.prototype[method] = function (...args) {
          if (this === window.sessionStorage) window.sessionStorageCalls.push([method, ...args.slice(0, 1)]);
          return original.apply(this, args);
        };
      }
    });

    server.pagesInit(TOKEN, OFF);
    await page.reload();
    await server.waitForEvent((event) => event.type === "start_session" || event.type === "track");
    await page.waitForTimeout(6000); // past a fetch, its answer and a retry, were there any

    expect(await page.evaluate(() => window.sessionStorageCalls)).toEqual([["removeItem", KEY]]);
    expect(await entryText(page)).toBeNull();
    expect(asked(server)).toBe(1);
  });

  test("with no entry, nothing is written to sessionStorage", async ({ page, server }) => {
    server.pagesInit(TOKEN, OFF);
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForEvent((event) => event.type === "start_session");
    await page.waitForTimeout(500);

    expect(await page.evaluate(() => Object.keys({ ...sessionStorage }))).toEqual([]);
  });

  // What the page finds in place of the tab's sessionStorage
  for (const [name, replace] of [
    ["is missing", () => Object.defineProperty(window, "sessionStorage", { value: undefined, configurable: true })],
    [
      "throws when touched",
      () =>
        Object.defineProperty(window, "sessionStorage", {
          get() {
            throw new DOMException("The operation is insecure.", "SecurityError");
          },
          configurable: true,
        }),
    ],
    [
      "throws on removing",
      () => {
        const refuse = () => {
          throw new DOMException("Access is denied for this document.", "SecurityError");
        };
        Object.defineProperty(window, "sessionStorage", { value: { getItem: refuse, setItem: refuse, removeItem: refuse }, configurable: true });
      },
    ],
  ]) {
    test(`when sessionStorage ${name}, nothing reaches the page`, async ({ page, server, pageOutput }) => {
      await page.addInitScript(replace);
      server.pagesInit(TOKEN, OFF);

      await page.goto(`${server.siteOrigin}/quiet.html`);
      await server.waitForEvent((event) => event.type === "start_session");

      expect(await page.evaluate(() => window.moveo === MoveoOne.instance && !!window.moveo)).toBe(true);
      expect(asked(server)).toBe(0);
      expect(pageOutput.lines).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }
});

test.describe("the settings in effect", () => {
  // Set for the Organization, and in the tab's Saved Copy: every value differs from the Options and the defaults
  const REMOTE = {
    version: 9,
    predict_timeout_ms: 900,
    max_buffer_size: 20,
    flush_interval_ms: 1000,
    logging_enabled: false,
    latency_tracking_enabled: true,
  };

  test("all five come from Options and defaults, though a Remote Config is set and a Saved Copy is present", async ({
    page,
    server,
    pageOutput,
  }) => {
    await launchLeavingSavedCopy(page, server, REMOTE);
    const from = pageOutput.lines.length;

    server.pagesInit(TOKEN, { ...OFF, logging: true, calculateLatency: false, predictTimeout: 300, flushInterval: 2000 });
    await page.reload();
    await server.waitForEvent((event) => event.type === "start_session" || event.type === "track");

    expect(pageOutput.lines.slice(from).map((line) => line.text)).toContain(
      "MoveoOne: Remote Config version 0. Latency tracking: off (Option). Predict timeout: 300ms (Option). " +
        "Max buffer size: 100 events (default). Flush interval: 2000ms (Option). Logging: on (Option)."
    );
    expect(await predictTimeoutOf(page, server)).toBe(300);
    expect(asked(server)).toBe(1);
  });

  test("a Saved Copy that turns logging on does not, with nothing set in code", async ({ page, server, pageOutput }) => {
    await launchLeavingSavedCopy(page, server, { ...REMOTE, logging_enabled: true });
    const from = pageOutput.lines.length;
    expect(from).toBeGreaterThan(0); // the Saved Copy's first Launch did log

    server.pagesInit(TOKEN, OFF);
    await page.reload();
    await server.waitForEvent((event) => event.type === "start_session" || event.type === "track");
    await page.waitForTimeout(300);

    expect(pageOutput.lines.slice(from)).toEqual([]);
  });

  test("with the built-in defaults, the max buffer size is 100, though the Saved Copy said 20", async ({ page, server }) => {
    await launchLeavingSavedCopy(page, server, REMOTE);
    await server.waitForEvent((event) => event.type === "start_session");
    const sentBefore = server.requestsTo("events").length;

    server.pagesInit(TOKEN, OFF);
    await page.reload();
    await server.waitForRequest("events", (request) => server.requestsTo("events").indexOf(request) >= sentBefore);
    await clickButton(page, 20);
    await page.waitForTimeout(700);

    // 20 buffered clicks force no flush, and the 5-second flush has not come yet
    expect(server.requestsTo("events").filter(hasClicks)).toEqual([]);
  });
});

test("with logging in effect, the Tag logs once that Remote Config is off, and nothing about fetching or a Saved Copy", async ({
  page,
  server,
  pageOutput,
}) => {
  server.pagesInit(TOKEN, { ...OFF, logging: true });
  await page.goto(`${server.siteOrigin}/quiet.html`);
  await server.waitForEvent((event) => event.type === "start_session");
  await page.waitForTimeout(300);

  const lines = pageOutput.lines.map((line) => line.text);
  expect(lines.filter((text) => /Remote Config (?!version)|Saved Copy|\bfetch/i.test(text))).toEqual([
    "MoveoOne: Remote Config is off (remoteConfigEnabled: false): it is not fetched and no Saved Copy is kept.",
  ]);
});

test.describe("latency reports", () => {
  // [the Options besides remoteConfigEnabled; the timeout recorded]
  for (const [options, timeout] of [
    [{ predictTimeout: 300 }, "300"], // Option
    [{ predictTimeout: 99 }, "100"], // Option, clamped
    [{}, "500"], // default
  ]) {
    test(`with ${JSON.stringify(options)}, they record version "0" and a timeout of "${timeout}", though a Saved Copy of version 7 was present`, async ({
      page,
      server,
    }) => {
      await launchLeavingSavedCopy(page, server, { version: 7, predict_timeout_ms: 900, latency_tracking_enabled: true });

      server.pagesInit(TOKEN, { ...OFF, ...options });
      await page.reload();
      await page.evaluate(() => MoveoOne.predict("model-1"));
      await expect.poll(() => server.requestsTo("latency").length, { timeout: 2000 }).toBe(1);

      expect(server.requestsTo("latency")[0].json.latency_data).toEqual({ predict_timeout_ms: timeout, remote_config_version: "0" });
    });
  }
});

test.describe("what turns it off", () => {
  // Only the boolean false. [the init arguments, as source text]
  for (const initArguments of [
    `"${TOKEN}"`,
    `"${TOKEN}", {}`,
    `"${TOKEN}", { remoteConfigEnabled: true }`,
    `"${TOKEN}", { remoteConfigEnabled: undefined }`,
    `"${TOKEN}", { remoteConfigEnabled: "false" }`,
    `"${TOKEN}", { remoteConfigEnabled: 0 }`,
    `"${TOKEN}", { remoteConfigEnabled: null }`,
    `"${TOKEN}", { remoteConfigEnabled: "off" }`,
    // Every option that exists today
    `"${TOKEN}", { type: "WEB_APP", exclude_detailed_tracking: true, storageSource: "session", userDataKeys: ["user"], appVersion: "2.4.0", calculateLatency: false }`,
  ]) {
    test(`MoveoOne.init(${initArguments}) leaves Remote Config on: it is fetched and obeyed`, async ({ page, server, pageOutput }) => {
      server.respond("remoteConfig", { body: { version: 3, predict_timeout_ms: 900 } });
      server.pagesRun(`window.moveo = MoveoOne.init(${initArguments});`);
      await openAndFetch(page, server);

      expect(asked(server)).toBe(1);
      expect(await predictTimeoutOf(page, server)).toBe(900);
      expect(await entryText(page)).not.toBeNull();
      expect(pageOutput.lines).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }

  test("with logging in effect, a value that is not true or false is logged as ignored", async ({ page, server, pageOutput }) => {
    server.pagesInit(TOKEN, { remoteConfigEnabled: "false", logging: true });
    await openAndFetch(page, server);

    expect(pageOutput.lines.map((line) => line.text)).toContain("MoveoOne: Option remoteConfigEnabled ignored: not true or false");
  });
});

test("the key causes no \"invalid meta field\" warning, with any value; a key the Tag does not know still does", async ({ page, server, pageOutput }) => {
  for (const value of ["false", '"no"', "null"]) {
    server.pagesRun(`window.moveo = MoveoOne.init("${TOKEN}", { remoteConfigEnabled: ${value}, colour: "blue" });`);
    await page.goto(`${server.siteOrigin}/quiet.html`);
    await server.waitForEvent((event) => event.type === "start_session");
  }

  expect(pageOutput.lines).toEqual(
    Array(3).fill({
      type: "warning",
      text:
        'MoveoOne: Invalid meta field "colour" ignored. Allowed fields: appVersion, calculateLatency, predictTimeout, maxBufferSize, ' +
        "flushInterval, logging, remoteConfigEnabled. Note: libVersion is automatically included.",
    })
  );
  expect(pageOutput.errors).toEqual([]);
});

test("a site with Remote Config off on one page and on on another behaves correctly on each", async ({ page, server, pageOutput }) => {
  server.respond("predict", { hold: true });
  // The About page turns Remote Config off; the Home page leaves it on. Each predicts at once, as pagesPredictAtOnce has it.
  server.pagesRun(
    `window.moveo = MoveoOne.init("${TOKEN}", location.pathname.endsWith("/about.html") ? { remoteConfigEnabled: false } : {});` +
      ` MoveoOne.predict("model-1").then((result) => (window.firstPrediction = result));`
  );
  server.respond("remoteConfig", { body: { version: 3, predict_timeout_ms: 900 } });

  await openAndFetch(page, server, "/site/index.html");
  expect(await entryText(page)).not.toBeNull();

  // Off: the Saved Copy is neither used nor kept
  await page.click("#nav-about");
  await expect(page).toHaveTitle("About Orchard Supplies");
  expect(await firstPredictionOf(page)).toEqual(timedOutAfter(500));
  expect(await entryText(page)).toBeNull();
  expect(asked(server)).toBe(1);

  // On again: with the entry gone, the page fetches, though the first fetch was moments ago
  server.respond("remoteConfig", { body: { version: 4, predict_timeout_ms: 400 } });
  await page.click("#nav-home");
  await expect(page).toHaveTitle("Orchard Supplies");
  await expect.poll(() => asked(server)).toBe(2);
  await expect.poll(() => predictTimeoutOf(page, server)).toBe(400);
  expect(JSON.parse(await entryText(page))).toMatchObject({ version: 4, predict_timeout_ms: 400 });
  expect(pageOutput.errors).toEqual([]);
});
