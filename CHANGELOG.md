# Changelog

## 1.1.0 (unreleased)

This release adds Remote Config: your organization can change the script's settings on a website that is already live, without changing the website. No change to your website is needed: the script address stays the same, and every existing option and function keeps its name and meaning.

### New

#### Remote Config

Your organization can now set five of the script's settings in the Moveo One App, in the organization's settings (admin role required):

| Setting | Range |
|---|---|
| Predict timeout | 100 to 5000 ms |
| Max buffer size | 10 to 5000 events |
| Flush interval | 1 to 300 seconds |
| Logging | on / off |
| Latency tracking | on / off |

- There is one Remote Config per organization. It applies wherever the organization's token is used, on websites and in the Moveo One libraries for apps alike.
- For each setting, the script uses the Remote Config value if one is set, then the value set in `MoveoOne.init`, then the default.
- The script fetches Remote Config in the background when `MoveoOne.init` is called, at most once every 5 minutes per browser tab, and not on route changes of a single-page app. It never delays your page, tracking or `predict`. A failure that may be momentary is retried once, 5 seconds later.
- The request goes to the host the script already sends events to, so no new address has to be allowed in a Content Security Policy.
- A change reaches a visitor at their first page load after 5 minutes, at once in a new tab, and in a single-page app at the next full reload.
- Remotely enabled logging prints in the browser console of every visitor. It is meant for short diagnostic periods.

#### New options for `MoveoOne.init`

- `predictTimeout`: milliseconds, 100 to 5000, default 500.
- `maxBufferSize`: events, 10 to 5000, default 100.
- `flushInterval`: milliseconds, 1000 to 300000, default 5000.
- `logging`: `true` or `false`, default `false`. The log prints short messages only: never the token, and never what a visitor typed or clicked.
- `remoteConfigEnabled`: pass `false` to turn Remote Config off. It is on by default.

The defaults are the values the script used before this release, so a website that sets none of these options behaves as before. A number outside its range is clamped to the nearest limit, and a value of the wrong type is ignored, as if the option were not set. A value set in Remote Config overrides the first four of these and `calculateLatency`.

A large `maxBufferSize` or a long `flushInterval` means more events are waiting to be sent when a visitor leaves a page, and browsers limit how much a page can send at that moment.

### Changes you may notice

A website that changes nothing can observe the following once 1.1.0 is live:

- **One new request per tab, at most every 5 minutes.** It fetches your organization's Remote Config from the host events already go to, with the browser's preflight before it, and is retried once, 5 seconds later, if it fails in a way that may be momentary. To turn it off, add `remoteConfigEnabled: false` to the options of `MoveoOne.init`. The script then makes no Remote Config request and keeps nothing in `sessionStorage`.
- **One new `sessionStorage` entry,** `moveo-remote-config`. It holds the settings received, the Remote Config version, the time it was fetched and a short fingerprint that tells tokens apart: no personal data, and not the token itself. The browser removes it when the tab is closed.
- **The script reports version 1.1.0,** in the `libVersion` of its events and from `MoveoOne.getLibVersion()`. The number matches the Moveo One iOS, Android, Flutter, React Native and JavaScript libraries that support Remote Config.
- **Values already set for your organization take effect.** If your organization has already set a Remote Config, for example for a Moveo One app library, those values apply to your website from the moment 1.1.0 is live. Until your organization sets something, nothing changes.
- **The `timeout` status states the timeout that applied** to that `predict` call. With the default it reads as before: `Request timed out after 500 milliseconds`.
- **Latency reports record** the predict timeout that applied to the call and the version of the Remote Config in use.

See "Remote Config" in the [README](README.md) for details.
