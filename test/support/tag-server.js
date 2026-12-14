// The HTTP server the Tag under test talks to. It stands in for the Event Service (events
// and Remote Config) and Dolphin (the Tag is built with its two address placeholders pointing here), answers the
// End User IP request the browser intercepts, and serves the test pages and the Tag itself.
// It records every request the Tag sends and plays back the responses a test configures.
const fs = require("node:fs");
const path = require("node:path");

const EVENTS_PATH = "/event-service/api/analytic/event";
const DOLPHIN_PATH = "/dolphin";
// Remote Config is served at the root of the Event Service's host, whatever path events are sent to
const REMOTE_CONFIG_PATH = "/api/remote-config";
const IP_ADDRESS_URL = "https://api.moveo.one/api/my-ip";
const INIT_MARKER = "/* MoveoOne.init */";

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type",
};

const DEFAULT_RESPONSES = {
  events: { status: 200, body: {} },
  // An Organization that has set nothing
  remoteConfig: { status: 200, body: { version: 0 } },
  health: { status: 200, body: { status: "ok" } },
  predict: { status: 200, body: { prediction_probability: 0.85, prediction_binary: true } },
  latency: { status: 200, body: {} },
  ip: { status: 200, body: { ip: "203.0.113.7" } },
  unknown: { status: 404, body: { detail: "Not found" } },
};

/**
 * The addresses a Tag build must be given to talk to a server on `port`. Pages are served
 * from `localhost` and the services from `127.0.0.1`, so the Tag's requests are cross-origin,
 * as they are on a real website.
 */
function addressesFor(port) {
  return {
    siteOrigin: `http://localhost:${port}`,
    apiUrl: `http://127.0.0.1:${port}${EVENTS_PATH}`,
    dolphinUrl: `http://127.0.0.1:${port}${DOLPHIN_PATH}`,
    remoteConfigUrl: `http://127.0.0.1:${port}${REMOTE_CONFIG_PATH}`,
  };
}

function routeOf(pathname) {
  if (pathname === EVENTS_PATH) return "events";
  if (pathname === REMOTE_CONFIG_PATH) return "remoteConfig";
  if (pathname === `${DOLPHIN_PATH}/health`) return "health";
  if (pathname === `${DOLPHIN_PATH}/api/prediction-latency`) return "latency";
  if (pathname.startsWith(`${DOLPHIN_PATH}/api/models/`) && pathname.endsWith("/predict")) return "predict";
  if (pathname.startsWith("/event-service/") || pathname.startsWith(`${DOLPHIN_PATH}/`)) return "unknown";
  return null; // a page or the Tag script
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

class TagServer {
  /**
   * @param {object} setup
   * @param {number} setup.port - port the shared listener is on
   * @param {string} setup.tagFile - built Tag served at /tag.js
   * @param {string} setup.pagesDir - directory of test pages
   */
  constructor({ port, tagFile, pagesDir }) {
    Object.assign(this, addressesFor(port));
    this.tagFile = tagFile;
    this.pagesDir = pagesDir;
    this.initScript = "";
    /** Every request the Tag sent, in arrival order: { route, url, method, authorization, headers, body, json, time } */
    this.requests = [];
    this.responses = {};
    this.held = [];
    this.delayed = new Set();
    this.closed = false;
    this.handle = this.handle.bind(this);
  }

  // ---- what the pages load ----

  /** Pages call `MoveoOne.init(token, options)` right after loading the Tag, and keep the result in `window.moveo`. */
  pagesInit(token, options) {
    const args = [token, options].filter((arg) => arg !== undefined).map((arg) => JSON.stringify(arg));
    this.initScript = `window.moveo = MoveoOne.init(${args.join(", ")});`;
  }

  /**
   * Pages run `script` right after loading the Tag. For an init call whose arguments
   * pagesInit cannot write, such as `NaN` or a number written as `700.0`.
   */
  pagesRun(script) {
    this.initScript = script;
  }

  /** Pages load the Tag without calling `MoveoOne.init`. */
  pagesDoNotInit() {
    this.initScript = "";
  }

  /** Serve another Tag build at /tag.js from now on. */
  serveTag(tagFile) {
    this.tagFile = tagFile;
  }

  // ---- playback ----

  /**
   * Configure what a route answers from now on. Routes: events, remoteConfig, health, predict, latency, ip, unknown.
   * A response is one of
   *   { status, headers, body, delayMs }  body: object (sent as JSON) or string
   *   { ..., bodyDelayMs }                the status and headers at once, the body that much later
   *   { redirectTo, status }              3xx with a Location header (302 unless given)
   *   { drop: true }                      the connection is closed without an answer
   *   { hold: true }                      no answer until release(route) or the end of the test
   * An array answers successive requests in turn; its last entry repeats.
   */
  respond(route, response) {
    if (!(route in DEFAULT_RESPONSES)) throw new Error(`Unknown route "${route}"`);
    this.responses[route] = Array.isArray(response) ? [...response] : response;
  }

  /**
   * Answer every request now held on a route, with `response` or the route's default.
   * Later requests to the route are held again until respond() says otherwise.
   */
  release(route, response = DEFAULT_RESPONSES[route]) {
    const waiting = this.held.filter((held) => held.route === route);
    this.held = this.held.filter((held) => held.route !== route);
    waiting.forEach((held) => this.play(response, held.reply, route));
  }

  nextResponse(route) {
    const configured = this.responses[route];
    if (configured === undefined) return DEFAULT_RESPONSES[route];
    if (!Array.isArray(configured)) return configured;
    return configured.length > 1 ? configured.shift() : configured[0];
  }

  play(response, reply, route) {
    if (this.closed) return reply.drop();
    if (response.hold) {
      this.held.push({ route, reply });
      return;
    }
    if (response.delayMs) {
      const delayed = { reply };
      delayed.timer = setTimeout(() => {
        this.delayed.delete(delayed);
        this.play({ ...response, delayMs: 0 }, reply, route);
      }, response.delayMs);
      this.delayed.add(delayed);
      return;
    }
    if (response.drop) return reply.drop();
    if (response.redirectTo) {
      return reply.send({
        status: response.status || 302,
        headers: { Location: response.redirectTo, ...response.headers },
        body: "",
      });
    }
    const isText = typeof response.body === "string";
    const answer = {
      status: response.status || 200,
      headers: { "Content-Type": isText ? "text/plain" : "application/json", ...response.headers },
      body: isText ? response.body : JSON.stringify(response.body ?? {}),
    };
    if (!response.bodyDelayMs) return reply.send(answer);
    const delayed = { reply };
    const sendBody = reply.sendHead(answer);
    delayed.timer = setTimeout(() => {
      this.delayed.delete(delayed);
      sendBody();
    }, response.bodyDelayMs);
    this.delayed.add(delayed);
  }

  record(route, { url, method, headers, body }) {
    const request = {
      route,
      url,
      method,
      authorization: headers.authorization,
      headers,
      body,
      json: parseJson(body),
      time: Date.now(),
    };
    this.requests.push(request);
    return request;
  }

  // ---- requests arriving over HTTP ----

  handle(req, res) {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const route = routeOf(url.pathname);
    if (route === null) return this.servePage(url.pathname, res);

    // One connection per request. When a connection the browser is reusing is closed without an
    // answer, the browser sends the request again by itself, and a dropped request would be
    // recorded twice though the Tag sent it once.
    res.setHeader("Connection", "close");

    // A CORS preflight is the browser's request, not the Tag's: answered, not recorded.
    // (With request interception on, Playwright answers preflights itself and none arrive here.)
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS).end();
      return;
    }

    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      this.record(route, {
        url: url.href,
        method: req.method,
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      const reply = {
        send: ({ status, headers, body }) => res.writeHead(status, { ...CORS_HEADERS, ...headers }).end(body),
        // The status and headers now; the returned function sends the body and ends the answer
        sendHead: ({ status, headers, body }) => {
          res.writeHead(status, { ...CORS_HEADERS, ...headers }).flushHeaders();
          return () => res.end(body);
        },
        drop: () => req.socket.destroy(),
      };
      this.play(this.nextResponse(route), reply, route);
    });
  }

  servePage(pathname, res) {
    const headers = { "Cache-Control": "no-store" };
    if (pathname === "/favicon.ico") return res.writeHead(204).end();
    if (pathname === "/tag.js") {
      return res.writeHead(200, { ...headers, "Content-Type": CONTENT_TYPES[".js"] }).end(fs.readFileSync(this.tagFile));
    }

    let relative = pathname.endsWith("/") ? `${pathname}index.html` : pathname;
    // The single-page app answers every one of its paths with the same document
    if (relative.startsWith("/app/") && !path.extname(relative)) relative = "/app/index.html";
    const file = path.join(this.pagesDir, path.normalize(relative));
    if (!file.startsWith(this.pagesDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return res.writeHead(404, headers).end("Not found");
    }
    const contentType = CONTENT_TYPES[path.extname(file)] || "application/octet-stream";
    const content = fs.readFileSync(file, "utf8").replace(INIT_MARKER, () => this.initScript);
    res.writeHead(200, { ...headers, "Content-Type": contentType }).end(content);
  }

  // ---- the IP address request, which goes to a fixed address and reaches us through the browser's interception ----

  /** @param {import("@playwright/test").Route} route */
  answerIntercepted(route) {
    const request = route.request();
    this.record("ip", {
      url: request.url(),
      method: request.method(),
      headers: request.headers(),
      body: request.postData() || "",
    });
    const reply = {
      send: ({ status, headers, body }) =>
        route.fulfill({ status, headers: { ...CORS_HEADERS, ...headers }, body }).catch(() => {}),
      drop: () => route.abort("connectionreset").catch(() => {}),
    };
    this.play(this.nextResponse("ip"), reply, "ip");
  }

  // ---- reading what was recorded ----

  /** Requests the Tag sent to one route, in arrival order. */
  requestsTo(route) {
    return this.requests.filter((request) => request.route === route);
  }

  /** Every analytics event the Event Service received, in arrival order. */
  events() {
    return this.requestsTo("events").flatMap((request) => (request.json && request.json.events) || []);
  }

  /** Resolves with the first recorded request to `route` that satisfies `predicate`, waiting for it if needed. */
  async waitForRequest(route, predicate = () => true, { timeoutMs = 8000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.requestsTo(route).find(predicate);
      if (found) return found;
      if (Date.now() > deadline) {
        throw new Error(`No matching request to "${route}" within ${timeoutMs} ms (${this.requestsTo(route).length} received)`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** Resolves with the first received analytics event that satisfies `predicate`, waiting for it if needed. */
  async waitForEvent(predicate, options) {
    const request = await this.waitForRequest("events", (r) => ((r.json && r.json.events) || []).some(predicate), options);
    return request.json.events.find(predicate);
  }

  /** Stop answering: held and delayed requests are dropped. */
  close() {
    this.closed = true;
    this.delayed.forEach(({ timer, reply }) => {
      clearTimeout(timer);
      reply.drop();
    });
    this.delayed.clear();
    this.held.forEach((held) => held.reply.drop());
    this.held = [];
  }
}

module.exports = { TagServer, addressesFor, IP_ADDRESS_URL };
