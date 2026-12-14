// Opening a test page with a chosen Remote Config, and answering a Remote Config request held back.
const { TOKEN } = require("./fixtures");

/** The key the Tag keeps its Saved Copy under in the tab's sessionStorage. */
const SAVED_COPY_KEY = "moveo-remote-config";

const isRemoteConfig = (response) => new URL(response.url()).pathname === "/api/remote-config";

/** Resolves once the page has the answer to a Remote Config request and has had a moment to take it in. */
async function takenIn(page, answered) {
  await (await answered).finished();
  await page.waitForTimeout(100);
}

/** Opens `path` of the website and resolves once the Tag has the answer to the Remote Config request it made. */
async function openAndFetch(page, server, path = "/quiet.html") {
  const answered = page.waitForResponse(isRemoteConfig);
  await page.goto(`${server.siteOrigin}${path}`);
  await takenIn(page, answered);
}

/** Reloads the page and resolves once the Tag has the answer to the Remote Config request the new Launch made. */
async function reloadAndFetch(page) {
  const answered = page.waitForResponse(isRemoteConfig);
  await page.reload();
  await takenIn(page, answered);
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
const forgetSavedCopy = (page) => page.evaluate((key) => sessionStorage.removeItem(key), SAVED_COPY_KEY);

/** Waits for the Saved Copy this Launch's fetch writes, then removes it. Without the wait, the answer could put it back. */
async function forgetSavedCopyOnceWritten(page) {
  await page.waitForFunction((key) => sessionStorage.getItem(key) !== null, SAVED_COPY_KEY);
  await forgetSavedCopy(page);
}

module.exports = {
  SAVED_COPY_KEY,
  openWith,
  openAndFetch,
  reloadAndFetch,
  releaseRemoteConfig,
  initWith,
  forgetSavedCopy,
  forgetSavedCopyOnceWritten,
};
