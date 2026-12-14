// What an End User does on the test pages, and how to find it among the events the Tag sent.

/** The End User clicks the page's button `times` times in quick succession; each click is one tracked event. */
const clickButton = (page, times) =>
  page.evaluate((times) => {
    const button = document.getElementById("count");
    for (let i = 0; i < times; i++) button.click();
  }, times);

const clicksIn = (events) => events.filter((event) => event.prop.eA === "click");

/** Whether a request to the Event Service carries a click. */
const hasClicks = (request) => clicksIn(request.json.events).length > 0;

/** Every event with action `action` the Event Service has received. */
const sent = (server, action) => server.events().filter((event) => event.prop.eA === action);

/** Starts `MoveoOne.predict` on the page without waiting for it; `predictionOf` reads how it ended. */
const startPredict = (page) =>
  page.evaluate(() => {
    window.prediction = undefined;
    MoveoOne.predict("model-1").then((result) => (window.prediction = result));
  });

const predictionOf = (page) => page.evaluate(() => window.prediction);

/** What `predict` returns when it gave up after `ms` milliseconds. */
const timedOutAfter = (ms) => ({ success: false, status: "timeout", message: `Request timed out after ${ms} milliseconds` });

/** The predict timeout in effect, read the only way a page can: from the result of a predict that is never answered. */
async function predictTimeoutOf(page, server) {
  server.respond("predict", { hold: true });
  const result = await page.evaluate(() => MoveoOne.predict("model-1"));
  if (result.status !== "timeout") throw new Error(`predict ended with status "${result.status}", not with a timeout`);
  return Number(/after (\d+) milliseconds/.exec(result.message)[1]);
}

module.exports = { clickButton, clicksIn, hasClicks, sent, startPredict, predictionOf, timedOutAfter, predictTimeoutOf };
