// Playwright fixtures every test of the Tag uses. Import `test` and `expect` from here.
//
//   server      this test's TagServer: the pages, the Tag, the Event Service, Dolphin and the IP answer
//   page        a page in this test's own browser context, whose requests cannot leave the machine
//   pageOutput  every console line and every uncaught error or unhandled rejection of the context's pages
//   builtTags   the Tag builds of this worker: `current` (source or minified, per project) and `released`
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const base = require("@playwright/test");
const { buildTag } = require("./build-tag");
const { TagServer, addressesFor, IP_ADDRESS_URL } = require("./tag-server");

const ROOT = path.join(__dirname, "..", "..");
const CURRENT_SOURCE = path.join(ROOT, "src", "moveo-one.js");
const RELEASED_SOURCE = path.join(ROOT, "test", "released", "moveo-one-1.0.23.js");
const PAGES_DIR = path.join(ROOT, "test", "pages");

/** The Token the test pages initialise the Tag with. */
const TOKEN = "test-token";

const isLocal = (url) => ["localhost", "127.0.0.1"].includes(url.hostname) || !url.protocol.startsWith("http");

const test = base.test.extend({
  /** Which build of the current Tag the tests load: "source" or "minified". Set per project. */
  tagBuild: ["source", { option: true, scope: "worker" }],

  // One listening socket per worker, kept for the worker's life: its port is written into the
  // Tag builds. Each test attaches its own TagServer to it and detaches it afterwards.
  listener: [
    async ({}, use) => {
      const listener = http.createServer();
      await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
      await use(listener);
      listener.closeAllConnections();
      await new Promise((resolve) => listener.close(resolve));
    },
    { scope: "worker" },
  ],

  builtTags: [
    async ({ listener, tagBuild }, use) => {
      const { apiUrl, dolphinUrl } = addressesFor(listener.address().port);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moveo-tag-test-"));
      const current = buildTag({
        sourceFile: CURRENT_SOURCE,
        apiUrl,
        dolphinUrl,
        minify: tagBuild === "minified",
        outFile: path.join(dir, "current.js"),
      });
      const released = buildTag({
        sourceFile: RELEASED_SOURCE,
        apiUrl,
        dolphinUrl,
        minify: false,
        outFile: path.join(dir, "released.js"),
      });
      await use({ current, released });
      fs.rmSync(dir, { recursive: true, force: true });
    },
    { scope: "worker" },
  ],

  server: async ({ listener, builtTags }, use) => {
    const server = new TagServer({
      port: listener.address().port,
      tagFile: builtTags.current,
      pagesDir: PAGES_DIR,
    });
    server.pagesInit(TOKEN);
    listener.on("request", server.handle);
    await use(server);
    listener.off("request", server.handle);
    server.close();
    listener.closeAllConnections();
  },

  context: async ({ context, server }, use) => {
    // Nothing leaves the machine: a request to any other host is refused and fails the test.
    const escaped = [];
    await context.route(
      (url) => !isLocal(url),
      (route) => {
        escaped.push(route.request().url());
        return route.abort("blockedbyclient");
      }
    );
    await context.route(IP_ADDRESS_URL, (route) => server.answerIntercepted(route));
    await use(context);
    // Close the pages before the server goes away, so they cannot reach the next test's server
    await context.close();
    base.expect(escaped, "requests to hosts outside the test server").toEqual([]);
  },

  pageOutput: [
    async ({ context }, use) => {
      const output = { lines: [], errors: [] };
      context.on("console", (message) => output.lines.push({ type: message.type(), text: message.text() }));
      context.on("weberror", (webError) => output.errors.push(webError.error()));
      await use(output);
    },
    { auto: true },
  ],
});

module.exports = { test, expect: base.expect, TOKEN };
