# moveo-analytics-tag
JS Head Tag to integrate Moveo One analytics

To install the Moveo One analytics library for web, please follow the instructions below:

## Basic Installation

1. Include the two <script> lines at the very end of every page you want to track—just before each </body> tag. For example, on every HTML file:

```html
<!-- At the very end of the <body>, just before </body> -->
<script src="https://moveoonestorage.blob.core.windows.net/000-scripts/moveo-one-script.min.js"></script>
<script>
  // Initialize MoveoOne with their token
  const moveo = MoveoOne.init('YOUR_TOKEN_HERE');
</script>
```

### App Version Tracking

You can track your application version by setting it during initialization:

```html
<script>
  // Initialize with app version
  const moveo = MoveoOne.init('YOUR_TOKEN_HERE', {
    appVersion: '1.0.0'
  });
</script>
```

### Deployment type (static website vs web app)

**Detailed tracking** (viewport **appear** / **disappear** events) is controlled only by **`exclude_detailed_tracking`**. If you omit that option, it defaults to **`false`** for **`STATIC_WEBSITE`** (impressions on) and **`true`** for **`WEB_APP`** (impressions off), so existing integrations keep the same behavior without changes.

- **`STATIC_WEBSITE`** (default) — Typical multi-page sites. By default, appear/disappear events are sent. Set **`exclude_detailed_tracking`** to **`true`** to turn them off.
- **`WEB_APP`** — For single-page or app-like experiences. By default, appear/disappear are off (`exclude_detailed_tracking` defaults to **`true`**). Set **`exclude_detailed_tracking`** to **`false`** if you want viewport impressions. All other tracking (clicks, links, media, viewport size, page view, etc.) works the same either way. With **`WEB_APP`** you can also send user data from storage (e.g. user ID) in session metadata for cross-session tracking and model creation.

```html
<script>
  // Static website (default): impression observer runs, appear/disappear sent
  const moveo = MoveoOne.init('YOUR_TOKEN_HERE');

  // Static website: skip appear/disappear
  const moveo = MoveoOne.init('YOUR_TOKEN_HERE', { type: 'STATIC_WEBSITE', exclude_detailed_tracking: true });

  // Web app: default is no appear/disappear; other tracking unchanged
  const moveo = MoveoOne.init('YOUR_TOKEN_HERE', { type: 'WEB_APP' });

  // Web app: enable appear/disappear explicitly
  const moveo = MoveoOne.init('YOUR_TOKEN_HERE', { type: 'WEB_APP', exclude_detailed_tracking: false });
</script>
```

### Single-page apps and client-side routing (Next.js, React Router, Vue Router, ...)

Client-side route changes are tracked automatically; there is nothing to configure. On a full page load the script sends a `page_view` as before. When the app changes the URL without reloading (`history.pushState`, `history.replaceState`, or the back/forward buttons via `popstate`) and the **path** changes, the script sends the same `page_view` event (same shape and ID as a full load of that path) and updates its stored last path. Hash-only (`#section`) and query-only changes do not count as page views, and `/pricing` and `/pricing/` are treated as the same page. Regular multi-page sites never call `pushState`, so nothing changes for them.

During a client-side navigation, elements of the previous page that leave the viewport send their `disappear` impression with the section (`sc`) and element ID of the page they appeared on, not the new path.

#### Next.js

The tag and its options are the same as for any other site; no Next.js-specific parameters exist. Only the way the script is included matters:

- Load it **once**, in the root layout (App Router) or `_app.js` (Pages Router), typically with `next/script`. Any strategy works (`beforeInteractive`, `afterInteractive`, `lazyOnload`).
- Call `MoveoOne.init(...)` **after the script has loaded**. With `afterInteractive` or `lazyOnload` the script loads asynchronously, so use the `onLoad` callback instead of a plain inline `<script>`.
- All options (`type`, `appVersion`, `storageSource`, `userDataKeys`, `exclude_detailed_tracking`, `calculateLatency`, `predictTimeout`, `maxBufferSize`, `flushInterval`, `logging`, `remoteConfigEnabled`) behave exactly as described in this README. Route tracking is on for both `STATIC_WEBSITE` and `WEB_APP`.
- [Remote Config](#remote-config) is fetched when `MoveoOne.init` is called, not on client-side route changes, so a change made to it reaches the app at the next full reload.

```jsx
// components/MoveoOne.js — `onLoad` requires a client component
'use client';
import Script from 'next/script';

export default function MoveoOne() {
  return (
    <Script
      src="https://moveoonestorage.blob.core.windows.net/000-scripts/moveo-one-script.min.js"
      strategy="afterInteractive"
      onLoad={() => window.MoveoOne.init('YOUR_TOKEN_HERE', { type: 'WEB_APP' })}
    />
  );
}

// app/layout.js (App Router) — render it once; same idea in pages/_app.js
import MoveoOne from '@/components/MoveoOne';

export default function RootLayout({ children }) {
  return (
    <html>
      <body>
        {children}
        <MoveoOne />
      </body>
    </html>
  );
}
```

### User data from storage (WEB_APP only)

When `type` is `WEB_APP`, you can optionally pass a **storage source** and a list of **user data keys**. The script will read those keys from the chosen storage (e.g. your app’s `localStorage` or `sessionStorage`) when building the first session and add the key–value pairs to **session metadata** (`meta`), not to additional metadata. This only runs when `type === 'WEB_APP'`; for `STATIC_WEBSITE` these options are ignored.

- **`storageSource`** — Where to read from: `'local'` (default) for `localStorage`, or `'session'` for `sessionStorage`.
- **`userDataKeys`** — Array of storage key names to read (e.g. `['user_id', 'organization_id', 'user_email']`). Only keys that exist and can be read are added to session metadata (`meta`); missing keys are skipped. Invalid or inaccessible storage is caught and logged without breaking the script.

Example: if your app stores a user identifier under the key `id` in `localStorage`, you can send it in session metadata with:

```html
<script>
  const moveo = MoveoOne.init('YOUR_TOKEN_HERE', {
    type: 'WEB_APP',
    storageSource: 'local',   // default; use 'session' for sessionStorage
    userDataKeys: ['id', 'user_id', 'organization_id']
  });
</script>
```

### Defaults

If you don't pass an option, the following defaults apply:

| Option | Default | Allowed values | Remote Config |
|--------|---------|----------------|---------------|
| `type` | `'STATIC_WEBSITE'` | `'STATIC_WEBSITE'`, `'WEB_APP'` | |
| `exclude_detailed_tracking` | `false` if `type` is `'STATIC_WEBSITE'`, `true` if `type` is `'WEB_APP'` (when omitted) | `true`, `false` | |
| `storageSource` | `'local'` | `'local'`, `'session'` | |
| `userDataKeys` | `[]` | array of storage key names | |
| `calculateLatency` | `true` (latency tracking on) | `true`, `false` | a value set in Remote Config overrides it |
| `predictTimeout` | `500` (milliseconds) | whole number of milliseconds, 100 to 5000 | a value set in Remote Config overrides it |
| `maxBufferSize` | `100` (events) | whole number of events, 10 to 5000 | a value set in Remote Config overrides it |
| `flushInterval` | `5000` (milliseconds) | whole number of milliseconds, 1000 to 300000 | a value set in Remote Config overrides it |
| `logging` | `false` | `true`, `false` | a value set in Remote Config overrides it |
| `remoteConfigEnabled` | `true` (Remote Config on) | only `false` has an effect: it turns Remote Config off | |

`appVersion` has no default; omit it if you don't want to send an app version.

- **`predictTimeout`**: how long a [`predict`](#prediction-api) call waits for the prediction request before it reports a `timeout`.
- **`maxBufferSize`**: how many events the script collects before it sends them.
- **`flushInterval`**: how often the script sends the events it has collected.
- **`logging`**: whether the script prints what it does in the browser console. The log prints short messages only: never the token, and never what a visitor typed or clicked.
- **`remoteConfigEnabled`**: whether the script fetches and uses your organization's [Remote Config](#remote-config).

For the five settings marked in the last column (`calculateLatency`, `predictTimeout`, `maxBufferSize`, `flushInterval`, `logging`), a value your organization sets in [Remote Config](#remote-config) overrides the value set in `init`. See [Precedence](#precedence).

A number outside its range is clamped to the nearest limit, and a value of the wrong type is ignored: the option is treated as not set. For example, `maxBufferSize: 20000` is used as `5000`, and `predictTimeout: '800'` (a string, not a number) is ignored, so the predict timeout is the default 500 milliseconds (unless your organization sets one in Remote Config). A number with a fractional part, such as `predictTimeout: 750.5`, is not a whole number and is ignored too. With `logging` on, the script prints a line for each value it clamped or ignored. `init` never throws because of an option.

A large `maxBufferSize` or a long `flushInterval` means more events are waiting to be sent when a visitor leaves a page. The script sends them as the page is left, and browsers limit how much a page can send at that moment, so the larger the values, the greater the risk that some of those events are not sent. The same holds when large values are set in Remote Config.

### Complete Configuration Options

```html
<script>
  const moveo = MoveoOne.init('YOUR_TOKEN_HERE', {
    type: 'STATIC_WEBSITE',           // default: 'STATIC_WEBSITE'
    exclude_detailed_tracking: false, // omit: false for STATIC_WEBSITE, true for WEB_APP
    storageSource: 'local',           // default: 'local' — used only when type is 'WEB_APP'
    userDataKeys: [],                 // default: [] — used only when type is 'WEB_APP'
    appVersion: '1.0.0',             // optional; no default
    calculateLatency: true,           // default: true. A value set in Remote Config overrides it.
    predictTimeout: 500,              // milliseconds, 100 to 5000; default: 500. A value set in Remote Config overrides it.
    maxBufferSize: 100,               // events, 10 to 5000; default: 100. A value set in Remote Config overrides it.
    flushInterval: 5000,              // milliseconds, 1000 to 300000; default: 5000. A value set in Remote Config overrides it.
    logging: false,                   // default: false. A value set in Remote Config overrides it.
    remoteConfigEnabled: true,        // default: true; pass false to turn Remote Config off
  });
</script>
```

## Remote Config

Remote Config lets you change how the script behaves on your website without changing the website. It is a set of values held in Moveo One for your organization. There is one Remote Config per organization: it applies wherever that organization's token is used, on websites and in the Moveo One libraries for apps alike, and nowhere else.

### Where to set it

Remote Config is set in the Moveo One App, in the settings of your organization. Changing it requires the admin role on the organization; other members can see the current values. No change to your website is needed: the script picks up whatever is set there.

### What it controls

Remote Config can set five of the options you can pass to `MoveoOne.init`:

| Setting | Option in `init` | Remote Config range |
|---------|------------------|---------------------|
| Predict timeout | `predictTimeout` | 100 to 5000 ms |
| Max buffer size | `maxBufferSize` | 10 to 5000 events |
| Flush interval | `flushInterval` (in milliseconds) | 1 to 300 seconds |
| Logging | `logging` | on / off |
| Latency tracking | `calculateLatency` | on / off |

Each setting is independent: your organization can set one remotely and leave the others unset. Nothing else is remotely configurable.

### Precedence

For each of the five settings, the script uses the first of these that is set:

1. the value in **Remote Config**,
2. the value **set in `init`**,
3. the **default** (see [Defaults](#defaults)).

A remote value overrides the value set in `init` in both directions. Logging turned on in `init` can be turned off remotely, and latency tracking turned off in `init` can be turned on remotely. If your organization sets nothing in Remote Config, the script behaves exactly as your `init` call and the defaults say.

Remotely enabled logging prints in the browser console of every visitor to your website. It is meant for short diagnostic periods and should be turned off again afterwards.

### When it is fetched

- The script fetches Remote Config in the background when `MoveoOne.init` is called, and at no other time. `init` returns at once, and tracking, sending events and `predict` never wait for the fetch.
- It fetches at most once every 5 minutes per browser tab. A page loaded in a tab that fetched less than 5 minutes ago uses the values kept from that fetch (see [What is kept in the browser](#what-is-kept-in-the-browser)) and makes no request.
- If the fetch fails in a way that may be momentary (no connection, no answer in time, a server error), it is retried once, 5 seconds later. If that fails too, the script carries on with the values it already has, and tries again at a later page load. A failure never shows an error on your page.
- Route changes in a single-page app do not fetch, and neither does showing a tab again.
- The request goes to the same host the script already sends events to, so a website with a Content Security Policy does not have to allow a new address.

### How long a change takes to arrive

A change made to Remote Config reaches a visitor:

- at their first page load after the values kept in their tab are 5 minutes old;
- at once in a new tab;
- for a single-page app, at the next full reload of the page. A page that is never reloaded keeps the values of its first load.

Once fetched, a value applies on that page from the next time it is used: the predict timeout at the next `predict` call, the max buffer size at the next tracked event, the flush interval the next time the script schedules sending, logging at once, and latency tracking at the next `predict` call. On the first page load in a tab, the values set in `init` and the defaults apply until the fetch returns.

### What is kept in the browser

After a successful fetch, the script keeps one `sessionStorage` entry, named `moveo-remote-config`. It holds the settings received, the version of the Remote Config, the time it was fetched and a short fingerprint that tells tokens apart. It holds no personal data, and not the token itself. `sessionStorage` belongs to one tab, so the browser removes the entry when the tab is closed.

If `sessionStorage` cannot be used (blocked storage, some private browsing modes), the script keeps nothing and fetches on every page load, with no error.

### Turning Remote Config off

Remote Config is on by default. To turn it off, pass `remoteConfigEnabled: false` to `init`:

```html
<script>
  const moveo = MoveoOne.init('YOUR_TOKEN_HERE', {
    remoteConfigEnabled: false
  });
</script>
```

Only the value `false` turns it off. When it is off, the script makes no Remote Config request, keeps nothing in `sessionStorage` (and removes the entry an earlier page may have left), and only the values set in `init` and the defaults apply.

The changes a website that sets nothing can notice in version 1.1.0 are listed in [CHANGELOG.md](CHANGELOG.md).

## Custom data attributes (optional)

You can annotate the DOM with `data-moveo-element-*` attributes to influence how events are sent. If you omit them, behavior is unchanged from previous library versions.

### Backward compatibility (no Moveo attributes)

If the page has **no** `data-moveo-element-*` attributes (or none on the ancestor chain where relevant):

- **`sg`**: Only the original section / `div[id]` / landmark logic applies. The Moveo id walk finds nothing and adds no alternate grouping.
- **`eID`**: Same as before: HTML `id` + path hash when present, otherwise the content signature hash. Nothing is read from `data-moveo-element-id` on the event target.
- **`eT`**: Stays tag-based (or the existing form/input-type rules); `data-moveo-element-type` is not present on the element.
- **`eV`**: Default extraction and redaction only; `data-moveo-element-value` is not set on the event element.
- **Impression observation**: `data-moveo-element-track` is ignored unless present on that node; `shouldTrackElement` matches the old rules.

Adding attributes later only affects nodes where they appear.

### Inheritance

For **semantic group** (`sg`) only, the library walks **up** from the **parent** of the element that fired the event (the event target’s own `data-moveo-element-id` is **not** used for `sg`) and uses the **first** non-empty `data-moveo-element-id` value on that ancestor chain. Descendants therefore inherit that `sg` from a post/card wrapper unless a closer ancestor defines another id. The event target’s Moveo id still applies to **`eID`** on that element when set (see below).

**Event type** (`eT`) from `data-moveo-element-type` and **value** (`eV`) from `data-moveo-element-value` are **not** inherited: each applies only on the **same element** that emits the event (no parent or child lookup).

### `data-moveo-element-id`

- **Semantic group (`sg`)**: Nearest non-empty value **on ancestors only** (walking up from `parentElement`) is normalized with the **same helper as `eID`** (trim + `cleanSemanticGroupName`). The attribute on the event target itself does not set `sg`. If none is found or the value is not usable after cleaning, the usual section / `div[id]` / landmark logic applies.
- **Stable element id (`eID`)**: Only the attribute on **that specific element** matters. When it is non-empty, `eID` uses the **same normalization as `sg`** (one shared code path: trim → `cleanSemanticGroupName`; no path hash suffix). If the value is not usable after cleaning, legacy `eID` logic is used instead. If both HTML `id` and `data-moveo-element-id` are set on the same node, **the Moveo attribute wins** for `eID`. If the attribute is missing or empty on that node, **legacy `eID` logic** runs unchanged (HTML `id` plus path hash, or content signature). Ancestor-only `data-moveo-element-id` affects `sg` for descendants but **does not** change their `eID` unless each node sets the attribute itself.

Changing or adding this attribute will change `eID` for that element.

### `data-moveo-element-type`

Overrides **`eT`** for element-driven events (impressions, clicks, hovers, media play/pause/complete, form submit/change) **only when the attribute is set on that element itself**—not on ancestors. Values are normalized (same rules as semantic names). Global event types (e.g. `page_view`, `download`, `outbound_link`) are not overridden.

### `data-moveo-element-track`

Opt-in **viewport** tracking for a node: use when you want **appear** / **disappear** impressions on a container that would not normally qualify (e.g. a `div` with little or no text). The attribute must be present on the element to observe; treat it as boolean: enabled if the attribute is present with an empty value, `true`, or `1`; disabled for `false` or `0`. The element must have a non-zero layout size and not be `display: none` / `visibility: hidden`. This does **not** bypass **`exclude_detailed_tracking`**: when detailed tracking is off, no appear/disappear events are sent.

### `data-moveo-element-value`

If **this element** has a non-empty `data-moveo-element-value` (after trim), that string **replaces** `eV` for element-driven events—including when the default extraction would be **`[REDACTED]`** (sensitive field or container), so you can send an explicit, non-sensitive label (for example a field name or category) instead. Ancestors and descendants are not consulted. If the attribute is missing or empty, behavior is unchanged: the library uses the default **`eV`** (with sensitive-field / sensitive-container redaction as usual).

## Prediction API

The MoveoOne library includes a prediction method that allows you to get real-time predictions from your trained models.

### Basic Usage

```javascript
// Initialize MoveoOne first
MoveoOne.init('YOUR_TOKEN_HERE');

// Get prediction from a model
MoveoOne.predict('your-model-id')
  .then(result => {
    if (result.success) {
      console.log('Prediction probability:', result.prediction_probability);
      console.log('Binary result:', result.prediction_binary);
    } else {
      console.log('Error:', result.message);
    }
  })
  .catch(error => {
    console.error('Unexpected error:', error);
  });
```

## Response Examples

### Success Response

```javascript
{
  success: true,
  status: 'success',
  prediction_probability: 0.85,
  prediction_binary: true
}
```

### Error Responses

#### Not Initialized
```javascript
{
  success: false,
  status: 'not_initialized',
  message: 'MoveoOne must be initialized before using predict method. Call MoveoOne.init() first.'
}
```

#### Invalid Model ID
```javascript
{
  success: false,
  status: 'invalid_model_id',
  message: 'Model ID is required and must be a non-empty string'
}
```

#### Model Loading/Validating (Pending State)
```javascript
{
  success: false,
  status: 'pending',
  message: 'Model is loading, please try again'
}
```

#### Model Not Found
```javascript
{
  success: false,
  status: 'not_found',
  message: 'Model not found or not accessible'
}
```

#### Conflict Error
```javascript
{
  success: false,
  status: 'conflict',
  message: 'Conditional event not found'
}
```

#### A/B Test Skipped
```javascript
{
  success: false,
  status: 'ab_test_control',
  message: 'Prediction skipped due to A/B test configuration'
}
```

#### Target Already Reached
```javascript
{
  success: false,
  status: 'target_already_reached',
  message: 'Completion target already reached - prediction not applicable'
}
```

#### Server Error
```javascript
{
  success: false,
  status: 'server_error',
  message: 'Server error processing prediction request'
}
```

#### Network Error
```javascript
{
  success: false,
  status: 'network_error',
  message: 'Network error - please check your connection'
}
```

#### Timeout
```javascript
{
  success: false,
  status: 'timeout',
  message: 'Request timed out after 500 milliseconds'
}
```

The `timeout` status states the predict timeout that applied to that call: 500 milliseconds by default, and a different number when the timeout is set with `predictTimeout` or in Remote Config. See [Predict Timeout](#predict-timeout).

## Predict Timeout

The predict timeout is configurable and defaults to **500 milliseconds**, the value it was fixed at in versions before 1.1.0. It is the time from the start of the prediction request until the script abandons it and returns the `timeout` status.

```html
<script>
  const moveo = MoveoOne.init('YOUR_TOKEN_HERE', {
    // Predict timeout, in milliseconds. Allowed range: 100 to 5000.
    // A value set in Remote Config overrides this one.
    predictTimeout: 800
  });
</script>
```

## Performance Optimizations

The library includes several optimizations to make predict requests as fast as possible:

- **High Priority Requests**: Predict requests use `fetchpriority="high"` to jump ahead of other network traffic
- **DNS Prefetch**: Automatically prefetches DNS for the prediction service during initialization
- **Preconnect**: Establishes TCP/TLS connections early to eliminate connection setup time
- **Connection Warmup**: Makes a lightweight request to warm up the server connection

## Notes

- The `predict` method is **non-blocking** and won't affect your website's performance
- Every prediction request has a timeout to prevent hanging: **500 milliseconds** by default, configurable with the `predictTimeout` option or in Remote Config. See [Predict Timeout](#predict-timeout)
- The method automatically uses the current session ID and sends all buffered events to the prediction service
- **423 responses are normal pending states** - models may need time to load or validate
- The method returns a Promise, so you can use async/await or .then()/.catch()
- Check `success: true` for complete predictions (only when `status: 'success'`)
- **First request optimization**: Connection establishment happens during library initialization, making the first predict request much faster

## Latency Tracking

The library automatically tracks prediction request latency when `calculateLatency` is enabled (default: true). This feature:

- **Non-blocking**: Latency tracking happens asynchronously and doesn't affect prediction response time
- **Automatic**: Tracks execution time from request start to response completion
- **Silent**: Errors in latency tracking are handled silently and won't impact your application
- **Performance-focused**: Uses browser timing APIs for accurate measurements

Each latency report also records the predict timeout that applied to the call and the version of the Remote Config in use.

A value set in [Remote Config](#remote-config) overrides `calculateLatency`: latency tracking turned off here can be turned on remotely, and the other way round.

### Disabling Latency Tracking

To disable latency tracking:

```html
<script>
  const moveo = MoveoOne.init('YOUR_TOKEN_HERE', {
    calculateLatency: false
  });
</script>
```

## Contributing

### Running the tests

```bash
npm install
npm test
```

The tests load the Tag in the Google Chrome installed on your machine, driven by [Playwright](https://playwright.dev). No browser is downloaded, and no test reaches a Moveo One service: the Tag is built the way the deploy workflows build it, with its two address placeholders pointing at an HTTP server inside the test process, and the request for the End User's IP address is intercepted in the browser and answered by that same server.

Every test runs twice, against the source (`src/moveo-one.js`) and against the minified build, and each one gets a browser context and a server of its own. Node.js 20 or newer is needed to run them.

```bash
npx playwright test test/predict.spec.js   # one file
npx playwright test --project=minified     # the minified build only
npx playwright test --headed               # watch the browser
```

- `test/*.spec.js`: the tests. They assert on what a website and Moveo One can see: the requests the Tag sends, what `predict` returns, what is printed to the console and what is in browser storage.
- `test/support/`: the Tag build, the test server (`tag-server.js`), the Playwright fixtures, and helpers for what an End User does on the test pages and for answering the Remote Config request.
- `test/pages/`: the pages the tests open, a multi-page website (`site/`) and a single-page app that changes the path with the history API (`app/`).
- `test/released/`: the source of the Tag as last released. `released-parity.spec.js` runs it and the current Tag through the same pages and End User actions and requires the same events from both, apart from times, Session ids and `libVersion`. When a version is released, replace the file with that version's source.

The library version is written twice: in `package.json` and in `LIB_VERSION` in `src/moveo-one.js`. `version.spec.js` requires the Tag to report the version in `package.json`, so raise both together, and add the release's notes to `CHANGELOG.md`.

Nothing under `test/` is deployed. The deploy workflows upload only the minified `src/moveo-one.js`.
