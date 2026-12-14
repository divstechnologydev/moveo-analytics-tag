(function (window) {
    // Prevent multiple initializations
    if (window.MoveoOne) return;
  
    const API_URL = "{{API_URL}}";
    const DOLPHIN_URL = "{{DOLPHIN_URL}}";
    const LIB_VERSION = "1.0.23"; // Constant library version - cannot be changed by client

    const REDACTED_VALUE = "[REDACTED]";

    // The five settings: the key of each in the object given to MoveoOne.init, its name in the
    // log, its field in a Remote Config and the built-in default used when it is not set. A
    // setting whose default is true or false is on or off; the others are whole numbers within
    // min and max. This is the only place the ranges are written, for Options and for received
    // values alike; they must agree with the ranges of the other Moveo One clients.
    const SETTINGS = {
      calculateLatency: { label: "Latency tracking", remoteField: "latency_tracking_enabled", builtIn: true },
      predictTimeout: { label: "Predict timeout", remoteField: "predict_timeout_ms", min: 100, max: 5000, unit: "ms", builtIn: 500 },
      maxBufferSize: { label: "Max buffer size", remoteField: "max_buffer_size", min: 10, max: 5000, unit: " events", builtIn: 100 },
      flushInterval: { label: "Flush interval", remoteField: "flush_interval_ms", min: 1000, max: 300000, unit: "ms", builtIn: 5000 },
      logging: { label: "Logging", remoteField: "logging_enabled", builtIn: false },
    };

    const isOnOff = (setting) => typeof SETTINGS[setting].builtIn === "boolean";

    // A value given for a setting: true or false for one that is on or off, a whole number
    // clamped to the setting's range for the others. Anything else is not a value: undefined.
    function settingFrom(setting, value) {
      if (isOnOff(setting)) return typeof value === "boolean" ? value : undefined;
      if (!Number.isInteger(value)) return undefined;
      const { min, max } = SETTINGS[setting];
      return Math.min(max, Math.max(min, value));
    }

    // The Option that turns Remote Config off. It is not one of the settings: nothing received
    // can change it, and only the boolean false has an effect.
    const REMOTE_CONFIG_SWITCH = "remoteConfigEnabled";

    // Every key of the object given to MoveoOne.init that is an Option
    const OPTION_KEYS = [...Object.keys(SETTINGS), REMOTE_CONFIG_SWITCH];

    // The Options among the keys of the object given to MoveoOne.init. A key that is not given,
    // or whose value is not usable, is left out, so "not set" differs from "set to the default".
    // `note` receives a line for the log for each value that is not used as given.
    function readOptions(given, note) {
      const options = {};
      const ignored = (key, expected) => note(`Option ${key} ignored: not ${expected}`);
      const switchGiven = given[REMOTE_CONFIG_SWITCH];
      if (typeof switchGiven === "boolean") options[REMOTE_CONFIG_SWITCH] = switchGiven;
      else if (switchGiven !== undefined) ignored(REMOTE_CONFIG_SWITCH, "true or false");
      Object.keys(SETTINGS).forEach((setting) => {
        const requested = given[setting];
        if (requested === undefined) return;
        const value = settingFrom(setting, requested);
        if (value === undefined) {
          ignored(setting, isOnOff(setting) ? "true or false" : "a whole number");
          return;
        }
        if (value !== requested) {
          note(`Option ${setting}: ${requested} is outside ${SETTINGS[setting].min} to ${SETTINGS[setting].max}, using ${value}`);
        }
        options[setting] = value;
      });
      return options;
    }

    // What went wrong, as text for the log: the error's message, never the error itself
    function failureText(error) {
      return (error && error.message) || "unknown error";
    }

    // Remote Config is asked for on the host events are sent to, so it needs no address of its own
    const REMOTE_CONFIG_PATH = "/api/remote-config";
    const REMOTE_CONFIG_TIME_LIMIT_MS = 10000; // for the whole request, body included
    const REMOTE_CONFIG_RETRY_DELAY_MS = 5000;

    // The address the Remote Config is asked for, or undefined when the built-in event address
    // cannot be read as one. Nothing received at run time takes part in it.
    function remoteConfigAddress() {
      try {
        const address = new URL(REMOTE_CONFIG_PATH, new URL(API_URL).origin);
        address.searchParams.set("platform", "tag");
        address.searchParams.set("lib_version", LIB_VERSION);
        return address.href;
      } catch (error) {
        return undefined;
      }
    }

    // The Remote Config in use before one is received in this Launch: version 0 with nothing set
    const NO_REMOTE_CONFIG = { version: 0 };

    // What a text holds if it is the JSON of an object, otherwise undefined
    function jsonObjectIn(text) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        return undefined;
      }
      return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
    }

    // The Remote Config in the object an answer or a Saved Copy holds, with each setting under the
    // name its Option has. A field that is missing or of the wrong type is left out, without
    // discarding the rest; fields the Tag does not know are not read. A version that is not a
    // whole number from 0 up, as the contract has it, is read as 0.
    function readRemoteConfig(received) {
      const version = received.version;
      const remoteConfig = { version: Number.isSafeInteger(version) && version >= 0 ? version : 0 };
      Object.keys(SETTINGS).forEach((setting) => {
        const value = settingFrom(setting, received[SETTINGS[setting].remoteField]);
        if (value !== undefined) remoteConfig[setting] = value;
      });
      return remoteConfig;
    }

    // The Saved Copy: the last Remote Config this tab received, kept in its sessionStorage so that
    // a later Launch in the tab can use it without asking again, for 5 minutes. The key and the
    // 5 minutes are fixed here; no Option and nothing received changes them.
    const SAVED_COPY_KEY = "moveo-remote-config";
    const SAVED_COPY_YOUNG_FOR_MS = 5 * 60 * 1000;

    // The Saved Copy of the Token with this fingerprint: its Remote Config, read with the same
    // checks as a received one because the entry is not trusted; its age in milliseconds, which
    // is negative when its time is in the future; and whether it is young enough to spare the
    // request. A time in the future tells nothing of the age, so such a copy is not young.
    // Undefined when there is none: no entry, one that is not of the expected shape, one for
    // another Token, or no sessionStorage to read.
    function readSavedCopy(tokenFingerprint) {
      let text;
      try {
        text = window.sessionStorage.getItem(SAVED_COPY_KEY);
      } catch (error) {
        return undefined;
      }
      const entry = jsonObjectIn(text);
      if (entry === undefined || entry.token_fingerprint !== tokenFingerprint || !Number.isFinite(entry.fetched_at)) {
        return undefined;
      }
      const ageMs = Date.now() - entry.fetched_at;
      return { remoteConfig: readRemoteConfig(entry), ageMs, young: ageMs >= 0 && ageMs < SAVED_COPY_YOUNG_FOR_MS };
    }

    // Keeps `remoteConfig`, received now, as the Saved Copy of the Token with this fingerprint:
    // one entry with the version and the settings under their Remote Config field names, the
    // time and the fingerprint. Where sessionStorage is missing or refuses, nothing is kept and
    // nothing is thrown: returns what went wrong as text for the log, otherwise nothing.
    function writeSavedCopy(remoteConfig, tokenFingerprint) {
      const entry = { version: remoteConfig.version };
      Object.keys(SETTINGS).forEach((setting) => {
        if (remoteConfig[setting] !== undefined) entry[SETTINGS[setting].remoteField] = remoteConfig[setting];
      });
      entry.fetched_at = Date.now();
      entry.token_fingerprint = tokenFingerprint;
      try {
        window.sessionStorage.setItem(SAVED_COPY_KEY, JSON.stringify(entry));
        return undefined;
      } catch (error) {
        return failureText(error);
      }
    }

    // Removes the Saved Copy, if there is one. Where sessionStorage is missing or refuses, there
    // is nothing more to do, and nothing is thrown.
    function removeSavedCopy() {
      try {
        window.sessionStorage.removeItem(SAVED_COPY_KEY);
      } catch (error) {
        // nothing to remove, or nothing the Tag may touch
      }
    }

    // Optional DOM hooks; when absent site-wide, lookups return null / fallbacks and
    // sg, eID, eT, eV, and impression eligibility match pre–Moveo-attribute behavior.
    const DATA_MOVEO_ELEMENT_ID = "data-moveo-element-id";
    const DATA_MOVEO_ELEMENT_TYPE = "data-moveo-element-type";
    const DATA_MOVEO_ELEMENT_TRACK = "data-moveo-element-track";
    const DATA_MOVEO_ELEMENT_VALUE = "data-moveo-element-value";

    // Name/id/placeholder/aria-label fragments that indicate a sensitive field
    const SENSITIVE_NAME_REGEX = /(address|street|city|state|zip|postal|region|country|firstname|first[_-]?name|lastname|last[_-]?name|fullname|full[_-]?name|(^|[_-])name([_-]|$)|email|phone|tel|mobile|dob|birth|ssn|tax|vat|pib|jmbg|oib|iban|card|cc[_-]?num|cardnum|cvv|cvc|security[_-]?code|passport|license)/i;

    // WHATWG autofill tokens that indicate a sensitive field
    const SENSITIVE_AUTOCOMPLETE_REGEX = /^(street-address|address-line[1-3]|address-level[1-4]|postal-code|country|country-name|name|given-name|additional-name|family-name|honorific-prefix|honorific-suffix|nickname|organization|email|tel|tel-[a-z-]+|bday|bday-[a-z]+|cc-[a-z-]+|new-password|current-password|one-time-code)$/i;

    // Input types that are always sensitive
    const SENSITIVE_INPUT_TYPES = new Set(["password", "email", "tel"]);

    // CSS selectors for containers whose subtree text is sensitive (even without inputs, e.g. rendered addresses)
    const SENSITIVE_CONTAINER_SELECTOR = 'address, [itemtype*="PostalAddress"], .woocommerce-customer-details, .woocommerce-customer-details address, .customer_details, [class*="billing_address"], [class*="shipping_address"], [class*="customer-address"]';
  
    /**
     * Core MoveoOne Web Tracker
     */
    class MoveoOneWeb {
      constructor(token, options = {}) {
        this.token = token;
        this.buffer = [];
        // The Options the Integrator set; a setting that is not among them has its built-in default
        // A line for each value that was clamped or ignored, logged with the values in effect
        this.optionNotes = [];
        this.options = readOptions(options, (line) => this.optionNotes.push(line));
        // The Saved Copy this Launch began with, if any. Read here and at no other moment. With
        // Remote Config off it is not read, and one an earlier page left is removed.
        if (this.remoteConfigIsOn()) {
          this.savedCopy = readSavedCopy(this.tokenFingerprint());
        } else {
          removeSavedCopy();
        }
        // The Remote Config in use. It is replaced as a whole, never changed field by field.
        this.remoteConfig = this.savedCopy ? this.savedCopy.remoteConfig : NO_REMOTE_CONFIG;
        this.context = "WEB_STATIC";
        this.type = "STATIC_WEBSITE";
        this.storageSource = "local";
        this.userDataKeys = [];
        this.exclude_detailed_tracking = false;

        // Use persistent session ID across page loads
        this.sessionId = this.getOrCreateSessionId();
        this.started = false;
        this.pendingUpdates = []; // Queue for updates before session starts
  
        // Predefined meta fields (optional, no defaults)
        // Note: libVersion is automatically added and cannot be changed
        this.meta = {
          libVersion: LIB_VERSION, // Always include library version
        };
  
        // Additional metadata - flexible key-value pairs
        this.additionalMeta = {};
  
        // Track viewport size for resize events
        this.currentViewport = {
          width: window.innerWidth,
          height: window.innerHeight,
        };
  
        // Check if this is a page navigation within an existing session
        this.isPageNavigation = this.checkIfPageNavigation();
  
        // Impression tracking state
        this.impressionObserver = null;
        this.seenElements = new WeakSet(); // Elements currently in viewport
        this.appearedElements = new WeakSet(); // Elements that have actually appeared (sent appear event)
        this.trackedElements = new WeakSet(); // Track elements without DOM attributes
        this.trackedLinks = new WeakSet(); // Track links without DOM attributes
        this.trackedMedia = new WeakSet(); // Track media without DOM attributes
        this.pendingImpressions = []; // Queue for impression events before session starts
        this.pendingImmediateEvents = []; // Queue for immediate events before session starts
        this.elementAppearPath = new WeakMap(); // Element -> path it appeared on (used for disappear sc/eID after SPA route changes)
        this._routeChangeInstalled = false; // history.pushState/replaceState/popstate hook installed once per page
        this.landingPath = this.getCurrentPath(); // Path of the full page load (a client-side redirect can change it before start() finishes)
        this.pendingRouteViews = []; // Route page_views that happened before the session started

        // WEB_APP user-data sync state (late-login / account-switch detection)
        this._userDataSignature = "";
        this._lastUserDataCheckAt = 0;
        this._userDataSyncTimer = null;
        this._userDataSyncAttempts = 0;
  
        this.scheduleFlush();
      }

      // Flush the buffer after the flush interval in effect now, and again after each flush.
      // One firing is scheduled at a time, so a new flush interval applies from the next scheduling.
      scheduleFlush() {
        setTimeout(() => {
          this.scheduleFlush();
          this.flush();
        }, this.settingInEffect("flushInterval"));
      }
  
      // The value of a setting in effect at this moment and where it comes from: the Remote
      // Config if it sets one, otherwise the Option if set, otherwise the built-in default
      settingAndSource(setting) {
        const remote = this.remoteConfig[setting];
        if (remote !== undefined) return { value: remote, source: "Remote Config" };
        const option = this.options[setting];
        if (option !== undefined) return { value: option, source: "Option" };
        return { value: SETTINGS[setting].builtIn, source: "default" };
      }

      settingInEffect(setting) {
        return this.settingAndSource(setting).value;
      }

      // Whether Remote Config is on: unless the Integrator set the Option to false. Fixed for the
      // page, since the Options are read once, when the instance is made.
      remoteConfigIsOn() {
        return this.options[REMOTE_CONFIG_SWITCH] !== false;
      }

      // The Tag's log: one line of text in the console, printed only if logging is in effect at
      // this moment. Everything the Tag prints under the logging setting goes through here.
      // Callers give a message only: never an event, what an End User typed or clicked, or an
      // error object. The Token is taken out here, because a browser may quote it in the message
      // of an error (a Token that cannot be sent as a header).
      log(message) {
        if (!this.settingInEffect("logging")) return;
        const text = typeof this.token === "string" && this.token ? message.split(this.token).join("[Token]") : message;
        console.log(`MoveoOne: ${text}`);
      }

      // Logs the Options that were not used as given, the Remote Config version and each setting
      // in effect with its source. Called at init and whenever a Remote Config is received, so the
      // lines are also there when it is the Remote Config that turns logging on.
      logSettings() {
        this.optionNotes.forEach((line) => this.log(line));
        const values = Object.keys(SETTINGS).map((setting) => {
          const { value, source } = this.settingAndSource(setting);
          const shown = isOnOff(setting) ? (value ? "on" : "off") : `${value}${SETTINGS[setting].unit}`;
          return `${SETTINGS[setting].label}: ${shown} (${source}).`;
        });
        this.log([`Remote Config version ${this.remoteConfig.version}.`, ...values].join(" "));
      }

      // Logs how a request the Tag does not wait for ended, if it failed: an answer that is not a
      // success by its HTTP status, a request with no answer by its error's message.
      logIfFailed(what, request) {
        request.then(
          (response) => {
            if (!response.ok) this.log(`${what}: HTTP status ${response.status}`);
          },
          (error) => this.log(`${what}: ${failureText(error)}`)
        );
      }

      // Ask for the Remote Config in the background, unless a young Saved Copy is in use. Called
      // once, by MoveoOne.init: this is the only moment a Launch decides to fetch. Nothing waits
      // for the answer and nothing here throws. A failure that may pass is followed by one more
      // attempt, and that one by none.
      startRemoteConfig() {
        if (!this.remoteConfigIsOn()) {
          this.log("Remote Config is off (remoteConfigEnabled: false): it is not fetched and no Saved Copy is kept.");
          return;
        }
        const saved = this.savedCopy;
        if (saved) {
          const age = saved.ageMs < 0 ? "its time is in the future" : `${Math.floor(saved.ageMs / 1000)}s old`;
          this.log(`Saved Copy of the Remote Config in use, ${age}: ${saved.young ? "no request in this Launch" : "fetching a new one"}.`);
          if (saved.young) return;
        } else {
          this.log("No Saved Copy of the Remote Config: fetching it.");
        }
        const address = remoteConfigAddress();
        if (address === undefined) {
          this.log("Remote Config not fetched: the built-in event address cannot be read as an address.");
          return;
        }
        this.fetchRemoteConfig(address).then((failure) => {
          if (!failure) return;
          if (!failure.mayPass) {
            this.log(`Remote Config fetch failed: ${failure.reason}. It is not retried.`);
            return;
          }
          this.log(`Remote Config fetch failed: ${failure.reason}. One retry in ${REMOTE_CONFIG_RETRY_DELAY_MS}ms.`);
          setTimeout(() => {
            this.fetchRemoteConfig(address).then((again) => {
              if (again) this.log(`Remote Config retry failed: ${again.reason}. It is not retried again.`);
            });
          }, REMOTE_CONFIG_RETRY_DELAY_MS);
        });
      }

      // One request for the Remote Config. An answer that holds one puts it in use; anything else
      // leaves the one in use as it is. Never rejects. Resolves with nothing when a Remote Config
      // was received, otherwise with the failure: its reason as text for the log, and whether it
      // may pass: no response (which is also how a refused redirect and a refused preflight
      // look), the time limit, or a 5xx status.
      async fetchRemoteConfig(address) {
        // The Tag's own timer: it limits the request as a whole, up to the last byte of the body
        const abandon = new AbortController();
        const timeLimit = setTimeout(() => abandon.abort(), REMOTE_CONFIG_TIME_LIMIT_MS);
        let body;
        try {
          const response = await fetch(address, {
            method: "GET",
            headers: { Authorization: this.token },
            credentials: "omit", // no cookies
            redirect: "error", // the Token goes to the Event Service only
            cache: "no-store", // neither answered from the browser's HTTP cache nor kept in it
            signal: abandon.signal,
          });
          if (response.status !== 200) {
            return { reason: `HTTP status ${response.status}`, mayPass: response.status >= 500 };
          }
          body = await response.text();
        } catch (error) {
          const reason = abandon.signal.aborted
            ? `no response within ${REMOTE_CONFIG_TIME_LIMIT_MS}ms`
            : `no response (${failureText(error)})`;
          return { reason, mayPass: true };
        } finally {
          clearTimeout(timeLimit);
        }
        const received = jsonObjectIn(body);
        if (received === undefined) return { reason: "the response is not a JSON object", mayPass: false };
        const remoteConfig = readRemoteConfig(received);
        this.remoteConfig = remoteConfig;
        const notSaved = writeSavedCopy(remoteConfig, this.tokenFingerprint());
        this.log(`Remote Config version ${remoteConfig.version} received.`);
        if (notSaved) this.log(`Saved Copy not written: ${notSaved}`);
        this.logSettings();
        return undefined;
      }

      // What the Saved Copy carries in place of the Token, to tell one Token's copy from another's.
      // It protects nothing: the Token is readable in the page's source.
      tokenFingerprint() {
        return this.hashString(String(this.token));
      }

      // Whether the buffer holds the max buffer size in effect at this moment, or more
      bufferIsFull() {
        return this.buffer.length >= this.settingInEffect("maxBufferSize");
      }

      // Helper method to get reliable path
      getCurrentPath() {
        const pathname = window.location.pathname;
        // Return "unknown" for empty string, null, or undefined
        return pathname && pathname.trim() ? pathname : "unknown";
      }

      getPlatformInfo() {
        try {
          // Method 1: Try navigator.userAgentData (modern browsers)
          if (navigator.userAgentData && navigator.userAgentData.platform) {
            const platform = navigator.userAgentData.platform;
            if (platform && platform.trim() !== "") {
              return platform;
            }
          }

          // Method 2: Try navigator.platform (legacy, but still available)
          if (navigator.platform && navigator.platform.trim() !== "") {
            return navigator.platform;
          }

          // Method 3: Parse user agent string for platform detection
          const userAgent = navigator.userAgent;
          if (userAgent) {
            // Windows detection (various versions)
            if (userAgent.includes("Windows NT")) {
              return "Windows";
            }
            if (userAgent.includes("Windows")) {
              return "Windows";
            }
            
            // iOS detection (check BEFORE macOS since iOS includes "Mac OS X" in user agent)
            if (userAgent.includes("iPhone") || userAgent.includes("iPad")) {
              return "iOS";
            }
            
            // macOS detection
            if (userAgent.includes("Mac OS X") || userAgent.includes("Macintosh")) {
              return "macOS";
            }
            
            // Linux detection
            if (userAgent.includes("Linux")) {
              return "Linux";
            }
            
            // Android detection
            if (userAgent.includes("Android")) {
              return "Android";
            }
            
            // Chrome OS detection
            if (userAgent.includes("CrOS")) {
              return "Chrome OS";
            }
            
            // Firefox OS detection
            if (userAgent.includes("Firefox OS")) {
              return "Firefox OS";
            }
            
            // BlackBerry detection
            if (userAgent.includes("BlackBerry")) {
              return "BlackBerry";
            }
          }

          // Method 5: Try to detect from navigator properties
          if (navigator.appVersion) {
            const appVersion = navigator.appVersion.toLowerCase();
            if (appVersion.includes("win")) return "Windows";
            if (appVersion.includes("mac")) return "macOS";
            if (appVersion.includes("linux")) return "Linux";
            if (appVersion.includes("iphone") || appVersion.includes("ipad")) return "iOS";
            if (appVersion.includes("android")) return "Android";
          }

          // Final fallback
          return "Unknown";
        } catch (error) {
          // If any error occurs during platform detection, return "Unknown"
          this.log(`Error during platform detection: ${failureText(error)}`);
          return "Unknown";
        }
      }

      getLanguageInfo() {
        try {
          // Method 1: Try navigator.language (modern browsers)
          if (navigator.language && navigator.language.trim() !== "") {
            return navigator.language;
          }

          // Method 2: Try navigator.userLanguage (legacy IE)
          if (navigator.userLanguage && navigator.userLanguage.trim() !== "") {
            return navigator.userLanguage;
          }

          // Method 3: Try navigator.languages array
          if (navigator.languages && navigator.languages.length > 0) {
            const firstLanguage = navigator.languages[0];
            if (firstLanguage && firstLanguage.trim() !== "") {
              return firstLanguage;
            }
          }

          // Method 4: Try to extract from user agent
          const userAgent = navigator.userAgent;
          if (userAgent) {
            // Look for language patterns in user agent
            const langMatch = userAgent.match(/[a-z]{2}-[A-Z]{2}/);
            if (langMatch) {
              return langMatch[0];
            }
          }

          // Final fallback
          return "Unknown";
        } catch (error) {
          this.log(`Error during language detection: ${failureText(error)}`);
          return "Unknown";
        }
      }

      // Robust timezone detection with fallbacks
      getTimezoneInfo() {
        try {
          // Method 1: Try Intl.DateTimeFormat (modern browsers)
          if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
            const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
            if (timezone && timezone.trim() !== "") {
              return timezone;
            }
          }

          // Method 2: Try to get timezone offset and convert to timezone name
          const offset = new Date().getTimezoneOffset();
          if (offset !== undefined) {
            // Convert offset to timezone name
            const hours = Math.abs(Math.floor(offset / 60));
            const minutes = Math.abs(offset % 60);
            const sign = offset <= 0 ? '+' : '-';
            return `UTC${sign}${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
          }

          // Method 3: Try to detect from date string
          const dateString = new Date().toString();
          const timezoneMatch = dateString.match(/\(([^)]+)\)/);
          if (timezoneMatch && timezoneMatch[1]) {
            return timezoneMatch[1];
          }

          // Final fallback
          return "Unknown";
        } catch (error) {
          this.log(`Error during timezone detection: ${failureText(error)}`);
          return "Unknown";
        }
      }
  
      // Get existing session ID or create new one
      getOrCreateSessionId() {
        const storageKey = "moveo-session-id";
        const timestampKey = "moveo-session-timestamp";
        const sessionTimeout = 30 * 60 * 1000; // 30 minutes in milliseconds
  
        const existingSessionId = localStorage.getItem(storageKey);
        const sessionTimestamp = localStorage.getItem(timestampKey);
  
        // Check if existing session is still valid
        if (existingSessionId && sessionTimestamp) {
          const now = Date.now();
          const lastActivity = parseInt(sessionTimestamp, 10);
  
          if (now - lastActivity < sessionTimeout) {
            // Update timestamp for current activity
            localStorage.setItem(timestampKey, now.toString());
            this.isExistingSession = true;
            return existingSessionId;
          } else {
            // Session has expired - clear old session data
            localStorage.removeItem(storageKey);
            localStorage.removeItem(timestampKey);
          }
        }
  
        // Create new session
        this.isExistingSession = false;
        const newSessionId = this.generateUUID();
        localStorage.setItem(storageKey, newSessionId);
        localStorage.setItem(timestampKey, Date.now().toString());
  
        return newSessionId;
      }
  
      // Check if this is a page navigation within an existing session
      checkIfPageNavigation() {
        const lastPathKey = "moveo-last-path";
        const lastPath = localStorage.getItem(lastPathKey);
        const currentPath = this.getCurrentPath();
  
        // Store current path for next page load
        localStorage.setItem(lastPathKey, currentPath);
  
        // If we have a last path and it's different from current, it's navigation
        return lastPath && lastPath !== currentPath;
      }
  
      // Update session timestamp on activity
      updateSessionActivity() {
        const timestampKey = "moveo-session-timestamp";
        localStorage.setItem(timestampKey, Date.now().toString());
        this.maybeSyncUserDataFromStorage();
      }
  
      initialize() {
        // Prevent multiple initialize() calls
        if (this.initialized) {
          this.log("Already initialized, ignoring duplicate initialize() call");
          return;
        }
        
        this.initialized = true;
        
        // Pre-establish connection to prediction service for faster first predict request
        this.preconnectToPredictionService();
        
        // Start session asynchronously without blocking
        this.start();
  
        // Setup event listeners immediately
        this.setupClickTracking();
        this.setupDownloadOrOutboundLinkTracking();
        this.setupScrollTracking();
        this.setupNestedScrollTracking();
        this.setupFormTracking();
        this.setupHoverTracking();
        this.setupResizeTracking();
        this.setupPageUnloadTracking();
        this.setupRouteChangeTracking();
        this.setupMediaTracking();
        this.setupClipboardTracking();
  
        // Initialize impression tracking immediately (no longer waits for session)
        this.initImpressionObserver();
      }

      // Pre-establish connection to prediction service for faster first predict request
      preconnectToPredictionService() {
        try {
          // Extract domain from DOLPHIN_URL for preconnect
          const dolphinUrl = new URL(DOLPHIN_URL);
          const preconnectUrl = `${dolphinUrl.protocol}//${dolphinUrl.host}`;
          
          // Create DNS prefetch link for faster DNS resolution
          const dnsPrefetchLink = document.createElement('link');
          dnsPrefetchLink.rel = 'dns-prefetch';
          dnsPrefetchLink.href = preconnectUrl;
          document.head.appendChild(dnsPrefetchLink);
          
          // Create preconnect link element for full connection establishment
          const preconnectLink = document.createElement('link');
          preconnectLink.rel = 'preconnect';
          preconnectLink.href = preconnectUrl;
          preconnectLink.crossOrigin = 'anonymous';
          
          // Add to head to establish connection early
          document.head.appendChild(preconnectLink);
          
          this.log(`DNS prefetch and preconnect established for prediction service: ${preconnectUrl}`);
        } catch (error) {
          this.log(`Failed to establish preconnect: ${failureText(error)}`);
        }
      }

      // Warm up the prediction service with a lightweight request (ZERO performance impact)
      async warmupPredictionService() {
        // Only warmup if we have a session ID (after initialization)
        if (!this.sessionId) {
          // Retry after a short delay when session is ready
          setTimeout(() => this.warmupPredictionService(), 100);
          return;
        }

        try {
          // Use the confirmed health endpoint
          const healthEndpoint = `${DOLPHIN_URL}/health`;
          
          // Record timing for performance monitoring
          const warmupStartTime = performance.now();
          
          // Use requestIdleCallback for zero performance impact (fallback to setTimeout)
          const scheduleWarmup = (asyncCallback) => {
            if (window.requestIdleCallback) {
              window.requestIdleCallback(asyncCallback, { timeout: 1000 });
            } else {
              setTimeout(asyncCallback, 0);
            }
          };

          scheduleWarmup(async () => {
            try {
              const response = await fetch(healthEndpoint, {
                method: 'GET', // Use GET instead of HEAD for better connection establishment
                headers: {
                  'Authorization': this.token
                },
                fetchpriority: 'low', // Low priority to not interfere with other requests
                keepalive: true, // Keep connection alive for reuse
                signal: AbortSignal.timeout(2000) // 2 second timeout to prevent hanging
              });

              const warmupTime = performance.now() - warmupStartTime;
              this.log(`Warmup successful - ${response.status} in ${warmupTime.toFixed(1)}ms for ${healthEndpoint}`);
              
              // Mark warmup as completed for future predict requests
              this.warmupCompleted = true;
              this.warmupTime = warmupTime;
            } catch (error) {
              const warmupTime = performance.now() - warmupStartTime;
              this.log(`Warmup failed after ${warmupTime.toFixed(1)}ms: ${failureText(error)}`);
              
              // Mark warmup as failed but don't retry to avoid performance impact
              this.warmupCompleted = false;
            }
          });

          this.log("Prediction service warmup scheduled (zero performance impact)");
        } catch (error) {
          // Silently fail - warmup is optional
          this.log(`Warmup scheduling failed: ${failureText(error)}`);
        }
      }
  

  
      // Methods to update predefined meta fields (locale, test, softwareVersion)
      // Note: libVersion is protected and cannot be changed
      setLocale(locale) {
        this.meta.locale = locale;
        this.meta.libVersion = LIB_VERSION; // Ensure libVersion is always present
        this.queueOrSendUpdate("meta");
      }
  
      setTest(test) {
        this.meta.test = test;
        this.meta.libVersion = LIB_VERSION; // Ensure libVersion is always present
        this.queueOrSendUpdate("meta");
      }
  

  
      // Helper method to filter out null values from meta object
      filterNullMetaValues(meta) {
        const filtered = {};
        Object.keys(meta).forEach(key => {
          if (meta[key] !== null && meta[key] !== undefined) {
            filtered[key] = meta[key];
          }
        });
        return filtered;
      }

      // Helper method to queue updates before session starts or send immediately
      queueOrSendUpdate(type) {
        if (this.started) {
          // Session already started, send update immediately
          if (type === "meta") {
            this.addUpdateMetadataEvent();
          } else if (type === "additional") {
            this.addUpdateAdditionalMetadataEvent();
          }
        } else {
          // Session not started yet, queue the update
          this.pendingUpdates.push(type);
        }
      }
  
      // Process all pending updates after session starts
      processPendingUpdates() {
        const uniqueUpdates = [...new Set(this.pendingUpdates)]; // Remove duplicates
  
        uniqueUpdates.forEach((type) => {
          if (type === "meta") {
            this.addUpdateMetadataEvent();
          } else if (type === "additional") {
            this.addUpdateAdditionalMetadataEvent();
          }
        });
  
        this.pendingUpdates = []; // Clear the queue
      }
  
      // Process all pending impression events after session starts
      processPendingImpressions() {
        if (this.pendingImpressions && this.pendingImpressions.length > 0) {
          this.pendingImpressions.forEach(({ el, rect, action, timestamp, path }) => {
            // Send with original timestamp and the path the impression was observed on
            this.sendAutoImpressionWithTimestamp(el, rect, action, timestamp, path);
          });
          this.pendingImpressions = [];
        }
      }
  
      // Process all pending immediate events after session starts
      processPendingImmediateEvents() {
        if (
          this.pendingImmediateEvents &&
          this.pendingImmediateEvents.length > 0
        ) {
          this.pendingImmediateEvents.forEach(({ type, data, timestamp }) => {
            // Send with original timestamp
            this.trackImmediateWithTimestamp(type, data, timestamp);
          });
          this.pendingImmediateEvents = [];
        }
      }
  
      // Send immediate event with specific timestamp
      trackImmediateWithTimestamp(type, data, timestamp) {
        // Update session activity
        this.updateSessionActivity();
  
        const event = {
          c: this.context,
          type: "track",
          t: timestamp, // Use original timestamp
          prop: {
            sg: data.semanticGroup || "global",
            eID: data.id,
            eA: data.action,
            eT: data.type,
            eV: data.value || "",
            sc: this.getCurrentPath(),
          },
          sId: this.sessionId,
        };
  
        // Send immediately using sendBeacon for reliability
        this.sendEventImmediate(event);
      }
  
      // Send impression event with specific timestamp
      sendAutoImpressionWithTimestamp(el, rect, action, timestamp, path) {
        if (this.exclude_detailed_tracking && (action === "appear" || action === "disappear")) return;
        let value = this.computeImpressionDisplayValue(el);
        value = this.applyMoveoElementValueOverride(el, value);

        // Use the path captured when the impression was queued (a route change may have happened since)
        const section = this.resolveImpressionSection(el, action, path);

        const data = {
          semanticGroup: this.getSemanticGroup(el),
          id: this.generateStableElementId(el, section),
          type: this.getMoveoEventType(el, el.tagName.toLowerCase()),
          action: action,
          value: value,
        };

        // Create event with original timestamp
        const event = {
          c: this.context,
          type: "track",
          t: timestamp, // Use original timestamp
          prop: {
            sg: data.semanticGroup,
            eID: data.id,
            eA: data.action,
            eT: data.type,
            eV: data.value,
            sc: section,
          },
          sId: this.sessionId,
        };
  
        this.buffer.push(event);
        this.flushOrRecord(false);
      }
  
            // Helper method to add update_metadata event to buffer
      addUpdateMetadataEvent() {
        // Ensure libVersion is always present in meta and filter out null values
        const protectedMeta = this.filterNullMetaValues({
          ...this.meta,
          libVersion: LIB_VERSION,
        });

        const event = {
          c: this.context,
          type: "update_metadata",
          t: Date.now(),
          prop: {},
          meta: protectedMeta,
          additionalMeta: { ...this.additionalMeta },
          sId: this.sessionId,
        };
  
        this.buffer.push(event);
        this.flushOrRecord(false);
      }
  
      // Method to update additional metadata (flexible key-value)
      updateAdditionalMetadata(additionalData) {
        this.additionalMeta = {
          ...this.additionalMeta,
          ...additionalData,
        };
  
        this.queueOrSendUpdate("additional");
      }
  
            // Helper method to add update_metadata event to buffer
      addUpdateAdditionalMetadataEvent() {
        // Ensure libVersion is always present in meta and filter out null values
        const protectedMeta = this.filterNullMetaValues({
          ...this.meta,
          libVersion: LIB_VERSION,
        });

        const event = {
          c: this.context,
          type: "update_metadata",
          t: Date.now(),
          prop: {},
          meta: protectedMeta,
          additionalMeta: { ...this.additionalMeta },
          sId: this.sessionId,
        };
  
        this.buffer.push(event);
        this.flushOrRecord(false);
      }
  
      // Legacy method - now only updates additionalMeta
      updateMetadata(metadata) {
        this.updateAdditionalMetadata(metadata);
      }
  
      // Helper method
      flushOrRecord(force = false) {
        if (force || this.bufferIsFull()) {
          this.flush();
        }
      }
  
            track(type, data) {
        // Update session activity on any tracking event
        this.updateSessionActivity();

        const event = {
          c: this.context,
          type: "track",
          t: Date.now(),
          prop: {
            sg: data.semanticGroup || "global",
            eID: data.id,
            eA: data.action,
            eT: data.type,
            eV: data.value || "",
            // data.section is only set by impression events so a "disappear" keeps the path the element appeared on
            sc: data.section || this.getCurrentPath(),
          },
          sId: this.sessionId,
        };
  
        this.buffer.push(event);
  
        if (this.bufferIsFull()) {
          if (this.started) {
            this.flush();
          } else {
            // Wait for session to start, increase threshold temporarily
            this.log("Buffer threshold reached before session started, waiting...");
          }
        }
      }
  
      // Immediate track method for critical events (like downloads and outbound links)
      trackImmediate(type, data) {
        // Check if session is ready, if not queue the event
        if (!this.started) {
          // Queue immediate events until session is ready
          this.pendingImmediateEvents.push({
            type,
            data,
            timestamp: Date.now(),
          });
          return;
        }
  
        // Update session activity
        this.updateSessionActivity();
  
        const event = {
          c: this.context,
          type: "track",
          t: Date.now(),
          prop: {
            sg: data.semanticGroup || "global",
            eID: data.id,
            eA: data.action,
            eT: data.type,
            eV: data.value || "",
            sc: this.getCurrentPath(),
          },
          sId: this.sessionId,
        };
  
        // Merge any event-specific metadata into additionalMeta
        if (data.metadata) {
          event.additionalMeta = {
            ...event.additionalMeta,
            ...data.metadata,
          };
        }
  
        // Send immediately using sendBeacon for reliability
        this.sendEventImmediate(event);
      }
  
      // Send single event immediately using optimized approach for page unload scenarios
      sendEventImmediate(event) {
        const data = JSON.stringify({ events: [event] });
  
        // For outbound links and page unloads, we need maximum reliability
        // Use fetch with keepalive and additional optimizations
        this.logIfFailed("Failed to send an event at once", fetch(API_URL, {
          method: "POST",
          headers: {
            Authorization: this.token,
            "Content-Type": "application/json",
          },
          body: data,
          keepalive: true, // Ensures request completes even if page unloads
          // Additional options for better reliability
          signal: AbortSignal.timeout(3000), // 3 second timeout for faster response
        }));
      }
  
      loadUserDataFromStorage() {
        if (this.type !== "WEB_APP" || !this.userDataKeys || this.userDataKeys.length === 0) {
          return {};
        }
        const storage = this.storageSource === "session" ? window.sessionStorage : window.localStorage;
        const result = {};
        try {
          for (let i = 0; i < this.userDataKeys.length; i++) {
            const key = this.userDataKeys[i];
            const value = storage.getItem(key);
            if (value != null) {
              result[key] = value;
            }
          }
        } catch (e) {
          this.log(`Could not read user data from storage: ${failureText(e)}`);
        }
        return result;
      }

      // Build a stable string signature for a user-data object (sorted keys)
      computeUserDataSignature(obj) {
        return Object.keys(obj).sort().map(k => `${k}=${obj[k]}`).join("|");
      }

      // Re-read userDataKeys from storage and emit update_metadata when values changed.
      // Returns true if the signature changed (regardless of whether an event was sent).
      syncUserDataFromStorage({ force = false } = {}) {
        if (this.type !== "WEB_APP" || !this.userDataKeys || this.userDataKeys.length === 0) return false;
        const userData = this.loadUserDataFromStorage();
        const sig = this.computeUserDataSignature(userData);
        if (!force && sig === this._userDataSignature) return false;
        this._userDataSignature = sig;
        if (Object.keys(userData).length > 0) {
          this.meta = { ...this.meta, ...userData };
          this.queueOrSendUpdate("meta");
        }
        return true;
      }

      // Throttled wrapper — safe to call on every activity event.
      maybeSyncUserDataFromStorage() {
        if (!this.started) return;
        if (this.type !== "WEB_APP" || !this.userDataKeys || this.userDataKeys.length === 0) return;
        const THROTTLE_MS = 5000;
        const now = Date.now();
        if (now - this._lastUserDataCheckAt < THROTTLE_MS) return;
        this._lastUserDataCheckAt = now;
        this.syncUserDataFromStorage();
      }

      // Bounded exponential-backoff poller — fires after session starts, stops once all
      // keys are resolved or the attempt cap is reached.
      startUserDataSync() {
        if (this.type !== "WEB_APP" || !this.userDataKeys || this.userDataKeys.length === 0) return;
        this.stopUserDataSync();
        this._userDataSyncAttempts = 0;
        this._scheduleUserDataSync(1000);
      }

      _scheduleUserDataSync(delayMs) {
        const MAX_ATTEMPTS = 8;
        const MAX_DELAY_MS = 30000;
        this._userDataSyncTimer = setTimeout(() => {
          this._userDataSyncAttempts++;
          this.syncUserDataFromStorage();
          const allKeysPresent = this.userDataKeys.every(k => this.meta[k] != null);
          if (allKeysPresent || this._userDataSyncAttempts >= MAX_ATTEMPTS) return;
          this._scheduleUserDataSync(Math.min(delayMs * 2, MAX_DELAY_MS));
        }, delayMs);
      }

      stopUserDataSync() {
        if (this._userDataSyncTimer) {
          clearTimeout(this._userDataSyncTimer);
          this._userDataSyncTimer = null;
        }
      }

      enrichWithIpAddress() {
        return fetch("https://api.moveo.one/api/my-ip")
          .then((response) => response.json())
          .then((data) => ({
            // IP address from your own endpoint
            ipAddress: data.ip || "Unknown",
          }))
          .catch((err) => {
            this.log(`Failed to get IP address: ${failureText(err)}`);
            return { ipAddress: "Unknown" };
          });
      }
  
      async start() {
        // Prevent multiple start() calls
        if (this.started) {
          this.log("Session already started, ignoring duplicate start() call");
          return;
        }
        
        // If this is a page navigation, send page_navigation event instead of start_session
        if (this.isPageNavigation) {
          await this.trackPageNavigation();
          this.started = true;
          
          // Optionally warm up the prediction service (lightweight request with zero performance impact)
          this.warmupPredictionService();
          
          this.processPendingUpdates();
          this.processPendingImpressions(); // ✅ Process any pending impressions
          this.processPendingImmediateEvents(); // ✅ Process any pending immediate events
  
          // Force flush any oversized buffer that was waiting
          if (this.bufferIsFull()) {
            this.flush();
          }

          this.processPendingRouteViews();

          // Check for user data that may have appeared since the previous page (WEB_APP only)
          this.syncUserDataFromStorage();
          this.startUserDataSync();
          return;
        }
  
        // If this is an existing session (session ID was reused), don't send start_session
        if (this.isExistingSession) {
          this.started = true;
          
          // Optionally warm up the prediction service (lightweight request with zero performance impact)
          this.warmupPredictionService();
          
          this.processPendingUpdates();
          this.processPendingImpressions(); // ✅ Process any pending impressions
          this.processPendingImmediateEvents(); // ✅ Process any pending immediate events
  
          // Force flush any oversized buffer that was waiting
          if (this.bufferIsFull()) {
            this.flush();
          }
  
          // Track initial page view for the return visit
          this.trackPageView(this.landingPath);
  
          this.track("viewport_size", {
            semanticGroup: "global",
            id: this.generateGlobalEventId("viewport_size", {
              path: this.getCurrentPath(),
            }),
            type: "viewport",
            action: "viewport_size",
            value: `${this.currentViewport.width}x${this.currentViewport.height}`,
          });

          this.processPendingRouteViews();

          // Check for user data that may have appeared since the session began (WEB_APP only)
          this.syncUserDataFromStorage();
          this.startUserDataSync();
          return;
        }
  
        // This is a genuinely new session
        // Load user data from storage (WEB_APP only) and merge into session meta
        const userData = this.loadUserDataFromStorage();
        if (Object.keys(userData).length > 0) {
          this.meta = { ...this.meta, ...userData };
        }
        // Seed the signature so the poller only fires when values actually change later
        this._userDataSignature = this.computeUserDataSignature(userData);
        // Ensure libVersion is always present in meta and filter out null values
        const protectedMeta = this.filterNullMetaValues({
          ...this.meta,
          libVersion: LIB_VERSION,
        });

        const event = {
          c: this.context,
          type: "start_session",
          t: Date.now(),
          prop: {},
          meta: protectedMeta,
          additionalMeta: { ...this.additionalMeta },
          sId: this.sessionId,
        };
  
        // Extract UTM parameters
        const params = new URLSearchParams(window.location.search);
        const utmParams = {
          utm_source: params.get("utm_source") || "",
          utm_medium: params.get("utm_medium") || "",
          utm_campaign: params.get("utm_campaign") || "",
          utm_term: params.get("utm_term") || "",
          utm_content: params.get("utm_content") || "",
        };
  
        // Check returning visitor status and add to additionalMeta
        const isReturning = localStorage.getItem("moveo-returning") === "true";
  
        if (!isReturning) {
          localStorage.setItem("moveo-returning", "true");
        }
  
        // All session data goes to additionalMeta
        const sessionData = {
          userAgent: navigator.userAgent || "Unknown",
          platform: this.getPlatformInfo(),
          language: this.getLanguageInfo(),
          timezone: this.getTimezoneInfo(),
          referrer: document.referrer || "Direct",
          returningVisitor: isReturning,
        };
  
        // Screen and viewport information
        const screenData = {
          screenWidth: window.screen.width,
          screenHeight: window.screen.height,
          screenColorDepth: window.screen.colorDepth,
          devicePixelRatio: window.devicePixelRatio || 1,
        };
  
        // Get IP address data asynchronously (this is the slow part)
        const ipData = await this.enrichWithIpAddress();
  
        // Add all additional data to additionalMeta (user data is in meta, not additionalMeta)
        event.additionalMeta = {
          ...event.additionalMeta,
          ...utmParams,
          ...sessionData,
          ...screenData,
          ...ipData,
          title: document.title,
        };
  
        // Update instance additionalMeta
        this.additionalMeta = {
          ...this.additionalMeta,
          ...event.additionalMeta,
        };
  
        this.buffer.push(event);
        this.started = true; // Set started to true after adding start_session event
  
        // Optionally warm up the prediction service (lightweight request with zero performance impact)
        this.warmupPredictionService();

        // Begin polling for user data that may appear after login (WEB_APP only)
        this.startUserDataSync();
  
        // Process any pending updates that were queued before session started
        this.processPendingUpdates();
        this.processPendingImpressions(); // ✅ Process any pending impressions
        this.processPendingImmediateEvents(); // ✅ Process any pending immediate events
  
        // Force flush any oversized buffer that was waiting
        if (this.bufferIsFull()) {
          this.flush();
        }
  
        // Flush the start_session event first
        this.flush();
  
        // Track initial page view
        this.trackPageView(this.landingPath);
  
        this.track("viewport_size", {
          semanticGroup: "global",
          id: this.generateGlobalEventId("viewport_size", {
            path: this.landingPath,
          }),
          type: "viewport",
          action: "viewport_size",
          value: `${this.currentViewport.width}x${this.currentViewport.height}`,
        });

        this.processPendingRouteViews();
      }

      // page_view for a path (full load or client-side route change)
      trackPageView(path) {
        this.track("page_view", {
          semanticGroup: "global",
          id: this.generateGlobalEventId("page_view", {
            path: path,
          }),
          type: "page",
          action: "page_view",
          value: path,
          section: path,
        });
      }

      // Send route page_views that happened before the session started, after the landing page_view
      processPendingRouteViews() {
        const paths = this.pendingRouteViews;
        this.pendingRouteViews = [];
        paths.forEach((path) => this.trackPageView(path));
      }

      initImpressionObserver() {
        if (this.exclude_detailed_tracking) return;
  
        // Configuration
        const IO_THRESHOLD = 0.2; // 20% visible
        const APPEAR_DELAY = 800; // ms delay for appear events
  
        // Track pending appear events with timeouts
        const pendingAppearEvents = new Map(); // element -> timeout ID
  
        // Internals
        const schedule = (() => {
          let id;
          return (fn) => {
            cancelAnimationFrame(id);
            id = requestAnimationFrame(fn);
          };
        })();
  
        // Create intersection observer for appear/disappear events
        this.impressionObserver = new IntersectionObserver(
          (entries) => {
            schedule(() => {
              entries.forEach((e) => {
                if (e.isIntersecting && !this.seenElements.has(e.target)) {
                  // Element entered viewport - start timer for appear event
                  const timeoutId = setTimeout(() => {
                    // Check if element is still visible after delay
                    if (this.seenElements.has(e.target)) {
                      this.sendAutoImpression(
                        e.target,
                        e.boundingClientRect,
                        "appear"
                      );
                      // Mark as actually appeared (after sending appear event)
                      this.appearedElements.add(e.target);
                    }
                    // Clean up the pending event
                    pendingAppearEvents.delete(e.target);
                  }, APPEAR_DELAY);
  
                  // Store the timeout and mark as seen (currently in viewport)
                  pendingAppearEvents.set(e.target, timeoutId);
                  this.seenElements.add(e.target);
                } else if (!e.isIntersecting && this.seenElements.has(e.target)) {
                  // Element left viewport
  
                  // Cancel pending appear event if it exists
                  const pendingTimeout = pendingAppearEvents.get(e.target);
                  if (pendingTimeout) {
                    clearTimeout(pendingTimeout);
                    pendingAppearEvents.delete(e.target);
                  } else if (this.appearedElements.has(e.target)) {
                    // Element was visible long enough to have triggered appear event
                    // AND has actually appeared - so now send disappear event
                    this.sendAutoImpression(
                      e.target,
                      e.boundingClientRect,
                      "disappear"
                    );
                    // Remove from appeared elements since it's now disappeared
                    this.appearedElements.delete(e.target);
                  }
  
                  // Remove from seen elements (no longer in viewport)
                  this.seenElements.delete(e.target);
                }
              });
            });
          },
          { root: null, threshold: IO_THRESHOLD }
        );
  
        // Discovery helper
        const addIfInteresting = (el) => {
          if (!el || el.nodeType !== 1) return; // Only element nodes
  
          // Skip elements that are already being observed
          if (this.trackedElements.has(el)) return;
  
          // Use the same shouldTrackElement logic for consistency with click/hover tracking
          if (this.shouldTrackElement(el)) {
            this.impressionObserver.observe(el);
            this.trackedElements.add(el);
          }
        };
  
        // Initial DOM sweep - wait for DOM to be ready
        const performInitialScan = () => {
          document.querySelectorAll("*").forEach(addIfInteresting);
  
                      // Handle elements that are already visible when observer starts
            setTimeout(() => {
              const visibleElements = document.querySelectorAll("*");
              visibleElements.forEach((el) => {
                if (this.trackedElements.has(el)) {
                  const rect = el.getBoundingClientRect();
                  const isVisible =
                    rect.top < window.innerHeight &&
                    rect.bottom > 0 &&
                    rect.width > 0 &&
                    rect.height > 0;
  
                  if (isVisible && !this.seenElements.has(el)) {
                    // Element is already visible - send appear event immediately
                    this.seenElements.add(el);
                    this.sendAutoImpression(el, rect, "appear");
                    // Mark as actually appeared
                    this.appearedElements.add(el);
                  }
                }
              });
            }, 100); // Small delay to ensure observer is fully set up
        };
  
        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", performInitialScan);
        } else {
          performInitialScan();
        }
  
        // SPA / lazy-load support: watch for new nodes and late-added data-moveo-element-track
        const mutationObserver = new MutationObserver((mutations) => {
          mutations.forEach((mutation) => {
            if (mutation.type === "attributes") {
              const target = mutation.target;
              if (
                !target ||
                target.nodeType !== 1 ||
                !target.ownerDocument ||
                target.ownerDocument !== document
              ) {
                return;
              }
              addIfInteresting(target);
              return;
            }
            mutation.addedNodes.forEach((node) => {
              if (node.nodeType !== 1) return;
              addIfInteresting(node);
              if (node.querySelectorAll) {
                node.querySelectorAll("*").forEach(addIfInteresting);
              }
            });
          });
        });

        mutationObserver.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: [DATA_MOVEO_ELEMENT_TRACK],
        });
  
        // Clean up timeouts when page unloads to prevent memory leaks
        window.addEventListener("beforeunload", () => {
          pendingAppearEvents.forEach((timeoutId) => {
            clearTimeout(timeoutId);
          });
          pendingAppearEvents.clear();
        });
      }

      computeImpressionDisplayValue(el) {
        let value = "";

        if (el.matches("img")) {
          value =
            el.alt ||
            el.title ||
            this.getFilenameFromUrl(el.currentSrc || el.src) ||
            "image";
        } else if (el.matches("video")) {
          value =
            el.title ||
            this.getFilenameFromUrl(el.currentSrc || el.src) ||
            "video";
        } else if (el.matches("iframe")) {
          value =
            el.title || this.getFilenameFromUrl(el.src) || "embedded_content";
        } else if (el.matches("a")) {
          value =
            (el.innerText || el.textContent || "").trim() || el.href || "link";
        } else if (
          el.matches(
            "input:not([type=button]):not([type=submit]):not([type=reset])"
          )
        ) {
          const hasValue = typeof el.value === "string" && el.value.length > 0;
          if (hasValue && this.isSensitiveField(el)) {
            value = REDACTED_VALUE;
          } else if (hasValue) {
            value = el.placeholder || el.type || "input";
          } else {
            value = el.placeholder || el.type || "input";
          }
        } else if (el.matches('button,input,[role="button"]')) {
          value =
            (
              el.innerText ||
              el.value ||
              el.getAttribute("aria-label") ||
              ""
            ).trim() || "button";
        } else if (el.matches("h1,h2,h3")) {
          value = (el.innerText || el.textContent || "").trim() || "heading";
        } else if (el.matches("select")) {
          const selectedOption = el.options[el.selectedIndex];
          value = selectedOption
            ? selectedOption.text
            : el.name || "select";
        } else if (el.matches("textarea")) {
          value = el.placeholder || el.name || "textarea";
        } else if (el.matches("label")) {
          value =
            (el.innerText || el.textContent || "").trim() ||
            el.getAttribute("for") ||
            "label";
        } else if (el.matches("summary")) {
          value = (el.innerText || el.textContent || "").trim() || "summary";
        } else if (el.matches("details")) {
          value = (el.innerText || el.textContent || "").trim() || "details";
        } else if (el.matches("audio")) {
          value = el.title || this.getFilenameFromUrl(el.src) || "audio";
        } else if (
          el.matches('[role="checkbox"], [role="radio"], [role="switch"]')
        ) {
          value =
            el.getAttribute("aria-label") ||
            (el.innerText || el.textContent || "").trim() ||
            el.getAttribute("role");
        } else if (
          el.matches('[role="tab"], [role="menuitem"], [role="link"]')
        ) {
          value =
            (el.innerText || el.textContent || "").trim() ||
            el.getAttribute("aria-label") ||
            el.getAttribute("role");
        } else {
          value = (el.innerText || el.textContent || "").trim() || "text";
        }

        if (value && value !== REDACTED_VALUE && this.isSensitiveContainer(el)) {
          value = REDACTED_VALUE;
        }

        return value;
      }
  
      sendAutoImpression(el, rect, action) {
        if (this.exclude_detailed_tracking && (action === "appear" || action === "disappear")) return;
        // Check if session is ready, if not queue the impression
        if (!this.started) {
          // Queue impression events until session is ready
          this.pendingImpressions.push({
            el,
            rect,
            action,
            timestamp: Date.now(),
            path: this.getCurrentPath(), // Remember the page the impression happened on
          });
          return;
        }
  
        let value = this.computeImpressionDisplayValue(el);
        value = this.applyMoveoElementValueOverride(el, value);

        const section = this.resolveImpressionSection(el, action);

        const data = {
          semanticGroup: this.getSemanticGroup(el),
          id: this.generateStableElementId(el, section),
          type: this.getMoveoEventType(el, el.tagName.toLowerCase()),
          action: action,
          value: value,
          section: section,
        };
  
        this.track("impression", data);
      }

      // Section (page path) for an impression event. "appear" records the current path for the element;
      // "disappear" reuses the path the element appeared on, so elements removed during a client-side
      // route change keep the sc and eID of the page they were actually seen on. On regular multi-page
      // sites the path never changes within a page load, so this is identical to reading the current path.
      resolveImpressionSection(el, action, path) {
        const currentPath = path || this.getCurrentPath();
        if (action === "appear") {
          this.elementAppearPath.set(el, currentPath);
          return currentPath;
        }
        if (action === "disappear") {
          const appearPath = this.elementAppearPath.get(el);
          this.elementAppearPath.delete(el);
          return appearPath || currentPath;
        }
        return currentPath;
      }
  
      // Helper method to extract filename from URL
      getFilenameFromUrl(url) {
        if (!url) return "";
        try {
          const pathname = new URL(url).pathname;
          const filename = pathname.split("/").pop();
          return filename || "";
        } catch (e) {
          // If URL parsing fails, try to extract filename directly
          const parts = url.split("/");
          return parts[parts.length - 1] || "";
        }
      }
  
      // Helper to clean URLs (remove query params for privacy)
      cleanUrl(url) {
        if (!url) return "";
        try {
          const urlObj = new URL(url);
          return urlObj.origin + urlObj.pathname;
        } catch (e) {
          return url;
        }
      }
  
      // Helper method to get stable text content from an element (shortened for ID generation)
      getElementText(element) {
        // Comprehensive null/undefined checks
        if (!element || typeof element !== "object") return "";
  
        // Ensure it's a DOM element
        if (!element.tagName || typeof element.tagName !== "string") return "";
  
        try {
          // For form elements, only get static attributes (not dynamic values)
          if (element.tagName === "INPUT") {
            return (element.type || "input").toString();
          }
          if (element.tagName === "SELECT") {
            return (element.name || "select").toString();
          }
          if (element.tagName === "TEXTAREA") {
            return "textarea";
          }
  
          // For images, get alt text (handle SVG images too)
          if (element.tagName === "IMG") {
            return (element.alt || element.title || "image").toString();
          }
  
          // For video and audio elements, get title, src, or fallback
          if (element.tagName === "VIDEO" || element.tagName === "AUDIO") {
            const title = element.title || element.getAttribute('title');
            const src = element.src || element.currentSrc;
            const poster = element.poster; // For video elements
            
            if (title) return title;
            if (poster) return "video_with_poster";
            if (src) return element.tagName.toLowerCase() + "_media";
            return element.tagName.toLowerCase();
          }
  
          // For buttons and interactive elements, get all text content including children
          const interactiveTags = ["BUTTON", "A", "LABEL", "SUMMARY"];
          if (interactiveTags.includes(element.tagName)) {
            let text = element.textContent || element.innerText || "";
            text = text.trim().replace(/\s+/g, " ");
            return text.length > 300 ? text.substring(0, 297) + "..." : text;
          }

          // For text container elements, get all text content including children
          const textContainerTags = ["P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "DD", "DT", "TD", "TH"];
          if (textContainerTags.includes(element.tagName)) {
            let text = element.textContent || element.innerText || "";
            text = text.trim().replace(/\s+/g, " ");
            return text.length > 300 ? text.substring(0, 297) + "..." : text;
          }

          // For other elements, get direct text content (not including children)
          let text = "";

          // Safe iteration over childNodes
          if (element.childNodes && element.childNodes.length > 0) {
            for (let i = 0; i < element.childNodes.length; i++) {
              const child = element.childNodes[i];
              if (
                child &&
                child.nodeType === Node.TEXT_NODE &&
                child.textContent
              ) {
                text += child.textContent;
              }
            }
          }

          // Clean and limit the text (for ID generation purposes)
          text = text.trim().replace(/\s+/g, " ");
          return text.length > 100 ? text.substring(0, 97) + "..." : text;
        } catch (error) {
          // Fallback for any unexpected errors
          this.log(`Error getting element text: ${failureText(error)}`);
          return "";
        }
      }
  
      // Helper method to get full text content from an element (for event data)
      getElementFullText(element) {
        // Comprehensive null/undefined checks
        if (!element || typeof element !== "object") return "";
  
        // Ensure it's a DOM element
        if (!element.tagName || typeof element.tagName !== "string") return "";
  
        try {
          // For form elements, only get static attributes (not dynamic values)
          if (element.tagName === "INPUT") {
            return (element.type || "input").toString();
          }
          if (element.tagName === "SELECT") {
            return (element.name || "select").toString();
          }
          if (element.tagName === "TEXTAREA") {
            return "textarea";
          }
  
          // For images, get alt text (handle SVG images too)
          if (element.tagName === "IMG") {
            return (element.alt || element.title || "image").toString();
          }
  
          // For video and audio elements, get title, src, or fallback
          if (element.tagName === "VIDEO" || element.tagName === "AUDIO") {
            const title = element.title || element.getAttribute('title');
            const src = element.src || element.currentSrc;
            const poster = element.poster; // For video elements
            
            if (title) return title;
            if (poster) return "video_with_poster";
            if (src) return element.tagName.toLowerCase() + "_media";
            return element.tagName.toLowerCase();
          }
  
          // For buttons and interactive elements, get all text content including children
          const interactiveTags = ["BUTTON", "A", "LABEL", "SUMMARY"];
          if (interactiveTags.includes(element.tagName)) {
            let text = element.textContent || element.innerText || "";
            text = text.trim().replace(/\s+/g, " ");
            return text;
          }

          // For text container elements, get all text content including children
          const textContainerTags = ["P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "DD", "DT", "TD", "TH"];
          if (textContainerTags.includes(element.tagName)) {
            let text = element.textContent || element.innerText || "";
            text = text.trim().replace(/\s+/g, " ");
            return text;
          }

          // For other elements, get direct text content (not including children)
          let text = "";

          // Safe iteration over childNodes
          if (element.childNodes && element.childNodes.length > 0) {
            for (let i = 0; i < element.childNodes.length; i++) {
              const child = element.childNodes[i];
              if (
                child &&
                child.nodeType === Node.TEXT_NODE &&
                child.textContent
              ) {
                text += child.textContent;
              }
            }
          }

          // Clean the text but don't limit length (for event data)
          text = text.trim().replace(/\s+/g, " ");
          return text;
        } catch (error) {
          // Fallback for any unexpected errors
          this.log(`Error getting element full text: ${failureText(error)}`);
          return "";
        }
      }
  
      // New method to detect semantic group for an element
      getSemanticGroup(element) {
        // For global events, return "global"
        if (!element || element === document || element === window) {
          return "global";
        }

        const rawMoveoId = this.getMoveoDataAttrFromAncestors(
          element.parentElement,
          DATA_MOVEO_ELEMENT_ID
        );
        if (rawMoveoId != null) {
          const normalizedMoveoId = this.normalizeDataMoveoElementId(rawMoveoId);
          if (normalizedMoveoId != null) {
            return normalizedMoveoId;
          }
        }
  
        // Define semantic elements in priority order
        const otherSemanticElements = [
          "article",
          "aside",
          "nav",
          "header",
          "footer",
        ];
  
        // First, traverse up the DOM tree to find the closest section parent
        let currentElement = element;
        let sectionParent = null;
  
        while (currentElement && currentElement !== document.body) {
          const tagName = currentElement.tagName.toLowerCase();
  
          if (tagName === "section") {
            sectionParent = currentElement;
            break;
          }
  
          currentElement = currentElement.parentElement;
        }
  
        // If section found, use it as semantic parent
        if (sectionParent) {
          return this.getSemanticGroupName(sectionParent, false); // false = don't include element name
        }
  
        // Second priority: Look for div with ID (higher priority than semantic elements)
        currentElement = element;
        let divWithIdParent = null;
  
        while (currentElement && currentElement !== document.body) {
          const tagName = currentElement.tagName.toLowerCase();
  
          // Look for div with id
          if (
            tagName === "div" &&
            currentElement.id &&
            currentElement.id.trim()
          ) {
            divWithIdParent = currentElement;
            break;
          }
  
          currentElement = currentElement.parentElement;
        }
  
        // If div with ID found, use it as semantic parent
        if (divWithIdParent) {
          return this.getSemanticGroupName(divWithIdParent, false); // false = don't include element name
        }
  
        // Third priority: Look for other semantic elements
        currentElement = element;
        let semanticParent = null;
  
        while (currentElement && currentElement !== document.body) {
          const tagName = currentElement.tagName.toLowerCase();
  
          if (otherSemanticElements.includes(tagName)) {
            semanticParent = currentElement;
            break;
          }
  
          currentElement = currentElement.parentElement;
        }
  
        // If still no semantic parent, return "global"
        if (!semanticParent) {
          return "global";
        }
  
        // For non-section semantic elements, include the element name
        return this.getSemanticGroupName(semanticParent, true); // true = include element name
      }
  
      // Helper method to get semantic group name with smart naming strategy
      getSemanticGroupName(element, includeElementName) {
        const tagName = element.tagName.toLowerCase();
  
        // Smart naming strategy: Priority 1 - Element ID
        if (element.id && element.id.trim()) {
          const cleanId = this.cleanSemanticGroupName(element.id);
          return includeElementName ? `${tagName}_${cleanId}` : cleanId;
        }
  
        // Priority 2 - Use CSS classes for all semantic elements (both section and non-section)
        if (element.className && element.className.trim()) {
          const classNames = element.className
            .split(" ")
            .filter((cls) => cls.trim());
  
          // Filter out common utility classes and find meaningful ones
          const meaningfulClasses = classNames.filter((cls) => {
            const lowerCls = cls.toLowerCase();
            // Skip common utility classes and Webflow classes
            return (
              !lowerCls.match(
                /^(bg-|text-|p-|m-|w-|h-|flex|grid|block|inline|hidden|visible|opacity|border|rounded|shadow|transition|transform|hover|focus|active|disabled|container|row|col|btn|card|modal|nav|header|footer|sidebar|main|content|wrapper|section|article|aside|w-|w-embed|w-script|w-dyn-|w-tab-|w-form-|max-|min-|items-|justify-|self-|place-|gap-|space-|order-|col-span-|row-span-|aspect-|object-|overflow-|z-|relative|absolute|fixed|sticky|top-|right-|bottom-|left-|inset-)$/
              ) &&
              !lowerCls.includes("active") &&
              !lowerCls.includes("hidden")
            );
          });
  
          if (meaningfulClasses.length > 0) {
            // Take the first meaningful class
            const cleanClass = this.cleanSemanticGroupName(meaningfulClasses[0]);
            return includeElementName ? `${tagName}_${cleanClass}` : cleanClass;
          }
  
          // If no meaningful classes, try to use the first class that's not too generic
          const nonGenericClasses = classNames.filter((cls) => {
            const lowerCls = cls.toLowerCase();
            return !lowerCls.match(
              /^(container|wrapper|content|section|main|header|footer|nav|sidebar|row|col|btn|card|modal|w-|w-embed|w-script|w-dyn-|w-tab-|w-form-)$/
            );
          });
  
          if (nonGenericClasses.length > 0) {
            const cleanClass = this.cleanSemanticGroupName(nonGenericClasses[0]);
            return includeElementName ? `${tagName}_${cleanClass}` : cleanClass;
          }
        }
  
        // Priority 3 - Element position index as fallback
        const parent = element.parentElement;
  
        if (parent) {
          const siblings = Array.from(parent.children).filter(
            (child) => child.tagName.toLowerCase() === tagName
          );
  
          if (siblings.length > 1) {
            const index = siblings.indexOf(element) + 1;
            return includeElementName
              ? `${tagName}_${index}`
              : `${tagName}_${index}`;
          }
        }
  
        // Final fallback
        return includeElementName ? `${tagName}_element` : tagName;
      }
  
      // Helper method to clean semantic group names
      cleanSemanticGroupName(name) {
        if (!name) return "global";
  
        // Remove common prefixes/suffixes and clean up
        let cleaned = name
          .replace(/^[_-]+/, "") // Remove leading underscores/dashes
          .replace(/[_-]+$/, "") // Remove trailing underscores/dashes
          .replace(/[_-]+/g, "_") // Replace multiple underscores/dashes with single underscore
          .replace(/[^a-zA-Z0-9_]/g, "_") // Replace non-alphanumeric chars with underscore
          .toLowerCase();
  
        // Limit length
        if (cleaned.length > 50) {
          cleaned = cleaned.substring(0, 50);
        }
  
        return cleaned || "global";
      }

      // Shared normalization for data-moveo-element-id only; unused when clients omit those attrs.
      normalizeDataMoveoElementId(raw) {
        if (raw == null) return null;
        const t = String(raw).trim();
        if (t === "") return null;
        const cleaned = this.cleanSemanticGroupName(t);
        return cleaned !== "global" ? cleaned : null;
      }

      getMoveoDataAttrFromAncestors(el, attrName) {
        let cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.body) {
          const v = cur.getAttribute && cur.getAttribute(attrName);
          if (v != null && String(v).trim() !== "") {
            return String(v).trim();
          }
          cur = cur.parentElement;
        }
        return null;
      }

      getMoveoElementIdOnSelf(el) {
        if (!el || el.nodeType !== 1 || !el.getAttribute) return null;
        const v = el.getAttribute(DATA_MOVEO_ELEMENT_ID);
        if (v == null) return null;
        const t = String(v).trim();
        return t !== "" ? t : null;
      }

      isMoveoExplicitTrackTarget(el) {
        if (!el || el.nodeType !== 1 || !el.hasAttribute) return false;
        if (!el.hasAttribute(DATA_MOVEO_ELEMENT_TRACK)) return false;
        const v = el.getAttribute(DATA_MOVEO_ELEMENT_TRACK);
        if (v === null) return true;
        const s = String(v).trim().toLowerCase();
        if (s === "false" || s === "0") return false;
        return true;
      }

      getMoveoEventType(el, fallbackType) {
        if (!el || el.nodeType !== 1 || !el.getAttribute) return fallbackType;
        const v = el.getAttribute(DATA_MOVEO_ELEMENT_TYPE);
        if (v == null || String(v).trim() === "") return fallbackType;
        const cleaned = this.cleanSemanticGroupName(String(v).trim());
        return cleaned !== "global" ? cleaned : fallbackType;
      }

      applyMoveoElementValueOverride(el, computedValue) {
        if (!el || el.nodeType !== 1 || !el.getAttribute) return computedValue;
        const v = el.getAttribute(DATA_MOVEO_ELEMENT_VALUE);
        if (v != null && String(v).trim() !== "") return String(v).trim();
        return computedValue;
      }
  
      // Helper method to determine if an element should be tracked
      shouldTrackElement(element) {
        // Skip script, style, and other non-visible elements
        const skipTags = [
          "SCRIPT",
          "STYLE",
          "NOSCRIPT",
          "META",
          "LINK",
          "HEAD",
          "TITLE",
        ];
        if (skipTags.includes(element.tagName)) return false;

        if (this.isMoveoExplicitTrackTarget(element)) {
          if (element.id && element.id.includes("moveo")) return false;
          if (element.className && String(element.className).includes("moveo")) {
            return false;
          }
          const style = window.getComputedStyle(element);
          if (style.display === "none" || style.visibility === "hidden") {
            return false;
          }
          // Visibility is determined by IntersectionObserver; omit getBoundingClientRect here
          // so early scans do not reject nodes before layout has non-zero bounds.
          return true;
        }

        // Define interactive elements
        const interactiveTags = [
          "BUTTON",
          "A",
          "INPUT",
          "SELECT",
          "TEXTAREA",
          "LABEL",
          "SUMMARY",
          "DETAILS",
          "VIDEO",
          "AUDIO",
          "IMG",
          "IFRAME"
        ];
        
        const interactiveRoles = [
          "button",
          "link",
          "tab",
          "menuitem",
          "checkbox",
          "radio",
          "switch"
        ];

        const isInteractive = interactiveTags.includes(element.tagName) || 
                             (element.getAttribute && interactiveRoles.includes(element.getAttribute('role')));

        // For interactive elements, be more lenient with visibility checks
        if (isInteractive) {
          // Skip if element is part of tracking infrastructure
          if (element.id && element.id.includes("moveo")) return false;
          if (element.className && element.className.includes("moveo")) return false;
          
          // For interactive elements, only check if they're not completely hidden by CSS
          const style = window.getComputedStyle(element);
          if (style.display === 'none' || style.visibility === 'hidden') {
            return false;
          }
          
          // ALWAYS track interactive elements regardless of text content or getBoundingClientRect
          // This ensures buttons like "OK", "Cancel", etc. are always tracked
          return true;
        }

        // For non-interactive elements, use strict visibility check
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return false;

        // For non-interactive elements, check for meaningful content
        const text = this.getElementText(element);
        if (!text || text.length < 1) return false;

        // Skip if element is part of tracking infrastructure
        if (element.id && element.id.includes("moveo")) return false;
        if (element.className && element.className.includes("moveo")) return false;

        // Check if this is a small text element that should be excluded
        if (this.isSmallTextElement(element) && this.hasTextContainerParent(element)) {
          return false;
        }

        // Check if this is a text container element that should be excluded (nested in another text container)
        if (this.isTextContainerElement(element) && this.hasTextContainerParent(element)) {
          return false;
        }

        return true;
      }

      // Helper method to identify small text elements
      isSmallTextElement(element) {
        const smallTextTags = [
          "SPAN", "EM", "STRONG", "I", "B", "U", "S", "SMALL", "MARK", "DEL", "INS", "SUB", "SUP", "CODE", "KBD", "SAMP", "VAR", "CITE", "ABBR", "TIME", "DATA"
        ];
        return smallTextTags.includes(element.tagName);
      }

      // Helper method to identify text container elements
      isTextContainerElement(element) {
        const textContainerTags = [
          "P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "DD", "DT", "TD", "TH"
        ];
        return textContainerTags.includes(element.tagName);
      }

      // Helper method to check if element has a text container parent
      hasTextContainerParent(element) {
        const textContainerTags = [
          "P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "DD", "DT", "TD", "TH"
        ];
        
        let current = element.parentElement;
        while (current && current !== document.body) {
          // Check if current element is a text container
          if (textContainerTags.includes(current.tagName)) {
            // Verify it has meaningful text content
            const parentText = this.getElementText(current);
            if (parentText && parentText.trim().length > 0) {
              return true;
            }
          }
          
          current = current.parentElement;
        }
        
        return false;
      }
  
      // Enhanced hover tracking for all elements with text
      setupHoverTracking() {
        let hoverTimeout;
        const HOVER_DELAY = 1500; // Track hovers that last at least 1.5 seconds
  
        document.addEventListener("mouseover", (event) => {
          const target = event.target;
  
          // Clear any existing hover timeout
          clearTimeout(hoverTimeout);
  
          // Check if we should track this element
          if (!this.shouldTrackElement(target)) return;
  
          // Set timeout to track sustained hover
          hoverTimeout = setTimeout(() => {
            const isSensitive =
              this.isSensitiveField(target) || this.isSensitiveContainer(target);
            let elementText = isSensitive
              ? REDACTED_VALUE
              : this.getElementFullText(target);
            elementText = this.applyMoveoElementValueOverride(target, elementText);

            const data = {
              semanticGroup: this.getSemanticGroup(target),
              id: this.generateStableElementId(target),
              type: this.getMoveoEventType(target, target.tagName.toLowerCase()),
              action: "hover",
              value: elementText,
            };

            this.track("hover", data);
          }, HOVER_DELAY);
        });
  
        // Clear timeout when mouse leaves
        document.addEventListener("mouseout", (event) => {
          clearTimeout(hoverTimeout);
        });
      }
  
      async trackPageNavigation() {
        // Track page view for the new page - send immediately to ensure proper ordering
        const event = {
          c: this.context,
          type: "track",
          t: Date.now(),
          prop: {
            sg: "global",
            eID: this.generateGlobalEventId("page_view", {
              path: this.getCurrentPath(),
            }),
            eA: "page_view",
            eT: "page",
            eV: this.getCurrentPath() || "",
            sc: this.getCurrentPath() || "unknown",
          },
          sId: this.sessionId,
        };
  
        // Send page view immediately to ensure it's processed before any user interactions
        this.sendEventImmediate(event);
      }
  
      // Helper method to check if a URL is outbound
      isOutboundLink(url) {
        try {
          const link = new URL(url, window.location.href);
          const currentDomain = window.location.hostname;
  
          // Check if it's a different domain
          return (
            link.hostname !== currentDomain && link.protocol.startsWith("http")
          );
        } catch (e) {
          return false;
        }
      }
  
      // Updated method name and functionality
      setupDownloadOrOutboundLinkTracking() {
        // Function to track existing download and outbound links
        const trackLinks = () => {
          const links = document.querySelectorAll("a[href]");
  
          links.forEach((link) => {
            // Skip if already tracked
            if (this.trackedLinks.has(link)) return;
  
            const url = link.href;
  
            // Check if it's a downloadable file
            const isDownloadable = url.match(
              /\.(pdf|zip|docx?|xlsx?|pptx?|txt|csv|json|xml|gz|tar|rar|7z|exe|dmg|pkg|deb|rpm|iso|img|mp3|mp4|avi|mov|wmv|flv|webm|ogg|wav|flac)$/i
            );
  
            // Check if it's an outbound link
            const isOutbound = this.isOutboundLink(url);
  
            // Only track if it's either downloadable or outbound
            if (isDownloadable || isOutbound) {
              this.trackedLinks.add(link);
  
              link.addEventListener("click", (event) => {
                if (isDownloadable) {
                  // Handle download tracking
                  const filename = url.split("/").pop() || url;
                  const fileExtension = filename.split(".").pop() || "unknown";
  
                  this.trackImmediate("download", {
                    semanticGroup: this.getSemanticGroup(link),
                    id: this.generateStableElementId(link),
                    type: "download",
                    action: "click",
                    value: filename,
                  });
  
                  this.log("Download tracked");
                } else if (isOutbound) {
                  // Handle outbound link tracking with improved reliability
                  const domain = new URL(url).hostname;
  
                  // Track the outbound link immediately (don't prevent default behavior)
                  this.trackImmediate("outbound_link", {
                    semanticGroup: this.getSemanticGroup(link),
                    id: this.generateStableElementId(link),
                    type: "outbound_link",
                    action: "click",
                    value: url,
                  });
  
                  this.log("Outbound link tracked");
                  
                  // Let the browser handle navigation naturally (new tab, same tab, etc.)
                  // The trackImmediate method uses keepalive to ensure the request completes
                }
              });
            }
          });
        };
  
        // Track links on initial load
        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", trackLinks);
        } else {
          trackLinks();
        }
  
        // Watch for dynamically added links
        const setupLinkObserver = () => {
          const targetNode = document.body || document.documentElement;
          if (targetNode) {
            const observer = new MutationObserver(() => {
              trackLinks();
            });
  
            observer.observe(targetNode, {
              childList: true,
              subtree: true,
            });
          }
        };
  
        if (document.body) {
          setupLinkObserver();
        } else {
          document.addEventListener("DOMContentLoaded", setupLinkObserver);
        }
      }
  
      setupPageUnloadTracking() {
        // Track when user leaves the page
        window.addEventListener("beforeunload", () => {
          // Send any remaining events immediately; drain buffer like flush() so events are not resent later
          if (this.buffer.length > 0) {
            const dataToSend = [...this.buffer];
            this.buffer = [];
            const data = JSON.stringify({ events: dataToSend });
            this.logIfFailed("Failed to send events before unload", fetch(API_URL, {
              method: "POST",
              headers: {
                Authorization: this.token,
                "Content-Type": "application/json",
              },
              body: data,
              keepalive: true, // Ensures request completes even if page unloads
              signal: AbortSignal.timeout(5000), // 5 second timeout
            }));
          }
  
          // Update session timestamp
          this.updateSessionActivity();
        });
  
        // Backup: Also listen for pagehide event (more reliable than beforeunload)
        window.addEventListener("pagehide", () => {
          // Send any remaining events immediately; drain buffer like flush() so events are not resent later
          if (this.buffer.length > 0) {
            const dataToSend = [...this.buffer];
            this.buffer = [];
            const data = JSON.stringify({ events: dataToSend });
            this.logIfFailed("Failed to send events on pagehide", fetch(API_URL, {
              method: "POST",
              headers: {
                Authorization: this.token,
                "Content-Type": "application/json",
              },
              body: data,
              keepalive: true,
              signal: AbortSignal.timeout(5000),
            }));
          }
  
          // Update session timestamp
          this.updateSessionActivity();
        });
  
        // Also track page visibility changes
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "hidden") {
            this.updateSessionActivity();
            // Flush any pending events when page becomes hidden
            if (this.buffer.length > 0) {
              this.flush();
            }
  
            // Track when user switches away from the page
            this.track("visibility_change", {
              semanticGroup: "global",
              id: this.generateGlobalEventId("visibility_change", {
                state: "hidden",
              }),
              type: "hidden",
              action: "visibility_change",
              value: "page_hidden",
            });
          } else if (document.visibilityState === "visible") {
            this.updateSessionActivity();
  
            // Track when user returns to the page
            this.track("visibility_change", {
              semanticGroup: "global",
              id: this.generateGlobalEventId("visibility_change", {
                state: "visible",
              }),
              type: "visible",
              action: "visibility_change",
              value: "page_visible",
            });
          }
        });
      }
  
      // Normalize a path for "did the page change" comparisons only: treat "/pricing" and "/pricing/" as the same page
      normalizePathForComparison(path) {
        if (typeof path !== "string") return path;
        return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
      }

      // Client-side route changes (Next.js, React Router, Vue Router, ...) swap the page without a full load,
      // so start() never runs again. Wrap history.pushState/replaceState and listen to popstate (back/forward)
      // and send the same page_view event a full page load sends whenever the path changes.
      // Hash-only and query-only changes are ignored. Regular multi-page sites never call pushState, so the
      // hook stays idle there.
      setupRouteChangeTracking() {
        if (this._routeChangeInstalled) return;
        if (
          typeof window.history === "undefined" ||
          typeof window.history.pushState !== "function"
        ) {
          return;
        }
        this._routeChangeInstalled = true;

        let lastPath = this.normalizePathForComparison(this.getCurrentPath());

        const onRouteChange = () => {
          // Tracking must never break the host site's navigation
          try {
            const path = this.getCurrentPath();
            const comparablePath = this.normalizePathForComparison(path);
            if (comparablePath === lastPath) return;
            lastPath = comparablePath;

            // Keep the stored path in sync so a later full reload is classified correctly
            try {
              localStorage.setItem("moveo-last-path", path);
            } catch (e) {
              // Storage may be unavailable; page_view below is still sent
            }

            if (!this.started) {
              // start() has not sent the landing page_view yet; send this one right after it
              this.pendingRouteViews.push(path);
              return;
            }
            this.trackPageView(path);
          } catch (error) {
            this.log(`Route change tracking failed: ${failureText(error)}`);
          }
        };

        ["pushState", "replaceState"].forEach((method) => {
          const original = window.history[method];
          if (typeof original !== "function") return;
          window.history[method] = function (...args) {
            // Call the original first so other wrappers (frameworks, other analytics) keep working
            const result = original.apply(this, args);
            onRouteChange();
            return result;
          };
        });

        window.addEventListener("popstate", onRouteChange);
      }

      setupMediaTracking() {
        // Track existing media elements
        const trackMediaElements = () => {
          const mediaElements = document.querySelectorAll("video, audio");
  
          mediaElements.forEach((media) => {
            // Avoid duplicate listeners by checking if already tracked
            if (this.trackedMedia.has(media)) return;
            this.trackedMedia.add(media);
  
            const mediaType = media.tagName.toLowerCase();
            const mediaId = this.generateStableElementId(media);
  
            media.addEventListener("play", () => {
              this.track("media_play", {
                semanticGroup: this.getSemanticGroup(media),
                id: mediaId,
                type: this.getMoveoEventType(media, mediaType),
                action: "media_play",
                value: this.applyMoveoElementValueOverride(media, ""),
              });
            });
  
            media.addEventListener("pause", () => {
              this.track("media_pause", {
                semanticGroup: this.getSemanticGroup(media),
                id: mediaId,
                type: this.getMoveoEventType(media, mediaType),
                action: "media_pause",
                value: this.applyMoveoElementValueOverride(media, ""),
              });
            });
  
            media.addEventListener("ended", () => {
              this.track("media_complete", {
                semanticGroup: this.getSemanticGroup(media),
                id: mediaId,
                type: this.getMoveoEventType(media, mediaType),
                action: "media_complete",
                value: this.applyMoveoElementValueOverride(media, ""),
              });
            });
          });
        };
  
        // Track media elements on initial load
        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", trackMediaElements);
        } else {
          trackMediaElements();
        }
  
        // Watch for dynamically added media elements
        // Only set up observer if document.body exists, otherwise wait for DOM ready
        const setupObserver = () => {
          const targetNode = document.body || document.documentElement;
          if (targetNode) {
            const observer = new MutationObserver(() => {
              trackMediaElements();
            });
  
            observer.observe(targetNode, {
              childList: true,
              subtree: true,
            });
          }
        };
  
        if (document.body) {
          setupObserver();
        } else {
          document.addEventListener("DOMContentLoaded", setupObserver);
        }
      }
  
      setupClipboardTracking() {
        document.addEventListener("copy", (e) => {
          const text = window.getSelection().toString();
  
          // Only track if there's actual text selected
          if (text && text.trim().length > 0) {
            // Get the semantic group from the selection's anchor node
            const selection = window.getSelection();
            const anchorElement = selection.anchorNode
              ? selection.anchorNode.nodeType === Node.ELEMENT_NODE
                ? selection.anchorNode
                : selection.anchorNode.parentElement
              : null;
  
            this.track("copy", {
              semanticGroup: this.getSemanticGroup(anchorElement),
              id: anchorElement
                ? this.generateStableElementId(anchorElement)
                : "copy_text",
              type: "clipboard",
              action: "copy",
              value: text,
            });
          }
        });
      }
  
      flush() {
        if (this.buffer.length === 0) return;
  
        const dataToSend = [...this.buffer];
        this.buffer = [];
  
        // How many, never the events themselves
        this.log(`Sending ${dataToSend.length} ${dataToSend.length === 1 ? "event" : "events"}`);
  
        this.logIfFailed("Failed to send events", fetch(API_URL, {
          method: "POST",
          headers: {
            Authorization: this.token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ events: dataToSend }),
        }));
      }
  
      // Enhanced click tracking for all elements with text
      setupClickTracking() {
        // Function to handle click events
        const handleClick = (event) => {
          let target = event.target;
  
          // Find the closest interactive element if we clicked on a child
          const findInteractiveParent = (element) => {
            const interactiveTags = ["BUTTON", "A", "INPUT", "SELECT", "TEXTAREA", "LABEL", "SUMMARY", "VIDEO", "AUDIO", "IMG", "IFRAME"];
            const interactiveRoles = ["button", "link", "tab", "menuitem", "checkbox", "radio", "switch"];
            
            let current = element;
            while (current && current !== document.body) {
              if (interactiveTags.includes(current.tagName) || 
                  (current.getAttribute && interactiveRoles.includes(current.getAttribute('role')))) {
                return current;
              }
              current = current.parentElement;
            }
            return element; // Return original if no interactive parent found
          };
  
          // Try to find the actual interactive element that was clicked
          const interactiveElement = findInteractiveParent(target);
          
          // Check if we should track this element
          if (!this.shouldTrackElement(interactiveElement)) {
            this.log("Click not tracked");
            return;
          }
  
          // Skip download and outbound links as they're handled separately by setupDownloadOrOutboundLinkTracking
          if (interactiveElement.tagName === "A" && interactiveElement.href) {
            const isDownloadable = interactiveElement.href.match(
              /\.(pdf|zip|docx?|xlsx?|pptx?|txt|csv|json|xml|gz|tar|rar|7z|exe|dmg|pkg|deb|rpm|iso|img|mp3|mp4|avi|mov|wmv|flv|webm|ogg|wav|flac)$/i
            );
            const isOutbound = this.isOutboundLink(interactiveElement.href);
  
            if (isDownloadable || isOutbound) {
              return;
            }
          }
  
          // Get the text content of the clicked element (redact if sensitive)
          const isSensitiveClick =
            this.isSensitiveField(interactiveElement) ||
            this.isSensitiveContainer(interactiveElement);
          let elementText = isSensitiveClick
            ? REDACTED_VALUE
            : this.getElementFullText(interactiveElement);
          elementText = this.applyMoveoElementValueOverride(
            interactiveElement,
            elementText
          );

          const data = {
            semanticGroup: this.getSemanticGroup(interactiveElement),
            id: this.generateStableElementId(interactiveElement),
            type: this.getMoveoEventType(
              interactiveElement,
              interactiveElement.tagName.toLowerCase()
            ),
            action: "click",
            value: elementText,
          };
  
          // Use immediate tracking for internal navigation links to prevent race conditions
          if (interactiveElement.tagName === "A" && interactiveElement.href) {
            try {
              const linkUrl = new URL(interactiveElement.href, window.location.href);
              const currentUrl = new URL(window.location.href);
  
              // Only handle internal navigation (same domain, different path)
              // Outbound links are handled by setupDownloadOrOutboundLinkTracking
              if (
                linkUrl.hostname === currentUrl.hostname &&
                linkUrl.pathname !== currentUrl.pathname
              ) {
                this.trackImmediate("click", data);
                return;
              }
            } catch (e) {
              // If URL parsing fails, fall back to buffered tracking. The error's message is not
              // logged: some browsers quote the address in it, and the address is what was clicked.
              this.log("Failed to parse URL for click tracking");
            }
          }
  
          // Use buffered tracking for non-navigation clicks
          this.track("click", data);
          
          this.log("Click tracked");
        };
  
        // Single document-level listener: clicks bubble to document, so dynamically
        // added content (e.g. Vue/React) is tracked without attaching per-node listeners.
        // Attaching handleClick to every new node caused duplicate events (one per ancestor).
        document.addEventListener("click", handleClick);

        // NOTE: The MutationObserver below is intentionally disabled.
        // It attached handleClick to every newly added node AND all its descendants,
        // which caused duplicate click events because a single click bubbles through
        // multiple ancestors that all had the same handler attached.
        // The document-level listener above already covers dynamically added elements
        // via event bubbling — no per-node listeners are needed.
        //
        // const observer = new MutationObserver((mutations) => {
        //   mutations.forEach((mutation) => {
        //     mutation.addedNodes.forEach((node) => {
        //       if (node.nodeType === Node.ELEMENT_NODE) {
        //         if (node.addEventListener) {
        //           node.addEventListener("click", handleClick);
        //         }
        //         if (node.querySelectorAll) {
        //           node.querySelectorAll("*").forEach((child) => {
        //             if (child.addEventListener) {
        //               child.addEventListener("click", handleClick);
        //             }
        //           });
        //         }
        //       }
        //     });
        //   });
        // });
        //
        // observer.observe(document.body, {
        //   childList: true,
        //   subtree: true
        // });
      }
  
      setupScrollTracking() {
        let lastScrollPosition = 0;
        let scrollTimeout;
  
        window.addEventListener("scroll", () => {
          clearTimeout(scrollTimeout);
  
          scrollTimeout = setTimeout(() => {
            const scrollPosition = window.scrollY;
            const documentHeight =
              document.documentElement.scrollHeight - window.innerHeight;
            const scrollPercentage = Math.round(
              (scrollPosition / documentHeight) * 100
            );
  
            if (Math.abs(scrollPosition - lastScrollPosition) > 100) {
              this.track("scroll", {
                semanticGroup: "global",
                id: this.generateGlobalEventId("scroll", {
                  scrollPercentage: scrollPercentage,
                }),
                type: "scroll",
                action: "scroll",
                value: scrollPercentage.toString(),
              });
  
              lastScrollPosition = scrollPosition;
            }
          }, 500);
        });
      }

      /**
       * Heuristic score for nested scroll containers (higher = more "important").
       * Returns null if the element should not be tracked as a scroll container.
       */
      getNestedScrollContainerScore(element) {
        if (!element || element.nodeType !== 1) return null;

        const skipTags = [
          "SCRIPT",
          "STYLE",
          "NOSCRIPT",
          "META",
          "LINK",
          "HEAD",
          "TITLE",
        ];
        if (skipTags.includes(element.tagName)) return null;

        try {
          const rootScroller = document.scrollingElement;
          if (rootScroller && element === rootScroller) return null;
        } catch (e) {
          return null;
        }

        if (element.id && String(element.id).includes("moveo")) return null;
        const cn = element.className;
        if (typeof cn === "string" && cn.includes("moveo")) return null;

        let style;
        try {
          style = window.getComputedStyle(element);
        } catch (e) {
          return null;
        }

        const oy = style.overflowY;
        if (oy !== "auto" && oy !== "scroll") return null;

        const maxScrollY = element.scrollHeight - element.clientHeight;
        const minScrollRange = 100;
        if (maxScrollY < minScrollRange) return null;

        // Min footprint: exclude tiny menus/tooltips but allow compact panels (e.g. 140px test/demo UIs)
        const minClientHeight = 100;
        const minClientWidth = 100;
        if (element.clientHeight < minClientHeight || element.clientWidth < minClientWidth) {
          return null;
        }

        return maxScrollY * element.clientWidth;
      }

      setupNestedScrollTracking() {
        // Same policy as setupScrollTracking: not gated by exclude_detailed_tracking
        // (that flag only affects appear/disappear impressions, etc.)

        const MAX_CONTAINERS = 50;
        const DEBOUNCE_MS = 250;
        const SCROLL_IDLE_MS = 500;
        const SCROLL_DELTA_PX = 100;

        const candidateElements = new Set();
        const attachedHandlers = new Map();
        const scrollState = new WeakMap();

        let reconcileTimer = null;
        const scheduleReconcile = () => {
          clearTimeout(reconcileTimer);
          reconcileTimer = setTimeout(() => {
            reconcile();
          }, DEBOUNCE_MS);
        };

        const purgeSubtree = (node) => {
          const visit = (el) => {
            candidateElements.delete(el);
            if (attachedHandlers.has(el)) {
              const handler = attachedHandlers.get(el);
              const st = scrollState.get(el);
              if (st && st.timeout) clearTimeout(st.timeout);
              el.removeEventListener("scroll", handler, { passive: true });
              attachedHandlers.delete(el);
              scrollState.delete(el);
            }
          };

          if (node.nodeType === 1) {
            visit(node);
            if (node.querySelectorAll) {
              node.querySelectorAll("*").forEach(visit);
            }
          }
        };

        const considerElement = (el) => {
          if (!el || el.nodeType !== 1) return;
          const score = this.getNestedScrollContainerScore(el);
          if (score != null) candidateElements.add(el);
        };

        const reconcile = () => {
          const ranked = [];
          for (const el of Array.from(candidateElements)) {
            if (!el.isConnected) {
              candidateElements.delete(el);
              continue;
            }
            const score = this.getNestedScrollContainerScore(el);
            if (score == null) {
              candidateElements.delete(el);
              continue;
            }
            ranked.push({ el, score });
          }

          ranked.sort((a, b) => b.score - a.score);
          const desired = new Set(
            ranked.slice(0, MAX_CONTAINERS).map((r) => r.el)
          );

          for (const el of Array.from(attachedHandlers.keys())) {
            if (!desired.has(el)) {
              const handler = attachedHandlers.get(el);
              const st = scrollState.get(el);
              if (st && st.timeout) clearTimeout(st.timeout);
              el.removeEventListener("scroll", handler, { passive: true });
              attachedHandlers.delete(el);
              scrollState.delete(el);
            }
          }

          desired.forEach((el) => {
            if (attachedHandlers.has(el)) return;

            const containerId = this.generateStableElementId(el);
            const state = { lastTop: 0, timeout: null };
            scrollState.set(el, state);

            const handler = () => {
              clearTimeout(state.timeout);
              state.timeout = setTimeout(() => {
                const top = el.scrollTop;
                const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
                const scrollPercentage = Math.round((top / maxScroll) * 100);

                if (Math.abs(top - state.lastTop) > SCROLL_DELTA_PX) {
                  this.track("scroll", {
                    semanticGroup: this.getSemanticGroup(el),
                    id: this.generateGlobalEventId("scroll", {
                      scrollPercentage: scrollPercentage,
                      scrollContainerId: containerId,
                    }),
                    type: "scroll",
                    action: "scroll",
                    value: scrollPercentage.toString(),
                  });
                  state.lastTop = top;
                }
              }, SCROLL_IDLE_MS);
            };

            el.addEventListener("scroll", handler, { passive: true });
            attachedHandlers.set(el, handler);
          });
        };

        const performInitialScan = () => {
          document.querySelectorAll("*").forEach(considerElement);
          scheduleReconcile();
        };

        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", performInitialScan);
        } else {
          performInitialScan();
        }

        const mutationObserver = new MutationObserver((mutations) => {
          let touched = false;
          mutations.forEach((mutation) => {
            mutation.addedNodes.forEach((node) => {
              if (node.nodeType === 1) {
                considerElement(node);
                if (node.querySelectorAll) {
                  node.querySelectorAll("*").forEach(considerElement);
                }
                touched = true;
              }
            });
            mutation.removedNodes.forEach((node) => {
              purgeSubtree(node);
              touched = true;
            });
          });
          if (touched) scheduleReconcile();
        });

        mutationObserver.observe(document.documentElement, {
          childList: true,
          subtree: true,
        });

        const rescanScrollContainers = () => {
          document.querySelectorAll("*").forEach(considerElement);
          scheduleReconcile();
        };
        if (document.readyState === "complete") {
          rescanScrollContainers();
        } else {
          window.addEventListener("load", rescanScrollContainers);
        }

        window.addEventListener("beforeunload", () => {
          clearTimeout(reconcileTimer);
          attachedHandlers.forEach((handler, el) => {
            const st = scrollState.get(el);
            if (st && st.timeout) clearTimeout(st.timeout);
            el.removeEventListener("scroll", handler, { passive: true });
          });
          attachedHandlers.clear();
        });
      }
  
      setupFormTracking() {
        document.addEventListener("submit", (event) => {
          const form = event.target;
  
          // Use immediate tracking for form submissions to prevent race conditions
          this.trackImmediate("form_submit", {
            semanticGroup: this.getSemanticGroup(form),
            id: this.generateStableElementId(form),
            type: this.getMoveoEventType(form, "form"),
            action: "form_submit",
            value: this.applyMoveoElementValueOverride(form, ""),
          });
        });
  
        document.addEventListener("change", (event) => {
          const target = event.target;
          if (
            ["select", "input", "textarea"].includes(target.tagName.toLowerCase())
          ) {
            const isSensitiveChange =
              target.type === "password" || this.isSensitiveField(target);
            const rawChangeValue = isSensitiveChange
              ? REDACTED_VALUE
              : target.value;
            this.track("form_change", {
              semanticGroup: this.getSemanticGroup(target),
              id: this.generateStableElementId(target),
              type: this.getMoveoEventType(
                target,
                target.type || target.tagName.toLowerCase()
              ),
              action: "form_change",
              value: this.applyMoveoElementValueOverride(target, rawChangeValue),
            });
          }
        });
      }
  
      setupResizeTracking() {
        let resizeTimeout;
  
        window.addEventListener("resize", () => {
          clearTimeout(resizeTimeout);
  
          resizeTimeout = setTimeout(() => {
            const newViewport = {
              width: window.innerWidth,
              height: window.innerHeight,
            };
  
            // Only track if there's a significant change
            if (
              Math.abs(newViewport.width - this.currentViewport.width) > 50 ||
              Math.abs(newViewport.height - this.currentViewport.height) > 50
            ) {
              this.track("viewport_resize", {
                semanticGroup: "global",
                id: this.generateGlobalEventId("viewport_resize", {
                  width: newViewport.width,
                  height: newViewport.height,
                }),
                type: "resize",
                action: "viewport_resize",
                value: `${newViewport.width}x${newViewport.height}`,
              });
  
              this.currentViewport = newViewport;
            }
          }, 300);
        });
      }
  
      // Detect free-text form fields that likely contain PII (address, name, email, phone, etc.)
      isSensitiveField(el) {
        if (!el || el.nodeType !== 1) return false;

        const tag = el.tagName;
        const isFormControl =
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          (el.isContentEditable === true);

        if (!isFormControl) return false;

        // Radio/checkbox-like inputs and <select> dropdowns only emit predefined option
        // labels/values (not free-form user input), so they are never treated as sensitive
        // even when their name is "country", "state", etc.
        if (tag === "SELECT") return false;

        // textareas and contenteditable are always free-form text -> treat as sensitive
        if (tag === "TEXTAREA" || el.isContentEditable === true) return true;

        if (tag === "INPUT") {
          const inputType = (el.type || "text").toLowerCase();
          if (SENSITIVE_INPUT_TYPES.has(inputType)) return true;
          // Non-text inputs (checkbox, radio, submit, button, file, color, range, etc.) are safe
          const textLikeTypes = new Set([
            "text", "search", "url", "number", "date", "datetime-local",
            "month", "week", "time"
          ]);
          if (!textLikeTypes.has(inputType)) return false;
        }

        // Check identifying attributes
        const autocomplete = (el.getAttribute && el.getAttribute("autocomplete")) || "";
        if (autocomplete) {
          // autocomplete may contain tokens like "shipping street-address"
          const tokens = autocomplete.split(/\s+/);
          for (let i = 0; i < tokens.length; i++) {
            if (SENSITIVE_AUTOCOMPLETE_REGEX.test(tokens[i])) return true;
          }
        }

        const name = el.name || "";
        const id = el.id || "";
        const placeholder = (el.getAttribute && el.getAttribute("placeholder")) || "";
        const ariaLabel = (el.getAttribute && el.getAttribute("aria-label")) || "";
        if (SENSITIVE_NAME_REGEX.test(name) ||
            SENSITIVE_NAME_REGEX.test(id) ||
            SENSITIVE_NAME_REGEX.test(placeholder) ||
            SENSITIVE_NAME_REGEX.test(ariaLabel)) {
          return true;
        }

        // Check associated <label for="...">
        try {
          if (id && document.querySelector) {
            const escapedId = (window.CSS && CSS.escape) ? CSS.escape(id) : id.replace(/"/g, '\\"');
            const lbl = document.querySelector(`label[for="${escapedId}"]`);
            if (lbl && SENSITIVE_NAME_REGEX.test((lbl.textContent || "").trim())) return true;
          }
        } catch (_) { /* ignore selector errors */ }

        // Check ancestor <label>
        let anc = el.parentElement;
        while (anc) {
          if (anc.tagName === "LABEL") {
            if (SENSITIVE_NAME_REGEX.test((anc.textContent || "").trim())) return true;
            break;
          }
          anc = anc.parentElement;
        }

        return false;
      }

      // Detect containers whose rendered text is likely PII (e.g. rendered address blocks, or any node wrapping sensitive fields)
      isSensitiveContainer(el) {
        if (!el || el.nodeType !== 1) return false;
        try {
          if (el.matches && el.matches(SENSITIVE_CONTAINER_SELECTOR)) return true;
          if (el.closest && el.closest(SENSITIVE_CONTAINER_SELECTOR)) return true;
        } catch (_) { /* ignore */ }

        // If the element's subtree contains a sensitive form field, treat the container as sensitive
        try {
          if (el.querySelectorAll) {
            const candidates = el.querySelectorAll("input, textarea, select, [contenteditable='true']");
            for (let i = 0; i < candidates.length; i++) {
              if (this.isSensitiveField(candidates[i])) return true;
            }
          }
        } catch (_) { /* ignore */ }

        return false;
      }

      getElementPath(element) {
        const path = [];
        while (element && element.nodeType === Node.ELEMENT_NODE) {
          let selector = element.nodeName.toLowerCase();
          if (element.id) {
            selector += "#" + element.id;
          } else if (element.className) {
            selector += "." + element.className.replace(/\s+/g, ".");
          }
          path.unshift(selector);
          element = element.parentNode;
        }
        return path.join(" > ");
      }
  
      generateUUID() {
        return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(
          /[xy]/g,
          function (c) {
            const r = (Math.random() * 16) | 0;
            const v = c === "x" ? r : (r & 0x3) | 0x8;
            return v.toString(16);
          }
        );
      }
  
      // Generate stable, unique element ID that persists across page loads
      generateStableElementId(element, section = this.getCurrentPath()) {

        const moveoOnSelf = this.getMoveoElementIdOnSelf(element);
        if (moveoOnSelf != null) {
          const fromMoveo = this.normalizeDataMoveoElementId(moveoOnSelf);
          if (fromMoveo != null) {
            return fromMoveo;
          }
        }
        
        // For elements with stable IDs, include section to ensure uniqueness across pages
        if (element.id && element.id.trim()) {
          const sectionHash = this.hashString(section);
          return this.cleanElementId(`${element.id}_${sectionHash}`);
        }
  
        // Build a stable signature using only immutable properties
        const signature = this.buildStableSignature(element, section);
        const signatureHash = this.hashString(JSON.stringify(signature));
  
        // Ensure the final ID is not too long and is clean
        const finalId = `${element.tagName.toLowerCase()}_${signatureHash}`;
        return this.cleanElementId(finalId);
      }
  
      // Build a stable signature using only immutable element properties
      buildStableSignature(element, section = this.getCurrentPath()) {
        const signature = {
          tag: element.tagName.toLowerCase(),
          // Include the section (page path) the element is on
          section: section,
          // Only include stable attributes that don't change
          stableAttributes: this.getStableAttributes(element),
          // Only include stable content that doesn't change
          stableContent: this.getStableContent(element),
        };
  
        return signature;
      }
  
      // Get only stable attributes that don't change
      getStableAttributes(element) {
        const attributes = {};
  
        // Only include attributes that are set in HTML and don't change
        if (element.name) attributes.name = element.name;
        if (element.type) attributes.type = element.type;
        if (element.title) attributes.title = element.title;
        if (element.alt) attributes.alt = element.alt;
  
        // Extract meaningful CSS classes (similar to getSemanticGroupName)
        if (element.className && element.className.trim()) {
          const classNames = element.className
            .split(" ")
            .filter((cls) => cls.trim());
  
          // Filter out common utility classes and find meaningful ones
          const meaningfulClasses = classNames.filter((cls) => {
            const lowerCls = cls.toLowerCase();
            // Skip common utility classes and Webflow classes
            return (
              !lowerCls.match(
                /^(bg-|text-|p-|m-|w-|h-|flex|grid|block|inline|hidden|visible|opacity|border|rounded|shadow|transition|transform|hover|focus|active|disabled|container|row|col|btn|card|modal|nav|header|footer|sidebar|main|content|wrapper|section|article|aside|w-|w-embed|w-script|w-dyn-|w-tab-|w-form-|max-|min-|items-|justify-|self-|place-|gap-|space-|order-|col-span-|row-span-|aspect-|object-|overflow-|z-|relative|absolute|fixed|sticky|top-|right-|bottom-|left-|inset-)$/
              ) &&
              !lowerCls.includes("active") &&
              !lowerCls.includes("hidden")
            );
          });
  
          if (meaningfulClasses.length > 0) {
            // Take the first meaningful class
            attributes.meaningfulClass = this.cleanSemanticGroupName(
              meaningfulClasses[0]
            );
          }
        }
  
        return attributes;
      }
  
      // Get only stable content that doesn't change
      getStableContent(element) {
        const content = {};
  
        // Only include static text content (not dynamic values)
        const textContent = this.getElementText(element);
        if (textContent && textContent.trim().length > 0) {
          // Skip form values that can change
          if (element.tagName !== "INPUT" || element.type === "hidden") {
            content.text = textContent.trim();
          }
        }
  
        // For links, include the href (stable URL)
        if (element.tagName === "A" && element.href) {
          content.href = element.href;
        }
  
        // For images, include the src (stable URL)
        if (element.tagName === "IMG" && element.src) {
          content.src = element.src;
        }
  
        // For media elements, include the src (stable URL)
        if (
          (element.tagName === "VIDEO" || element.tagName === "AUDIO") &&
          element.src
        ) {
          content.src = element.src;
        }
  
        return content;
      }
  
      // Helper method to clean element IDs
      cleanElementId(id) {
        if (!id) return "unnamed_element";
  
        return id
          .replace(/[^a-zA-Z0-9_-]/g, "_") // Replace invalid chars with underscore
          .replace(/_{2,}/g, "_") // Replace multiple underscores with single
          .replace(/^_+|_+$/g, "") // Remove leading/trailing underscores
          .toLowerCase()
          .substring(0, 50); // Limit length
      }
  
      // Enhanced hash function for better uniqueness and JSON handling
      hashString(str) {
        if (!str) return "empty";
  
        // For JSON objects, normalize the string first
        if (typeof str === "object") {
          str = JSON.stringify(str, Object.keys(str).sort());
        }
  
        // Use a more robust hash function (djb2 variant)
        let hash = 5381;
        for (let i = 0; i < str.length; i++) {
          hash = (hash << 5) + hash + str.charCodeAt(i);
          hash = hash & 0xffffffff; // Keep 32-bit
        }
  
        // Convert to positive hex string with better distribution
        return Math.abs(hash).toString(16).padStart(8, "0");
      }
  
      // Generate unique ID for global events (events without specific DOM elements)
      generateGlobalEventId(eventType, additionalData = {}) {
        // Create a unique identifier based on event type and additional data
        let uniqueKey = eventType;

        // Add additional data to make it more unique
        if (additionalData.path) {
          uniqueKey += `_${this.hashString(additionalData.path)}`;
        }

        if (additionalData.value) {
          uniqueKey += `_${this.hashString(additionalData.value)}`;
        }

        if (additionalData.action) {
          uniqueKey += `_${additionalData.action}`;
        }

        // For page-specific events, include the current path
        if (eventType === "page_view" || eventType === "viewport_size") {
          const currentPath = additionalData.path || this.getCurrentPath();
          uniqueKey += `_${this.hashString(currentPath)}`;
        }

        // For nested scroll containers, disambiguate event IDs
        if (eventType === "scroll" && additionalData.scrollContainerId) {
          uniqueKey += `_c_${this.hashString(additionalData.scrollContainerId)}`;
        }

        // For scroll events, include scroll percentage
        if (eventType === "scroll" && additionalData.scrollPercentage) {
          uniqueKey += `_${additionalData.scrollPercentage}`;
        }

        // For viewport resize events, include dimensions
        if (
          eventType === "viewport_resize" &&
          additionalData.width &&
          additionalData.height
        ) {
          uniqueKey += `_${additionalData.width}x${additionalData.height}`;
        }

        // Create final hash to ensure consistent length
        const finalHash = this.hashString(uniqueKey);

        // Return with event type prefix for clarity
        return `${eventType}_${finalHash}`;
      }

      // Async method to send latency data to prediction-latency endpoint. `usedByCall` is what
      // the call used, taken when it started: its predict timeout and the Remote Config version.
      async sendLatencyData(modelId, sessionId, totalExecutionTimeMs, usedByCall) {
        try {
          const latencyEndpoint = `${DOLPHIN_URL}/api/prediction-latency`;
          
          const latencyPayload = {
            model_id: modelId,
            session_id: sessionId,
            client: "tag",
            total_execution_time_ms: totalExecutionTimeMs,
            // Text holding a whole number, as the SDKs send them
            latency_data: {
              predict_timeout_ms: String(usedByCall.predictTimeout),
              remote_config_version: String(usedByCall.remoteConfigVersion)
            }
          };

          // Send latency data asynchronously without affecting client performance
          this.logIfFailed("Failed to send latency data", fetch(latencyEndpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': this.token
            },
            body: JSON.stringify(latencyPayload),
            keepalive: true, // Ensure request completes even if page unloads
            signal: AbortSignal.timeout(5000) // 5 second timeout
          }));

        } catch (error) {
          // Silently handle errors to not affect client performance
          this.log(`Error in latency tracking: ${failureText(error)}`);
        }
      }

      // Internal predict method with comprehensive error handling
      async internalPredict(modelId, sessionId) {
        // Start timing for latency tracking
        const startTime = performance.now();
        // Everything this call uses and reports is read once, now: a Remote Config that arrives
        // during the call applies to the next one
        const predictTimeout = this.settingInEffect("predictTimeout");
        const trackLatency = this.settingInEffect("calculateLatency");
        const usedByCall = { predictTimeout, remoteConfigVersion: this.remoteConfig.version };
        // Sends the latency report of this call if latency tracking is on, without delaying its result
        const reportLatency = (totalExecutionTimeMs) => {
          if (!trackLatency) return;
          setTimeout(() => {
            this.sendLatencyData(modelId.trim(), sessionId.trim(), totalExecutionTimeMs, usedByCall);
          }, 0);
        };
        
        try {
          // Validate inputs
          if (!modelId || typeof modelId !== 'string' || modelId.trim() === '') {
            throw new Error('Model ID is required and must be a non-empty string');
          }

          if (!sessionId || typeof sessionId !== 'string' || sessionId.trim() === '') {
            throw new Error('Session ID is required and must be a non-empty string');
          }

          // Construct the API endpoint
          const endpoint = `${DOLPHIN_URL}/api/models/${encodeURIComponent(modelId.trim())}/predict`;
          
          // Prepare the request payload with events from current buffer
          const requestPayload = {
            events: [...this.buffer],
            session_id: sessionId.trim()
          };

          // Make the HTTP request with timeout and error handling
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), predictTimeout);

          const response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': this.token
            },
            body: JSON.stringify(requestPayload),
            signal: controller.signal,
            fetchpriority: 'high' // Prioritize predict requests over other network requests
          });

          clearTimeout(timeoutId);

          // Handle different response status codes
          if (response.status === 423) {
            // Model is loading or validating - client needs to retry
            const responseData = await response.json();
            return {
              success: false,
              status: 'pending',
              message: responseData.detail || 'Model is loading, please try again'
            };
          }

          if (response.status === 404) {
            const errorData = await response.json().catch(() => ({}));
            return {
              success: false,
              status: 'not_found',
              message: errorData.detail || `Model '${modelId}' not found or not accessible`
            };
          }

          if (response.status === 409) {
            const errorData = await response.json().catch(() => ({}));
            return {
              success: false,
              status: 'conflict',
              message: errorData.detail || 'Conditional event not found'
            };
          }

          if (response.status === 412) {
            const errorData = await response.json().catch(() => ({}));
            return {
              success: false,
              status: 'ab_test_control',
              message: errorData.detail || 'Prediction skipped due to A/B test configuration'
            };
          }

          if (response.status === 422) {
            const errorData = await response.json().catch(() => ({}));
            
            if (errorData.detail && errorData.detail.includes('Completion target already reached')) {
              return {
                success: false,
                status: 'target_already_reached',
                message: 'Completion target already reached - prediction not applicable'
              };
            }
            
            return {
              success: false,
              status: 'invalid_data',
              message: errorData.detail || 'Invalid prediction data'
            };
          }

          if (response.status === 500) {
            return {
              success: false,
              status: 'server_error',
              message: 'Server error processing prediction request'
            };
          }

          if (!response.ok) {
            return {
              success: false,
              status: 'error',
              message: `Request failed with status ${response.status}`
            };
          }

          // Parse successful response
          const predictionData = await response.json();
          
          // Calculate total execution time
          const totalExecutionTimeMs = Math.round(performance.now() - startTime);
          
          reportLatency(totalExecutionTimeMs);
          
          return {
            success: true,
            status: 'success',
            prediction_probability: predictionData.prediction_probability,
            prediction_binary: predictionData.prediction_binary
          };

        } catch (error) {
          // Calculate total execution time for error cases
          const totalExecutionTimeMs = Math.round(performance.now() - startTime);
          
          // Handle different types of errors
          if (error.name === 'AbortError') {
            reportLatency(totalExecutionTimeMs);
            
            return {
              success: false,
              status: 'timeout',
              message: `Request timed out after ${predictTimeout} milliseconds`
            };
          }

          if (error instanceof TypeError && error.message.includes('fetch')) {
            return {
              success: false,
              status: 'network_error',
              message: 'Network error - please check your connection'
            };
          }

          // Log unexpected errors in development
          this.log(`Unexpected error in predict method: ${failureText(error)}`);

          return {
            success: false,
            status: 'error',
            message: 'An unexpected error occurred'
          };
        }
      }
    }
  
    // Global initialization function
    window.MoveoOne = {
      init: function (token, options = {}) {
        // Prevent multiple initializations
        if (window.MoveoOne.instance) {
          window.MoveoOne.instance.log("Already initialized, returning existing instance");
          return window.MoveoOne.instance;
        }
        
        const instance = new MoveoOneWeb(token, options);

        // Validate and set type (default STATIC_WEBSITE, allowed WEB_APP)
        const allowedTypes = ["STATIC_WEBSITE", "WEB_APP"];
        const requestedType = options.type ?? "STATIC_WEBSITE";
        instance.type = allowedTypes.includes(requestedType) ? requestedType : "STATIC_WEBSITE";
        if (requestedType !== instance.type) {
          instance.log(
            `Invalid type "${requestedType}" ignored. Using "${instance.type}". Allowed: ${allowedTypes.join(", ")}.`
          );
        }

        // Storage source and user data keys (used when type === WEB_APP for start_session metadata)
        const allowedStorageSources = ["local", "session"];
        const requestedStorage = options.storageSource ?? "local";
        instance.storageSource = allowedStorageSources.includes(requestedStorage) ? requestedStorage : "local";
        if (requestedStorage !== instance.storageSource) {
          instance.log(
            `Invalid storageSource "${requestedStorage}" ignored. Using "${instance.storageSource}". Allowed: ${allowedStorageSources.join(", ")}.`
          );
        }
        const rawKeys = Array.isArray(options.userDataKeys) ? options.userDataKeys : [];
        instance.userDataKeys = rawKeys.filter((k) => typeof k === "string" && k.trim() !== "");

        // exclude_detailed_tracking: when true, skip appear/disappear. Omitted: false for STATIC_WEBSITE, true for WEB_APP.
        const requestedExclude = options.exclude_detailed_tracking;
        const defaultExcludeDetailed = instance.type === "WEB_APP";
        if (typeof requestedExclude === "boolean") {
          instance.exclude_detailed_tracking = requestedExclude;
        } else {
          instance.exclude_detailed_tracking = defaultExcludeDetailed;
          if (requestedExclude !== undefined) {
            instance.log(
              `exclude_detailed_tracking must be a boolean; using default for type (${defaultExcludeDetailed}).`
            );
          }
        }
  
        // Define allowed meta fields (libVersion is automatically included and protected)
        const allowedMetaFields = ["appVersion", ...OPTION_KEYS];
  
        // Validate and set only allowed meta values
        Object.keys(options).forEach((key) => {
          if (key === "type" || key === "storageSource" || key === "userDataKeys" || key === "exclude_detailed_tracking") return; // Already applied above
          if (allowedMetaFields.includes(key)) {
            // The Options were read when the instance was made
            if (key === "appVersion" && typeof options[key] === "string") {
              instance.meta.appVersion = options[key];
            }
          } else if (key === "libVersion") {
            console.warn(
              `MoveoOne: libVersion is automatically set to "${LIB_VERSION}" and cannot be overridden by client code.`
            );
          } else {
            console.warn(
              `MoveoOne: Invalid meta field "${key}" ignored. Allowed fields: ${allowedMetaFields.join(
                ", "
              )}. Note: libVersion is automatically included.`
            );
          }
        });
  
        instance.initialize();
  
        // Store instance globally for access
        window.MoveoOne.instance = instance;

        instance.startRemoteConfig();
        instance.logSettings();
  
        return instance;
      },
  
      // Getter method to expose the library version (read-only)
      getLibVersion: function () {
        return LIB_VERSION;
      },

      // Global predict method - can only be called after initialization
      predict: function (modelId) {
        // Check if MoveoOne has been initialized
        if (!window.MoveoOne.instance) {
          return Promise.resolve({
            success: false,
            status: 'not_initialized',
            message: 'MoveoOne must be initialized before using predict method. Call MoveoOne.init() first.'
          });
        }

        // Validate modelId parameter
        if (!modelId || typeof modelId !== 'string' || modelId.trim() === '') {
          return Promise.resolve({
            success: false,
            status: 'invalid_model_id',
            message: 'Model ID is required and must be a non-empty string'
          });
        }

        // Get the current session ID from the instance
        const sessionId = window.MoveoOne.instance.sessionId;
        
        if (!sessionId) {
          return Promise.resolve({
            success: false,
            status: 'no_session',
            message: 'No active session found. Please ensure MoveoOne is properly initialized.'
          });
        }

        // Call the internal predict method asynchronously
        // This is non-blocking and won't affect website performance
        return window.MoveoOne.instance.internalPredict(modelId.trim(), sessionId);
      }

    };
  })(window);
  