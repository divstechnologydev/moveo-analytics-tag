// What the Tag prints to the console with logging as it is today: off.
const { test, expect, TOKEN } = require("./support/fixtures");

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
