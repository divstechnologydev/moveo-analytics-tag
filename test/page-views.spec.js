// Page views on the two kinds of website the test pages cover: a multi-page website and a
// single-page app that changes the path with the history API.
const { test, expect, TOKEN } = require("./support/fixtures");

const isPageView = (path) => (event) => event.prop.eA === "page_view" && event.prop.eV === path;

test("a first page view starts a Session and reports the page", async ({ page, server }) => {
  await page.goto(`${server.siteOrigin}/site/index.html`);

  const start = await server.waitForEvent((event) => event.type === "start_session");
  const pageView = await server.waitForEvent(isPageView("/site/index.html"));

  expect(pageView.prop).toMatchObject({ eT: "page", sc: "/site/index.html" });
  expect(pageView.sId).toBe(start.sId);
  expect(start.additionalMeta).toMatchObject({ ipAddress: "203.0.113.7", title: "Orchard Supplies" });
  expect(server.requestsTo("events").every((request) => request.authorization === TOKEN)).toBe(true);
});

test("on a multi-page website, moving to another page continues the Session and reports the new page", async ({ page, server }) => {
  await page.goto(`${server.siteOrigin}/site/index.html`);
  const start = await server.waitForEvent((event) => event.type === "start_session");

  await page.click("#nav-about");
  await expect(page).toHaveTitle("About Orchard Supplies");

  const linkClick = await server.waitForEvent((event) => event.prop.eA === "click");
  const aboutView = await server.waitForEvent(isPageView("/site/about.html"));
  expect(linkClick.prop).toMatchObject({ eT: "a", eV: "About us", sc: "/site/index.html" });
  expect(aboutView.sId).toBe(start.sId);
  expect(await page.evaluate(() => localStorage.getItem("moveo-session-id"))).toBe(start.sId);
  await page.waitForTimeout(500);
  expect(server.events().filter((event) => event.type === "start_session")).toHaveLength(1);
});

test("in a single-page app, a path changed with the history API is reported without a page load", async ({ page, server }) => {
  await page.goto(`${server.siteOrigin}/app/`);
  const start = await server.waitForEvent((event) => event.type === "start_session");
  await page.evaluate(() => (window.loadedOnce = true));

  await page.click("#go-plots"); // history.pushState
  await expect(page).toHaveURL(`${server.siteOrigin}/app/plots`);
  await page.click("#go-settings"); // history.replaceState
  await expect(page).toHaveURL(`${server.siteOrigin}/app/settings`);
  await page.goBack(); // popstate
  await expect(page).toHaveURL(`${server.siteOrigin}/app/`);
  await page.goto(`${server.siteOrigin}/blank.html`);

  await server.waitForEvent(isPageView("/app/settings"));
  await page.waitForTimeout(300);
  const pageViews = server.events().filter((event) => event.prop.eA === "page_view");
  expect(pageViews.map((event) => event.prop.eV)).toEqual(["/app/", "/app/plots", "/app/settings", "/app/"]);
  expect(pageViews.every((event) => event.sId === start.sId)).toBe(true);
  expect(server.events().filter((event) => event.type === "start_session")).toHaveLength(1);
});
