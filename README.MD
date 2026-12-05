# Litewire

Litewire is a lightweight HTML-driven JavaScript library for reactive state,
HTTP requests, dynamic ES modules, DOM swaps, browser history, plugins, and
stores.

Visit [Litewire Official Site](https://litewire.zainurrahman.my.id) for complete documentation

## Compatibility

Litewire 1.1.0 is additive and backward compatible with 1.0.x:

- Existing `lw-*` and `lw:*` attributes continue to work.
- Legacy JavaScript expressions remain the default.
- Existing constructor options remain valid.
- Existing global and local models remain supported.
- Existing swap modes and history behavior remain unchanged.
- New features are opt-in or supplied as additional APIs.

Use `expressionMode: "safe"` only after updating markup to safe expressions.
The default `legacy` mode preserves existing applications.

## Installation

As an ES module:

```html
<script type="module" src="/litewire.js"></script>
```

```sh
npm install litewire
```

Import the package from your application's JavaScript entry point:

```js
import "litewire";
```

The module creates `window.litewire` when the DOM is ready.

For custom initialization:

```html
<script type="module">
  window.litewire = {};
  const { Litewire } = await import("/litewire.js");

  window.litewire = new Litewire({
    baseUrl: "/app",
    loadingClass: "is-loading",
  });
</script>
```

The placeholder prevents double initialization before the configured instance
is assigned.

## Configuration

```js
new Litewire({
  baseUrl: "/app",
  loadingClass: "litewire-request",
  expressionMode: "legacy", // or "safe"
  requestDefaults: {
    headers: { "X-App": "demo" },
    credentials: "same-origin",
    timeout: 10000,
    concurrency: "parallel", // parallel, replace, or cancel
    retries: 2,
    retryDelay: 250,
  },
});
```

`baseUrl` resolution order is:

1. Constructor `baseUrl`
2. `<meta name="base-url" content="...">`
3. `window.AppConfig.baseUrl`
4. `window.location.origin`

## HTTP Requests

```html
<button
  lw-post="/messages"
  lw-target="#messages"
  lw-swap="prepend"
  lw-indicator="#saving"
>
  Send
</button>

<span id="saving" class="litewire-indicator" hidden>Saving...</span>
<div id="messages"></div>
```

Supported request attributes:

| Attribute | Purpose |
|---|---|
| `lw-get` | GET request |
| `lw-post` | POST request |
| `lw-put` | PUT request |
| `lw-patch` | PATCH request |
| `lw-delete` | DELETE request |
| `lw-trigger` | DOM event, `load`, or polling interval such as `every 5s` |
| `lw-target` | Response target CSS selector |
| `lw-swap` | `innerHTML`, `outerHTML`, `prepend`, `append`, positional swaps, `delete`, `none`, or `textContent` |
| `lw-select` | CSS selector for content to extract from the response |
| `lw-swap-oob` | Response element attribute for updating another target |
| `lw-indicator` | Loading indicator CSS selector |
| `lw-push-url` | `true`, `false`, or a custom URL |
| `lw-headers` | JSON object of additional headers |
| `lw-credentials` | Fetch credentials policy |
| `lw-json` | Send JSON; optional expression is the payload |
| `lw-timeout` | Abort timeout in milliseconds |
| `lw-retries` | Retry count |
| `lw-retry-delay` | Base retry delay in milliseconds |
| `lw-concurrency` | `parallel`, `replace`, or `cancel` |

For GET requests, a containing form or control supplies query parameters.
For POST, PUT, PATCH, and DELETE requests, Litewire sends the nearest form as
`FormData` unless `lw-json` is present.

JSON examples:

```html
<button
  lw-post="/tasks"
  lw-json
  lw-target="#task"
  lw-headers='{"X-Requested-With":"Litewire"}'
>
  Create
</button>

<button
  lw-patch="/tasks/42"
  lw-json="{ done: true }"
  lw-target="#task"
>
  Complete
</button>
```

The second example remains valid in legacy expression mode. Safe expression
mode does not evaluate JSON objects containing method calls or JavaScript.

### Concurrency

```html
<input
  lw-get="/search"
  lw-trigger="input"
  lw-concurrency="replace"
  lw-timeout="5000"
  lw-retries="2"
>
```

- `parallel` allows multiple requests.
- `replace` aborts the element's previous request.
- `cancel` ignores a new request while one is active.

### Polling

Use the `every` trigger with a time interval to poll an endpoint:

```html
<section
  lw-get="/notifications"
  lw-trigger="every 5s"
  lw-target="#notifications"
>
  Waiting for notifications...
</section>
<div id="notifications"></div>
```

Intervals accept milliseconds, seconds, or minutes (`every 500ms`, `every 5s`,
`every 1m`). The first request runs after one interval. Polling stops when the
trigger element is removed or when `litewire.destroy()` is called. Polling is
for request attributes; component triggers remain event-driven.

Application code can abort a request:

```js
litewire.abort(document.querySelector("#search"));
```

### Loading classes and lifecycle events

Litewire adds the configured loading class to the trigger and indicators.
It dispatches these bubbling events:

```js
document.addEventListener("litewire:beforeRequest", (event) => {
  console.log(event.detail.method, event.detail.url);
});

document.addEventListener("litewire:afterRequest", (event) => {
  console.log(event.detail.status);
});

document.addEventListener("litewire:error", (event) => {
  console.error(event.detail.error);
});
```

## Local Reactive State

```html
<div lw:state="{ open: false, count: 0 }">
  <button lw:click="open = !open">Toggle</button>
  <button lw:click="count++">Increment</button>
  <p lw:show="open" lw:text="count"></p>
</div>
```

State changes update `lw:text`, `lw:show`, `lw:class`, and `lw:for`.

Litewire 1.1.0 wraps nested objects and arrays, so nested assignments also
trigger rendering:

```html
<div lw:state="{ user: { name: 'Maya' } }">
  <input lw:model="user.name">
  <p lw:text="user.name"></p>
</div>
```

Legacy expression state is evaluated with JavaScript by default. Safe expression
mode accepts JSON-compatible state objects:

```html
<div lw:state='{"open": false, "count": 0}'></div>
```

Configure safe mode before Litewire initializes:

```html
<meta name="litewire-expression-mode" content="safe">
```

The constructor `expressionMode: "safe"` option is preferred for application
code. Both browser auto-initialization and custom initialization must use the
same mode.

## Expression Variables

Event expressions receive:

- `$event`
- `$el`
- `$value`
- `$state`
- `$wire`
- `$index`

Loop item names and loop index names are available inside `lw:for` templates.

Supported event modifiers include:

- `.prevent`
- `.stop`
- `.once`
- `.capture`
- `.passive`
- `.self`
- `.outside`
- `.window`
- `.document`
- `.debounce.300ms`
- `.throttle.300ms`

Example:

```html
<input lw:input.debounce.300ms="search = $value">
<div lw:click.outside="open = false">Menu</div>
```

## Bindings

| Attribute | Behavior |
|---|---|
| `lw:text="expression"` | Sets `textContent` |
| `lw:show="expression"` | Sets `hidden` |
| `lw:class="expression"` | Adds enabled classes from an object |
| `lw:model="name"` | Updates state/global model on input |
| `lw:model.live` | Alias for input binding |
| `lw:model.change` | Updates on change |
| `lw:model.blur` | Updates on blur |

For a global model:

```html
<input lw:model="status" aria-label="Status">
<p><span lw:text="status"></span></p>
```

```js
litewire.setModel("status", "Ready");
litewire.getModel("status"); // "Ready"
```

You can update matching DOM targets directly:

```html
<input lw:model="#live-preview">
<p id="live-preview"></p>
```

## Lists

```html
<template lw:for="(item, index) in items">
  <article lw:text="item.name"></article>
</template>
```

Use `lw:key` for stable keyed reconciliation:

```html
<template lw:for="item in items" lw:key="item.id">
  <article lw:text="item.name"></article>
</template>
```

When no key is supplied, Litewire preserves its original rebuild behavior.
A keyed list keeps matching nodes and updates their loop scope.

## Dynamic Components

```html
<div
  lw-component="/components/counter.js"
  lw-trigger="load"
></div>
```

The module may export a default function or class:

```js
export default function counter(element, params) {
  element.textContent = params.label || "Ready";

  return () => {
    // Optional unmount cleanup
  };
}
```

Class components may implement `unmount()` or `destroy()`:

```js
export default class Counter {
  constructor(element, params) {}

  unmount() {
    // Cleanup timers, listeners, subscriptions, etc.
  }
}
```

Litewire calls unmount/destroy cleanup when a mounted root or one of its
descendants is removed from `document.body`.

## Stores

```js
const cart = litewire.store("cart", {
  items: [],
  get count() {
    return this.items.length;
  },
});

cart.items.push({ id: 1 });
```

Stores are reactive, scoped application objects. Subscribe to DOM changes with
the existing custom events or call `litewire.process(document)` after
application-managed DOM updates.

## Plugins and Extensions

```js
litewire.plugin("analytics", (litewire) => {
  document.addEventListener("litewire:afterRequest", (event) => {
    console.log("request", event.detail);
  });
});

litewire.extension("json-response", {
  handle(response) {
    return response.json();
  },
});
```

Plugins receive the Litewire instance during installation. Extensions are
registered by name for application use.

Litewire does not provide a WebSocket wrapper. Applications that need WebSockets
can use the browser's native `WebSocket` API directly.

Litewire does not provide a Server-Sent Events helper. Applications that need
SSE can use the browser's native `EventSource` API directly.

## HTML Swaps and History

Litewire's innerHTML/outerHTML swap behavior continues to scan and mount new
Litewire markup.

```html
<button
  lw-get="/page/two"
  lw-target="#content"
  lw-push-url="true"
>
  Next
</button>
```

Back and Forward restore Litewire-cached markup or fetch a fallback URL.

Select part of a response:

```html
<button lw-get="/dashboard" lw-select="#dashboard-summary" lw-target="#summary">
  Refresh summary
</button>
```

Update a separate target with an out-of-band response element:

```html
<button lw-get="/notifications" lw-target="#notification-list">
  Refresh notifications
</button>
<ul id="notification-list">...</ul>
<span id="notification-count">0</span>
```

The response can contain the main fragment and another target:

```html
<ul>...notification items...</ul>
<span id="notification-count" lw-swap-oob="innerHTML:#notification-count">4</span>
```

Without an explicit selector, `lw-swap-oob="true"` uses the response element's
ID and replaces the matching target with its outer HTML. OOB attributes support
`innerHTML`, `outerHTML`, `prepend`, `append`, `beforebegin`, and `afterend`
followed by `:<selector>`.

### Additional reactive bindings

`lw:bind` applies an object of attributes, properties, classes, and styles:

```html
<button lw:bind="{ disabled: saving, title: label, class: { active: selected } }">
  Save
</button>
```

Event-handler attributes and `innerHTML`/`outerHTML` cannot be set with `lw:bind`.
`lw:html` inserts HTML from a state expression; only use trusted or sanitized
content:

```html
<div lw:html="trustedMarkup"></div>
```

Use `template[lw:if]` to create and remove a DOM subtree:

```html
<template lw:if="detailsOpen">
  <section>Details</section>
</template>
```

Litewire scans inserted markup and runs component cleanup when a subtree is
actually removed. Moving a node within the document does not count as removal.

## Processing and Cleanup

```js
litewire.process(document);
litewire.destroy();
```

- `process(root)` scans and mounts Litewire directives and components in `root`.
- `destroy()` disconnects the mutation observer and aborts active requests.
- `litewire.abort(element)` aborts one element request.

## Security

- Insert only trusted or sanitized server HTML.
- Do not build HTML or expressions from untrusted input.
- Use `expressionMode: "safe"` for stricter expression handling.
- Safe mode is opt-in to preserve 1.0.x applications.
- Validate CSRF tokens and authorization on the server.

Litewire sends `X-CSRF-TOKEN` when this meta tag exists:

```html
<meta name="csrf-token" content="server-generated-token">
```

## Public API

```text
Litewire
Litewire.version
Litewire.VERSION
new Litewire(options)
litewire.process(root)
litewire.destroy()
litewire.abort(element)
litewire.plugin(name, implementation)
litewire.extension(name, implementation)
litewire.store(name, initialState)
litewire.getModel(name)
litewire.setModel(name, value)
```

## Testing

Run the automated suite:

```sh
npm test
```

Run only unit tests:

```sh
npm run test:unit
```

Run real Chromium browser tests:

```sh
npx playwright install chromium
npm run test:browser
```

Run both suites:

```sh
npm run test:all
```

Unit tests use jsdom and Node's built-in test runner. Browser tests use
Playwright with a local HTTP server. The suites currently verify:

- Legacy nested reactivity
- Safe expression reads and assignments
- PATCH, JSON, headers, credentials, and DOM swaps
- Replace-concurrency request abort behavior
- Keyed loop node reuse and rebinding
- Stores, plugins, extensions, processing, and destruction
- Polling, timeout/retries, response selection, OOB swaps, and the new bindings
- Real Chromium HTTP, dynamic ES module loading, history, and
  component unmount behavior


**Help me buy my kids schoolbooks:** [https://paypal.me/justumg](https://paypal.me/justumg)