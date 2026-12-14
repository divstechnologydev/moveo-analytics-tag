// Opening a test page with a chosen Remote Config, and answering a Remote Config request held back.
const { TOKEN } = require("./fixtures");

const isRemoteConfig = (response) => new URL(response.url()).pathname === "/api/remote-config";

/** Resolves once the page has the answer to a Remote Config request and has had a moment to take it in. */
async function takenIn(page, answered) {
  await (await answered).finished();
  await page.waitForTimeout(100);
}

/**
 * Opens the quiet page with the Event Service answering `remoteConfig` (an object, or the text of
 * a JSON body), and resolves once the Tag has received it. `initArguments` is source text.
 */
async function openWith(page, server, remoteConfig, initArguments = `"${TOKEN}"`) {
  // A Saved Copy left by an earlier Launch in this tab would spare the request waited for here
  if (new URL(page.url()).origin === server.siteOrigin) await forgetSavedCopy(page);
  server.respond("remoteConfig", { body: remoteConfig, headers: { "Content-Type": "application/json" } });
  server.pagesRun(`window.moveo = MoveoOne.init(${initArguments});`);
  const answered = page.waitForResponse(isRemoteConfig);
  await page.goto(`${server.siteOrigin}/quiet.html`);
  await takenIn(page, answered);
}

/** Answers the Remote Config request the server is holding and resolves once the Tag has received it. */
async function releaseRemoteConfig(page, server, remoteConfig) {
  const answered = page.waitForResponse(isRemoteConfig);
  server.release("remoteConfig", { body: remoteConfig });
  await takenIn(page, answered);
}

const initWith = (options) => (options ? `"${TOKEN}", ${options}` : `"${TOKEN}"`);

/** Removes the tab's Saved Copy, so that the next Launch in the tab asks for the Remote Config as a first one does. */
const forgetSavedCopy = (page) => page.evaluate(() => sessionStorage.removeItem("moveo-remote-config"));

/** Waits for the Saved Copy this Launch's fetch writes, then removes it. Without the wait, the answer could put it back. */
async function forgetSavedCopyOnceWritten(page) {
  await page.waitForFunction(() => sessionStorage.getItem("moveo-remote-config") !== null);
  await forgetSavedCopy(page);
}

module.exports = { openWith, releaseRemoteConfig, initWith, forgetSavedCopy, forgetSavedCopyOnceWritten };
