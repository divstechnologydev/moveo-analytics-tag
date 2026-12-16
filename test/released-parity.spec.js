// The Tag as it is now sends the same events as the Tag as last released (1.0.23, kept in
// test/released/): same pages, same End User actions, same events in the same order with the
// same fields. Only times, Session ids and libVersion may differ. Every later change to the
// Tag keeps this passing unless it means to change what existing websites send.
const { test, expect } = require("./support/fixtures");

const RELEASED_VERSION = "1.0.23";

/**
 * A new End User's first page load. The Session starts when the IP answer arrives, and elements
 * in view are noticed 100 ms after the page loads: an answer taking about that long would put
 * them before the page view in one run and after it in the next. So the answer is held back
 * until they have certainly been noticed, which puts them before the page view every time.
 */
async function arriveAt(page, server, path) {
  const earlier = server.requestsTo("ip").length;
  server.respond("ip", { hold: true });
  await page.goto(`${server.siteOrigin}${path}`);
  await server.waitForRequest("ip", (request) => server.requestsTo("ip").indexOf(request) >= earlier);
  await page.waitForTimeout(1000);
  server.release("ip");
  await page.waitForTimeout(1500); // elements in view are reported as appeared
}

/** What the Tag sends while an End User browses the multi-page website. */
async function browseWebsite(page, server) {
  await arriveAt(page, server, "/site/index.html");
  await page.click("#add-to-cart");
  await page.selectOption("#topic", "harvest");
  await page.fill("#email", "grower@example.com");
  await page.fill("#note", "two ladders");
  await page.locator("#note").blur();
  await page.hover("h1");
  await page.waitForTimeout(1800); // a hover is reported after 1.5 s
  await page.mouse.wheel(0, 1300);
  await page.waitForTimeout(1500); // scroll, and what came into and went out of view
  await page.click("#more-reviews");
  await page.click("#footer-about");
  await expect(page).toHaveTitle("About Orchard Supplies");
  await page.waitForTimeout(1500);
  await page.click("#contact");
  await page.click("#nav-home");
  await expect(page).toHaveTitle("Orchard Supplies");
  await page.waitForTimeout(1500);
}

/** What the Tag sends while an End User moves around the single-page app. */
async function useApp(page, server) {
  await arriveAt(page, server, "/app/");
  await page.click("#new-task");
  await page.click("#go-plots"); // history.pushState
  await page.waitForTimeout(1500);
  await page.click("#add-plot");
  await page.click("#go-settings"); // history.replaceState
  await page.waitForTimeout(1500);
  await page.goBack(); // popstate
  await page.waitForTimeout(1500);
  await page.click("#go-plots");
  await page.waitForTimeout(1500); // the view that was replaced is reported as gone before the reload
  await page.reload(); // a full page load on a path the app made
  await page.waitForTimeout(1500);
}

/** Runs one Session of a new End User against one Tag build and returns every event the Event Service received. */
async function eventsOfSession({ context, server, tagFile, browse }) {
  const alreadyReceived = server.events().length;
  server.serveTag(tagFile);

  const page = await context.newPage();
  await browse(page, server);
  // Leave the website (what is buffered is sent), then forget this End User
  await page.goto(`${server.siteOrigin}/blank.html`);
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.close();

  return server.events().slice(alreadyReceived);
}

/**
 * Puts the events in the order the Tag gave them (its own event times; arrival order where two
 * are equal), then removes what legitimately differs between two runs and two versions: times,
 * Session ids and libVersion. Arrival order alone will not do: when a page is left, the request
 * for a link click and the request for the buffered events are in flight together, and which
 * arrives first is the network's doing, not the Tag's.
 */
function comparable(events) {
  return [...events]
    .sort((a, b) => a.t - b.t)
    .map(({ t, sId, ...event }) => {
      if (!event.meta) return event;
      const { libVersion, ...meta } = event.meta;
      return { ...event, meta };
    });
}

const actionsIn = (events) => [...new Set(events.map((event) => event.prop.eA).filter(Boolean))];

for (const [name, browse, expectedActions] of [
  ["a multi-page website", browseWebsite, ["page_view", "viewport_size", "appear", "disappear", "click", "form_change", "hover", "scroll"]],
  ["a single-page app", useApp, ["page_view", "viewport_size", "appear", "disappear", "click"]],
]) {
  test(`on ${name}, the Tag sends the same events as the released Tag`, async ({ context, server, builtTags, pageOutput }) => {
    test.setTimeout(60000);

    const released = await eventsOfSession({ context, server, tagFile: builtTags.released, browse });
    const current = await eventsOfSession({ context, server, tagFile: builtTags.current, browse });

    // The released fixture really ran, and the Session produced the kinds of event it is meant to
    expect(released[0]).toMatchObject({ type: "start_session", meta: { libVersion: RELEASED_VERSION } });
    expect(actionsIn(released)).toEqual(expect.arrayContaining(expectedActions));
    expect(new Set(released.map((event) => event.sId)).size).toBe(1);
    expect(current[0].sId).not.toBe(released[0].sId);

    expect(comparable(current)).toEqual(comparable(released));
    // The console is the same too: neither Tag printed anything
    expect(pageOutput.lines).toEqual([]);
  });
}
