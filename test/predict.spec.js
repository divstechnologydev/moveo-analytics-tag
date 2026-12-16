// `MoveoOne.predict`: its results, its 500 ms time limit, and the latency report that follows it.
const { test, expect, TOKEN } = require("./support/fixtures");

const predict = (page, modelId) =>
  page.evaluate(async (modelId) => {
    const startedAt = performance.now();
    const result = await MoveoOne.predict(modelId);
    return { result, ms: performance.now() - startedAt };
  }, modelId);

/** Opens a page with the Tag initialised and resolves with the Session id once the Session has started. */
async function openPage(page, server) {
  await page.goto(`${server.siteOrigin}/quiet.html`);
  return (await server.waitForEvent((event) => event.type === "start_session")).sId;
}

test("predict asks Dolphin with the Token and the Session id and returns the prediction", async ({ page, server }) => {
  const sessionId = await openPage(page, server);

  const { result } = await predict(page, "model-1");

  expect(result).toEqual({ success: true, status: "success", prediction_probability: 0.85, prediction_binary: true });
  const [request] = server.requestsTo("predict");
  expect(request.url).toBe(`${server.dolphinUrl}/api/models/model-1/predict`);
  expect(request.method).toBe("POST");
  expect(request.authorization).toBe(TOKEN);
  expect(request.json.session_id).toBe(sessionId);
  expect(Array.isArray(request.json.events)).toBe(true);
});

test("predict returns the timeout result when the answer does not arrive within 500 ms", async ({ page, server }) => {
  await openPage(page, server);
  server.respond("predict", { hold: true });

  const { result, ms } = await predict(page, "model-1");

  expect(result).toEqual({ success: false, status: "timeout", message: "Request timed out after 500 milliseconds" });
  expect(ms).toBeGreaterThanOrEqual(480);
  expect(ms).toBeLessThan(1500);
});

test("predict before init returns not_initialized without any network request", async ({ page, server }) => {
  server.pagesDoNotInit();
  await page.goto(`${server.siteOrigin}/quiet.html`);

  const { result } = await predict(page, "model-1");
  await page.waitForTimeout(300);

  expect(result).toEqual({
    success: false,
    status: "not_initialized",
    message: "MoveoOne must be initialized before using predict method. Call MoveoOne.init() first.",
  });
  expect(server.requests).toEqual([]);
});

test("predict without a usable model id returns invalid_model_id without any network request", async ({ page, server }) => {
  await openPage(page, server);
  await server.waitForRequest("health"); // the last request the page load itself causes
  const requestsBefore = server.requests.length;

  for (const modelId of ["", "   ", null, 42]) {
    const { result } = await predict(page, modelId);
    expect(result, `model id ${JSON.stringify(modelId)}`).toEqual({
      success: false,
      status: "invalid_model_id",
      message: "Model ID is required and must be a non-empty string",
    });
  }
  await page.waitForTimeout(300);

  expect(server.requestsTo("predict")).toEqual([]);
  expect(server.requestsTo("latency")).toEqual([]);
  expect(server.requests).toHaveLength(requestsBefore);
});

test.describe("latency report", () => {
  test("is sent after predict, with client tag, the timeout used and Remote Config version 0, when calculateLatency is left on", async ({
    page,
    server,
  }) => {
    const sessionId = await openPage(page, server);

    await predict(page, "model-1");
    const report = await server.waitForRequest("latency", undefined, { timeoutMs: 2000 });

    expect(report.url).toBe(`${server.dolphinUrl}/api/prediction-latency`);
    expect(report.method).toBe("POST");
    expect(report.authorization).toBe(TOKEN);
    expect(report.json).toEqual({
      model_id: "model-1",
      session_id: sessionId,
      client: "tag",
      total_execution_time_ms: expect.any(Number),
      latency_data: { predict_timeout_ms: "500", remote_config_version: "0" },
    });
    await page.waitForTimeout(300);
    expect(server.requestsTo("latency")).toHaveLength(1);
  });

  test("is sent after a predict that timed out, with the timeout used and Remote Config version 0", async ({ page, server }) => {
    const sessionId = await openPage(page, server);
    server.respond("predict", { hold: true });

    await predict(page, "model-1");
    const report = await server.waitForRequest("latency", undefined, { timeoutMs: 2000 });

    expect(report.json).toEqual({
      model_id: "model-1",
      session_id: sessionId,
      client: "tag",
      total_execution_time_ms: expect.any(Number),
      latency_data: { predict_timeout_ms: "500", remote_config_version: "0" },
    });
    expect(report.json.total_execution_time_ms).toBeGreaterThanOrEqual(480);
  });

  test("is not sent with calculateLatency: false", async ({ page, server }) => {
    server.pagesInit(TOKEN, { calculateLatency: false });
    await openPage(page, server);

    const { result } = await predict(page, "model-1");
    await page.waitForTimeout(1000);

    expect(result.status).toBe("success");
    expect(server.requestsTo("latency")).toEqual([]);
  });
});
