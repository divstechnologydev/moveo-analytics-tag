// What a prediction latency report records in `latency_data`: the predict timeout the call used
// and the Remote Config version in effect for it, both taken when the call starts, as text.
const { test, expect, TOKEN } = require("./support/fixtures");
const { startPredict, predictionOf, timedOutAfter } = require("./support/end-user");
const { SAVED_COPY_KEY, openWith, openAndFetch, releaseRemoteConfig, initWith } = require("./support/remote-config");

/** Runs one `predict` on the page and resolves with its result and the latency report that follows it. */
async function predictAndReport(page, server) {
  const before = server.requestsTo("latency").length;
  const result = await page.evaluate(() => MoveoOne.predict("model-1"));
  await expect.poll(() => server.requestsTo("latency").length, { timeout: 2000 }).toBe(before + 1);
  return { result, report: server.requestsTo("latency")[before].json };
}

/** Opens the quiet page with the Event Service holding the Remote Config request, and resolves once the Tag has made it. */
async function openWithRemoteConfigHeld(page, server) {
  server.respond("remoteConfig", { hold: true });
  await page.goto(`${server.siteOrigin}/quiet.html`);
  await server.waitForRequest("remoteConfig");
}

/** What a latency report records for a call that used `timeout` under Remote Config version `version`. */
const recorded = (timeout, version) => ({ predict_timeout_ms: timeout, remote_config_version: version });

test.describe("the timeout recorded is the one applied, whatever its source", () => {
  // [the answer received; the Options; what the report records]
  for (const [answer, options, latencyData] of [
    [{ version: 3, predict_timeout_ms: 900 }, "{ predictTimeout: 300 }", recorded("900", "3")], // Remote Config
    [{ version: 3, predict_timeout_ms: 6000 }, null, recorded("5000", "3")], // Remote Config, clamped
    [{ version: 3 }, "{ predictTimeout: 300 }", recorded("300", "3")], // Option
    [{ version: 0 }, "{ predictTimeout: 99 }", recorded("100", "0")], // Option, clamped
    [{ version: 12 }, null, recorded("500", "12")], // default
  ]) {
    test(`${JSON.stringify(answer)} received with ${options || "no Options"}: the report records ${JSON.stringify(latencyData)}`, async ({
      page,
      server,
    }) => {
      await openWith(page, server, answer, initWith(options));

      const { report } = await predictAndReport(page, server);

      expect(report.latency_data).toEqual(latencyData);
    });
  }
});

// The contract's version is a whole number from 0 up; anything else is read as version 0, and the settings are still used
for (const version of ["-2", "1e21", "2.5", '"3"']) {
  test(`a version of ${version} received is recorded as "0"`, async ({ page, server }) => {
    await openWith(page, server, `{ "version": ${version}, "predict_timeout_ms": 900 }`);

    const { report } = await predictAndReport(page, server);

    expect(report.latency_data).toEqual(recorded("900", "0"));
  });
}

test("the report of a predict that timed out records the Remote Config's timeout and version", async ({ page, server }) => {
  await openWith(page, server, { version: 7, predict_timeout_ms: 300 });
  server.respond("predict", { hold: true });

  const { result, report } = await predictAndReport(page, server);

  expect(result).toEqual(timedOutAfter(300));
  expect(report).toEqual({
    model_id: "model-1",
    session_id: expect.any(String),
    client: "tag",
    total_execution_time_ms: expect.any(Number),
    latency_data: recorded("300", "7"),
  });
  expect(report.total_execution_time_ms).toBeGreaterThanOrEqual(280);
});

test("before a Remote Config is in use the report records version 0; once one is received, its version", async ({ page, server }) => {
  await openWithRemoteConfigHeld(page, server);

  expect((await predictAndReport(page, server)).report.latency_data).toEqual(recorded("500", "0"));

  await releaseRemoteConfig(page, server, { version: 4, predict_timeout_ms: 900 });

  expect((await predictAndReport(page, server)).report.latency_data).toEqual(recorded("900", "4"));
});

test("a Launch that uses the Saved Copy, without asking, records the copy's version", async ({ page, server }) => {
  server.respond("remoteConfig", { body: { version: 3, predict_timeout_ms: 900 } });
  await openAndFetch(page, server);
  server.respond("remoteConfig", { body: { version: 4, predict_timeout_ms: 400 } });

  await page.reload();
  const { report } = await predictAndReport(page, server);

  expect(report.latency_data).toEqual(recorded("900", "3"));
  expect(server.requestsTo("remoteConfig")).toHaveLength(1);
});

test("a Launch that uses a Saved Copy 5 minutes old records the copy's version until the refresh arrives", async ({ page, server }) => {
  server.respond("remoteConfig", { body: { version: 3, predict_timeout_ms: 900 } });
  await openAndFetch(page, server);
  await page.evaluate(
    ([key, fetchedAt]) => sessionStorage.setItem(key, JSON.stringify({ ...JSON.parse(sessionStorage.getItem(key)), fetched_at: fetchedAt })),
    [SAVED_COPY_KEY, Date.now() - 5 * 60 * 1000]
  );
  server.respond("remoteConfig", { hold: true });

  await page.reload();
  await server.waitForRequest("remoteConfig", (request) => request !== server.requestsTo("remoteConfig")[0]);

  expect((await predictAndReport(page, server)).report.latency_data).toEqual(recorded("900", "3"));

  await releaseRemoteConfig(page, server, { version: 4, predict_timeout_ms: 400 });

  expect((await predictAndReport(page, server)).report.latency_data).toEqual(recorded("400", "4"));
});

test("a Remote Config that arrives during a predict does not change what that call's report records", async ({ page, server }) => {
  // A long timeout from the Option, so that the call is still waiting when the Remote Config arrives
  server.pagesInit(TOKEN, { predictTimeout: 5000 });
  await openWithRemoteConfigHeld(page, server);
  server.respond("predict", { hold: true });

  await startPredict(page);
  await server.waitForRequest("predict");
  await releaseRemoteConfig(page, server, { version: 4, predict_timeout_ms: 900 });
  server.release("predict");
  await expect.poll(() => predictionOf(page)).toMatchObject({ status: "success" });
  const report = await server.waitForRequest("latency", undefined, { timeoutMs: 2000 });

  expect(report.json.latency_data).toEqual(recorded("5000", "0"));

  // The next call uses, and records, what arrived
  server.respond("predict", { hold: true });
  const next = await predictAndReport(page, server);
  expect(next.result).toEqual(timedOutAfter(900));
  expect(next.report.latency_data).toEqual(recorded("900", "4"));
});

// With latency tracking off, by Remote Config or in code, no report is sent at all: see
// "latency_tracking_enabled" in remote-config-values.spec.js and "latency report" in predict.spec.js.
