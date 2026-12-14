// The Saved Copy: the Remote Config a tab received, kept in its sessionStorage so that later
// Launches in the tab can use it without asking again.
const { test, expect, TOKEN } = require("./support/fixtures");
const { clickButton, hasClicks, predictTimeoutOf, timedOutAfter } = require("./support/end-user");

const { SAVED_COPY_KEY: KEY, openAndFetch, reloadAndFetch, releaseRemoteConfig } = require("./support/remote-config");

/** The text under the Saved Copy's key in the tab's sessionStorage, or null. */
const entryText = (page) => page.evaluate((key) => sessionStorage.getItem(key), KEY);

const entryOf = async (page) => JSON.parse(await entryText(page));

/** What the tab's storage holds, as [key, value] pairs. */
const storageOf = (page, storage) => page.evaluate((storage) => Object.entries({ ...window[storage] }), storage);

/** Changes fields of the entry in the tab's sessionStorage, as an End User with the developer tools could. */
const changeEntry = (page, fields) =>
  page.evaluate(([key, fields]) => sessionStorage.setItem(key, JSON.stringify({ ...JSON.parse(sessionStorage.getItem(key)), ...fields })), [KEY, fields]);

const MINUTE = 60 * 1000;

/**
 * Pages call `MoveoOne.init` and then, before anything else can happen, `MoveoOne.predict`: its
 * result, in `window.firstPrediction`, shows the predict timeout in effect when init returned.
 * No prediction is answered.
 */
function pagesPredictAtOnce(server, initArguments = `"${TOKEN}"`) {
  server.respond("predict", { hold: true });
  server.pagesRun(
    `window.moveo = MoveoOne.init(${initArguments}); MoveoOne.predict("model-1").then((result) => (window.firstPrediction = result));`
  );
}

/** Resolves with the result of the predict the page made right after init. */
async function firstPredictionOf(page) {
  await page.waitForFunction(() => window.firstPrediction !== undefined);
  return page.evaluate(() => window.firstPrediction);
}

const SAVED = { version: 3, predict_timeout_ms: 900 };
const NEWER = { version: 4, predict_timeout_ms: 400 };

/**
 * A first Launch in the tab that fetches `SAVED` and so leaves a Saved Copy of it. From then on
 * the Event Service answers `next`, so whatever a later Launch fetches can be told from the copy.
 */
async function firstLaunch(page, server, next = { body: NEWER }) {
  server.respond("remoteConfig", { body: SAVED });
  await openAndFetch(page, server);
  server.respond("remoteConfig", next);
}

const asked = (server) => server.requestsTo("remoteConfig").length;

test.describe("writing", () => {
  test("after a fetch, one sessionStorage entry holds the settings received, the version, the time and a fingerprint of the Token", async ({
    page,
    server,
  }) => {
    server.respond("remoteConfig", {
      body: {
        version: 7,
        predict_timeout_ms: 900,
        max_buffer_size: 50,
        flush_interval_ms: 2000,
        logging_enabled: false,
        latency_tracking_enabled: false,
        // Not among the five settings: not kept
        hostname: "elsewhere.example",
        organization: "Orchard Supplies",
      },
    });
    const before = Date.now();
    await openAndFetch(page, server);
    const after = Date.now();

    const stored = await storageOf(page, "sessionStorage");
    expect(stored.map(([key]) => key)).toEqual([KEY]);
    const { fetched_at, token_fingerprint, ...rest } = JSON.parse(stored[0][1]);
    expect(rest).toEqual({
      version: 7,
      predict_timeout_ms: 900,
      max_buffer_size: 50,
      flush_interval_ms: 2000,
      logging_enabled: false,
      latency_tracking_enabled: false,
    });
    expect(fetched_at).toBeGreaterThanOrEqual(before);
    expect(fetched_at).toBeLessThanOrEqual(after);
    expect(token_fingerprint).toEqual(expect.any(String));
    expect(token_fingerprint).not.toBe("");
    expect(token_fingerprint).not.toContain(TOKEN);
  });

  test("the Token is not in the entry, nor anywhere else in the browser's storage", async ({ page, context, server }) => {
    const token = "tok-9f3a7c21e5";
    server.pagesInit(token);
    await openAndFetch(page, server);
    await server.waitForEvent((event) => event.type === "start_session");

    const kept = [...(await storageOf(page, "sessionStorage")), ...(await storageOf(page, "localStorage"))];
    expect(kept.map(([key]) => key)).toContain(KEY);
    expect(kept.filter(([key, value]) => key.includes(token) || value.includes(token))).toEqual([]);
    expect(await context.cookies()).toEqual([]);
  });

  test("nothing is written for Remote Config outside sessionStorage, and localStorage holds what the Tag kept there before", async ({
    page,
    context,
    server,
  }) => {
    await firstLaunch(page, server);
    const start = await server.waitForEvent((event) => event.type === "start_session");
    // A second Launch begins with the Saved Copy, and carries the Session on
    await page.reload();
    await page.waitForTimeout(300);

    const local = Object.fromEntries(await storageOf(page, "localStorage"));
    expect(local).toEqual({
      "moveo-session-id": start.sId,
      "moveo-session-timestamp": expect.stringMatching(/^\d+$/),
      "moveo-last-path": "/quiet.html",
      "moveo-returning": "true",
    });
    expect(await context.cookies()).toEqual([]);
    expect(await page.evaluate(() => indexedDB.databases())).toEqual([]);
    expect(await page.evaluate(() => caches.keys())).toEqual([]);
  });

  test('an answer of {"version": 0} is saved like any other, and spares the next Launch its request', async ({ page, server }) => {
    server.respond("remoteConfig", { body: { version: 0 } });
    await openAndFetch(page, server);

    expect(await entryOf(page)).toEqual({ version: 0, fetched_at: expect.any(Number), token_fingerprint: expect.any(String) });

    await page.reload();
    await page.waitForTimeout(500);
    expect(asked(server)).toBe(1);
  });

  for (const [name, answer] of [
    ["a rejected Token (401)", { status: 401, body: { version: 3, predict_timeout_ms: 900 } }],
    ["a 500 status", { status: 500, body: { version: 3, predict_timeout_ms: 900 } }],
    ["a body that is not a JSON object", { body: "[3, 900]" }],
    ["no response from the network", { drop: true }],
  ]) {
    test(`a fetch that fails with ${name} writes nothing`, async ({ page, server }) => {
      server.respond("remoteConfig", answer);
      await page.goto(`${server.siteOrigin}/quiet.html`);
      await server.waitForRequest("remoteConfig");
      await page.waitForTimeout(400);

      expect(await storageOf(page, "sessionStorage")).toEqual([]);
    });
  }
});

test.describe("reading at init", () => {
  test("a Saved Copy younger than 5 minutes is in effect when init returns, and no request is made in the Launch", async ({
    page,
    server,
    pageOutput,
  }) => {
    pagesPredictAtOnce(server);
    await firstLaunch(page, server);
    // Not yet received when the first Launch's init returned: the built-in default applied
    expect(await firstPredictionOf(page)).toEqual(timedOutAfter(500));
    await changeEntry(page, { fetched_at: Date.now() - 4 * MINUTE });
    const entry = await entryText(page);

    await page.reload();

    expect(await firstPredictionOf(page)).toEqual(timedOutAfter(900));
    await page.waitForTimeout(500);
    expect(asked(server)).toBe(1);
    expect(await entryText(page)).toBe(entry);
    expect(pageOutput.lines).toEqual([]);
    expect(pageOutput.errors).toEqual([]);
  });

  test("a Saved Copy is young until it is exactly 5 minutes old", async ({ page, server }) => {
    // The page's clock stands still, so the Saved Copy's age is exact
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    await firstLaunch(page, server);
    const { fetched_at } = await entryOf(page);
    expect(fetched_at).toBe(1000);

    await page.clock.pauseAt(1000 + 5 * MINUTE - 1);
    await page.reload();
    await page.waitForTimeout(500);
    expect(asked(server)).toBe(1);

    await page.clock.pauseAt(1000 + 5 * MINUTE);
    await page.reload();
    await expect.poll(() => asked(server)).toBe(2);
  });

  for (const [name, age] of [
    ["5 minutes old or older", 6 * MINUTE],
    ["whose time is in the future", -2 * MINUTE],
  ]) {
    test(`a Saved Copy ${name} is in effect when init returns, and one fetch replaces it and the values in use`, async ({
      page,
      server,
      pageOutput,
    }) => {
      pagesPredictAtOnce(server);
      await firstLaunch(page, server, { hold: true });
      await changeEntry(page, { fetched_at: Date.now() - age });
      const old = await entryOf(page);

      await page.reload();

      expect(await firstPredictionOf(page)).toEqual(timedOutAfter(900));
      await expect.poll(() => asked(server)).toBe(2);
      // Until the answer comes, the Saved Copy stays as it is
      expect(await entryOf(page)).toEqual(old);

      const before = Date.now();
      await releaseRemoteConfig(page, server, NEWER);
      await expect.poll(() => predictTimeoutOf(page, server)).toBe(400);
      expect(await entryOf(page)).toEqual({
        ...NEWER,
        fetched_at: expect.any(Number),
        token_fingerprint: old.token_fingerprint,
      });
      expect((await entryOf(page)).fetched_at).toBeGreaterThanOrEqual(before);

      await page.waitForTimeout(500);
      expect(asked(server)).toBe(2);
      expect(pageOutput.errors).toEqual([]);
    });
  }

  test("when the fetch and its retry fail, the old Saved Copy stays in effect and in storage, and the next Launch fetches again", async ({
    page,
    server,
    pageOutput,
  }) => {
    test.setTimeout(60000); // the retry delay is the Tag's real one
    await firstLaunch(page, server, { status: 503, body: "Service Unavailable" });
    await changeEntry(page, { fetched_at: Date.now() - 6 * MINUTE });
    const entry = await entryText(page);

    await page.reload();
    await expect.poll(() => asked(server), { timeout: 8000 }).toBe(3); // the fetch and its retry
    await page.waitForTimeout(300);

    expect(await predictTimeoutOf(page, server)).toBe(900);
    expect(await entryText(page)).toBe(entry);

    await page.reload();
    await expect.poll(() => asked(server)).toBe(4);
    expect(pageOutput.errors).toEqual([]);
  });

  test("a refused fetch that is not retried also leaves the Saved Copy in effect and in storage", async ({ page, server }) => {
    await firstLaunch(page, server, { status: 401, body: { detail: "Unauthorized" } });
    await changeEntry(page, { fetched_at: Date.now() - 6 * MINUTE });
    const entry = await entryText(page);

    await reloadAndFetch(page);

    expect(await predictTimeoutOf(page, server)).toBe(900);
    expect(await entryText(page)).toBe(entry);
  });
});

test.describe("an entry that is not this Token's Saved Copy", () => {
  test("a Saved Copy for another Token is not used; the Tag fetches, and the answer replaces the entry", async ({ page, server }) => {
    await firstLaunch(page, server, { hold: true });
    const forFirstToken = await entryOf(page);

    pagesPredictAtOnce(server, '"another-token"');
    await page.reload();

    expect(await firstPredictionOf(page)).toEqual(timedOutAfter(500));
    await expect.poll(() => asked(server)).toBe(2);
    expect(server.requestsTo("remoteConfig")[1].authorization).toBe("another-token");
    expect(await entryOf(page)).toEqual(forFirstToken);

    await releaseRemoteConfig(page, server, NEWER);
    await expect.poll(() => predictTimeoutOf(page, server)).toBe(400);
    const replaced = await entryOf(page);
    expect(replaced).toMatchObject(NEWER);
    expect(replaced.token_fingerprint).not.toBe(forFirstToken.token_fingerprint);
  });

  // [what the entry is, how to make it from a Saved Copy that would be used]
  for (const [name, damage] of [
    ["is not JSON", (entry) => JSON.stringify(entry).slice(0, -1)],
    ["is an empty text", () => ""],
    ["is a JSON null", () => "null"],
    ["is a JSON number", () => "900"],
    ["is a JSON text", (entry) => JSON.stringify(JSON.stringify(entry))],
    ["is a JSON list", (entry) => JSON.stringify([entry])],
    ["is an empty object", () => "{}"],
    ["has no time", ({ fetched_at, ...rest }) => JSON.stringify(rest)],
    ["has a time that is a text", (entry) => JSON.stringify({ ...entry, fetched_at: String(entry.fetched_at) })],
    ["has a time that is null", (entry) => JSON.stringify({ ...entry, fetched_at: null })],
    ["has no fingerprint", ({ token_fingerprint, ...rest }) => JSON.stringify(rest)],
  ]) {
    test(`an entry that ${name} is treated as absent: the Tag fetches and puts a Saved Copy in its place`, async ({
      page,
      server,
      pageOutput,
    }) => {
      pagesPredictAtOnce(server);
      await firstLaunch(page, server);
      const damaged = damage(await entryOf(page));
      await page.evaluate(([key, text]) => sessionStorage.setItem(key, text), [KEY, damaged]);

      await reloadAndFetch(page);

      // Nothing of the entry is in effect: the built-in default applies
      expect(await firstPredictionOf(page)).toEqual(timedOutAfter(500));
      await expect.poll(() => entryOf(page).catch(() => null)).toMatchObject(NEWER);
      expect(asked(server)).toBe(2);
      expect(pageOutput.lines).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }
});

test.describe("values read from the Saved Copy", () => {
  /** The line of the log that gives the values in effect, after a Launch that began with the Saved Copy changed by `fields`. */
  async function settingsWith(page, server, pageOutput, fields) {
    await firstLaunch(page, server);
    await changeEntry(page, { logging_enabled: true, ...fields });
    await page.reload();
    await page.waitForTimeout(200);
    expect(asked(server)).toBe(1);
    expect(pageOutput.errors).toEqual([]);
    return pageOutput.lines.map((line) => line.text).find((text) => text.startsWith("MoveoOne: Remote Config version"));
  }

  // An End User can edit the entry, but cannot put a value outside its range into effect
  for (const [field, label, written, inEffect] of [
    ["predict_timeout_ms", "Predict timeout", 100, "100ms"],
    ["predict_timeout_ms", "Predict timeout", 99, "100ms"],
    ["predict_timeout_ms", "Predict timeout", 5000, "5000ms"],
    ["predict_timeout_ms", "Predict timeout", 5001, "5000ms"],
    ["max_buffer_size", "Max buffer size", 10, "10 events"],
    ["max_buffer_size", "Max buffer size", 9, "10 events"],
    ["max_buffer_size", "Max buffer size", 5000, "5000 events"],
    ["max_buffer_size", "Max buffer size", 5001, "5000 events"],
    ["flush_interval_ms", "Flush interval", 1000, "1000ms"],
    ["flush_interval_ms", "Flush interval", 999, "1000ms"],
    ["flush_interval_ms", "Flush interval", 300000, "300000ms"],
    ["flush_interval_ms", "Flush interval", 300001, "300000ms"],
    ["flush_interval_ms", "Flush interval", -1e21, "1000ms"],
  ]) {
    test(`${field} ${written} in the entry gives ${inEffect}`, async ({ page, server, pageOutput }) => {
      const line = await settingsWith(page, server, pageOutput, { [field]: written });

      expect(line).toContain(` ${label}: ${inEffect} (Remote Config).`);
    });
  }

  test("a wrongly typed field in the entry is ignored without discarding the rest, and the entry's version is the one in effect", async ({
    page,
    server,
    pageOutput,
  }) => {
    const line = await settingsWith(page, server, pageOutput, {
      version: 12,
      predict_timeout_ms: "800",
      max_buffer_size: 20.5,
      flush_interval_ms: 2000,
      latency_tracking_enabled: "no",
    });

    expect(line).toBe(
      "MoveoOne: Remote Config version 12. Latency tracking: on (default). Predict timeout: 500ms (default). " +
        "Max buffer size: 100 events (default). Flush interval: 2000ms (Remote Config). Logging: on (Remote Config)."
    );
  });

  test("an entry without a version, or with one that is not a whole number, is version 0 with its settings in effect", async ({
    page,
    server,
    pageOutput,
  }) => {
    const line = await settingsWith(page, server, pageOutput, { version: "12", flush_interval_ms: 2000 });

    expect(line).toBe(
      "MoveoOne: Remote Config version 0. Latency tracking: on (default). Predict timeout: 900ms (Remote Config). " +
        "Max buffer size: 100 events (default). Flush interval: 2000ms (Remote Config). Logging: on (Remote Config)."
    );
  });

  test("the max buffer size and the flush interval of the Saved Copy apply from the first moment of the Launch", async ({ page, server }) => {
    server.respond("remoteConfig", { body: { version: 3, max_buffer_size: 20, flush_interval_ms: 1000 } });
    await openAndFetch(page, server);
    await server.waitForEvent((event) => event.type === "start_session");
    const sentBefore = server.requestsTo("events").length;

    await page.reload();
    // Nothing is asked in this Launch, so nothing but the Saved Copy can have set these
    await server.waitForRequest("events", (request) => server.requestsTo("events").indexOf(request) >= sentBefore);
    await clickButton(page, 20);
    const full = await server.waitForRequest("events", hasClicks, { timeoutMs: 700 });

    expect(full.json.events).toHaveLength(20);
    expect(asked(server)).toBe(1);
  });
});

test.describe("the key and the 5 minutes", () => {
  test("are fixed: neither an Option nor a field of the answer changes them", async ({ page, server, pageOutput }) => {
    // What an Integrator or a Remote Config might try, were either of them settable
    const tries = { savedCopyKey: "my-key", savedCopyMaxAgeMs: 3600000, savedCopyMaxAge: 3600 };
    server.pagesInit(TOKEN, tries);
    server.respond("remoteConfig", {
      body: { ...SAVED, saved_copy_key: "my-key", saved_copy_max_age_ms: 3600000, saved_copy_ttl_ms: 3600000 },
    });
    await openAndFetch(page, server);

    // Each Option is unknown to the Tag, and the Saved Copy is under its own key with nothing else
    expect(pageOutput.lines.filter((line) => line.type === "warning").map((line) => line.text)).toEqual(
      Object.keys(tries).map((key) => expect.stringMatching(new RegExp(`^MoveoOne: Invalid meta field "${key}" ignored\\.`)))
    );
    expect((await storageOf(page, "sessionStorage")).map(([key]) => key)).toEqual([KEY]);
    expect(Object.keys(await entryOf(page)).sort()).toEqual(["fetched_at", "predict_timeout_ms", "token_fingerprint", "version"]);

    // 5 minutes old is old, though an hour was asked for
    await changeEntry(page, { fetched_at: Date.now() - 5 * MINUTE });
    await page.reload();
    await expect.poll(() => asked(server)).toBe(2);
  });
});

test.describe("sessionStorage that cannot be used", () => {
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
      "throws on reading and on writing",
      () => {
        const refuse = () => {
          throw new DOMException("Access is denied for this document.", "SecurityError");
        };
        Object.defineProperty(window, "sessionStorage", { value: { getItem: refuse, setItem: refuse, removeItem: refuse }, configurable: true });
      },
    ],
    [
      "is full, and throws on writing",
      () => {
        const full = () => {
          throw new DOMException("Setting the value exceeded the quota.", "QuotaExceededError");
        };
        Object.defineProperty(window, "sessionStorage", { value: { getItem: () => null, setItem: full, removeItem() {} }, configurable: true });
      },
    ],
  ]) {
    test(`when sessionStorage ${name}, the Tag fetches in each Launch, obeys the answer and throws nothing`, async ({ page, server, pageOutput }) => {
      await page.addInitScript(replace);
      server.respond("remoteConfig", { body: SAVED });

      await openAndFetch(page, server);
      expect(await predictTimeoutOf(page, server)).toBe(900);
      expect(await page.evaluate(() => window.moveo === MoveoOne.instance && !!window.moveo)).toBe(true);

      await openAndFetch(page, server);
      expect(asked(server)).toBe(2);
      expect(await predictTimeoutOf(page, server)).toBe(900);
      await server.waitForEvent((event) => event.type === "start_session");
      expect(pageOutput.lines).toEqual([]);
      expect(pageOutput.errors).toEqual([]);
    });
  }

  test("with logging on, a Saved Copy that could not be written is logged with the reason", async ({ page, server, pageOutput }) => {
    await page.addInitScript(() => {
      const full = () => {
        throw new DOMException("Setting the value exceeded the quota.", "QuotaExceededError");
      };
      Object.defineProperty(window, "sessionStorage", { value: { getItem: () => null, setItem: full }, configurable: true });
    });
    server.pagesInit(TOKEN, { logging: true });
    await openAndFetch(page, server);

    expect(pageOutput.lines.map((line) => line.text)).toContain("MoveoOne: Saved Copy not written: Setting the value exceeded the quota.");
    expect(pageOutput.errors).toEqual([]);
  });
});

test.describe("across pages and tabs", () => {
  test("a visit of three pages within 5 minutes makes one request, and pages two and three obey from their first predict", async ({
    page,
    server,
    pageOutput,
  }) => {
    pagesPredictAtOnce(server);
    server.respond("remoteConfig", { body: SAVED });

    await openAndFetch(page, server, "/site/index.html");
    expect(await firstPredictionOf(page)).toEqual(timedOutAfter(500));

    await page.click("#nav-about");
    await expect(page).toHaveTitle("About Orchard Supplies");
    expect(await firstPredictionOf(page)).toEqual(timedOutAfter(900));

    await page.click("#nav-home");
    await expect(page).toHaveTitle("Orchard Supplies");
    expect(await firstPredictionOf(page)).toEqual(timedOutAfter(900));

    await page.waitForTimeout(500);
    expect(asked(server)).toBe(1);
    expect(pageOutput.lines).toEqual([]);
    expect(pageOutput.errors).toEqual([]);
  });

  test("a new tab starts with no entry and fetches", async ({ page, context, server }) => {
    await firstLaunch(page, server, { hold: true });

    pagesPredictAtOnce(server);
    const tab = await context.newPage();
    await tab.goto(`${server.siteOrigin}/blank.html`);
    expect(await storageOf(tab, "sessionStorage")).toEqual([]);
    await tab.goto(`${server.siteOrigin}/quiet.html`);

    expect(await firstPredictionOf(tab)).toEqual(timedOutAfter(500));
    await expect.poll(() => asked(server)).toBe(2);
  });

  // The browser the tests drive keeps no back/forward cache and its tab cannot be hidden, so the
  // page is told what a browser tells it at those moments.
  test("route changes, a tab hidden and shown and a back/forward-cache restore neither read the entry again nor fetch, however old it is", async ({
    page,
    server,
  }) => {
    server.respond("remoteConfig", { body: SAVED });
    await openAndFetch(page, server, "/app/");
    // The entry grows old, and is not what the Launch began with
    await changeEntry(page, { fetched_at: Date.now() - 60 * MINUTE, predict_timeout_ms: 700 });
    const entry = await entryText(page);

    await page.click("#go-plots"); // history.pushState
    await page.click("#go-settings"); // history.replaceState
    await page.goBack(); // popstate
    await expect(page).toHaveURL(`${server.siteOrigin}/app/`);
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
    });
    await page.waitForTimeout(500);

    expect(asked(server)).toBe(1);
    expect(await predictTimeoutOf(page, server)).toBe(900);
    expect(await entryText(page)).toBe(entry);
  });
});

test.describe("the log", () => {
  /** The text of every line the page printed since `from`. */
  const printed = (pageOutput, from = 0) => pageOutput.lines.slice(from).map((line) => line.text);
  const aboutSavedCopy = (lines) => lines.filter((text) => text.includes("Saved Copy"));
  const LOGGING = `"${TOKEN}", { logging: true }`;

  test("says that there is no Saved Copy and that the Remote Config is fetched", async ({ page, server, pageOutput }) => {
    server.pagesRun(`window.moveo = MoveoOne.init(${LOGGING});`);
    await openAndFetch(page, server);

    expect(aboutSavedCopy(printed(pageOutput))).toEqual(["MoveoOne: No Saved Copy of the Remote Config: fetching it."]);
  });

  for (const [name, age, line] of [
    ["a young Saved Copy", 4 * MINUTE, /^MoveoOne: Saved Copy of the Remote Config in use, 24[0-3]s old: no request in this Launch\.$/],
    ["an old Saved Copy", 6 * MINUTE, /^MoveoOne: Saved Copy of the Remote Config in use, 36[0-3]s old: fetching a new one\.$/],
    [
      "a Saved Copy whose time is in the future",
      -2 * MINUTE,
      /^MoveoOne: Saved Copy of the Remote Config in use, its time is in the future: fetching a new one\.$/,
    ],
  ]) {
    test(`says that ${name} is in use, its age and whether it is refreshed, and names its values' source "Remote Config"`, async ({
      page,
      server,
      pageOutput,
    }) => {
      server.pagesRun(`window.moveo = MoveoOne.init(${LOGGING});`);
      await firstLaunch(page, server, { hold: true });
      await changeEntry(page, { fetched_at: Date.now() - age });
      const from = pageOutput.lines.length;

      await page.reload();
      await page.waitForTimeout(300);

      const lines = printed(pageOutput, from);
      expect(aboutSavedCopy(lines)).toEqual([expect.stringMatching(line)]);
      // The version in effect is the Saved Copy's
      expect(lines).toContain(
        "MoveoOne: Remote Config version 3. Latency tracking: on (default). Predict timeout: 900ms (Remote Config). " +
          "Max buffer size: 100 events (default). Flush interval: 5000ms (default). Logging: on (Option)."
      );
    });
  }

  test("is turned on from the first moment of a Launch by a Saved Copy that says so, with nothing set in code", async ({
    page,
    server,
    pageOutput,
  }) => {
    server.respond("remoteConfig", { body: { version: 5, logging_enabled: true } });
    await openAndFetch(page, server);
    const from = pageOutput.lines.length;

    await page.reload();
    await page.waitForTimeout(300);

    // Lines the Tag logs while init is still running are there too: logging was on from the start
    const lines = printed(pageOutput, from);
    expect(lines).toContainEqual(expect.stringMatching(/^MoveoOne: DNS prefetch and preconnect established/));
    expect(lines).toContainEqual(
      expect.stringMatching(/^MoveoOne: Saved Copy of the Remote Config in use, [0-3]s old: no request in this Launch\.$/)
    );
    expect(lines).toContain(
      "MoveoOne: Remote Config version 5. Latency tracking: on (default). Predict timeout: 500ms (default). " +
        "Max buffer size: 100 events (default). Flush interval: 5000ms (default). Logging: on (Remote Config)."
    );
  });
});
