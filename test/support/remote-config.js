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

/** How many Remote Config requests the Event Service has received. */
const asked = (server) => server.requestsTo("remoteConfig").length;

/** The text under the Saved Copy's key in the tab's sessionStorage, or null. */
const entryText = (page) => page.evaluate((key) => sessionStorage.getItem(key), SAVED_COPY_KEY);

/**
 * Pages run `init` (source text, a call of `MoveoOne.init`) and then, before anything else can
 * happen, `MoveoOne.predict`: its result, in `window.firstPrediction`, shows the predict timeout
 * in effect when init returned. No prediction is answered.
 */
function pagesPredictAtOnce(server, init = `MoveoOne.init("${TOKEN}")`) {
  server.respond("predict", { hold: true });
  server.pagesRun(`window.moveo = ${init}; MoveoOne.predict("model-1").then((result) => (window.firstPrediction = result));`);
}

/** Resolves with the result of the predict the page made right after init. */
async function firstPredictionOf(page) {
  await page.waitForFunction(() => window.firstPrediction !== undefined);
  return page.evaluate(() => window.firstPrediction);
}

/**
 * What a page can find in place of the tab's sessionStorage when it cannot be used, as
 * [what it is, a script for page.addInitScript that puts it in place].
 */
const UNUSABLE_SESSION_STORAGE = [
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
    "throws on reading, writing and removing",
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
];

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
  asked,
  entryText,
  pagesPredictAtOnce,
  firstPredictionOf,
  UNUSABLE_SESSION_STORAGE,
};
