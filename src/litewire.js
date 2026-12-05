class Litewire {
  constructor(options = {}) {
    const metaBaseUrl = document
      .querySelector('meta[name="base-url"]')
      ?.getAttribute("content");
    const rawBaseUrl =
      options.baseUrl ||
      metaBaseUrl ||
      window.AppConfig?.baseUrl ||
      window.location.origin;
    const expressionModeMeta = document
      .querySelector('meta[name="litewire-expression-mode"]')
      ?.getAttribute("content");
    this.baseUrl = rawBaseUrl.replace(/\/+$/, "");
    this.loadingClass = options.loadingClass || "litewire-request";
    this.expressionMode =
      options.expressionMode ||
      expressionModeMeta ||
      window.AppConfig?.expressionMode ||
      "legacy";
    this.requestDefaults = {
      headers: {},
      credentials: "same-origin",
      timeout: 0,
      concurrency: "parallel",
      retries: 0,
      retryDelay: 250,
      ...(options.requestDefaults || {}),
    };
    this.pluginRegistry = new Map();
    this.pluginInstallations = new Map();
    this.stores = new Map();
    this.storeValues = new Proxy(Object.create(null), {
      get(target, property) {
        if (typeof property === "symbol") return Reflect.get(target, property);
        return Object.prototype.hasOwnProperty.call(target, property)
          ? target[property]
          : {};
      },
    });
    this.extensions = new Map();
    this.controllers = new Map();
    this.requestIndicators = new Map();
    this.buttonLoading = new WeakMap();
    this.activeRequestCount = 0;
    this.globalLoader = null;
    this.pollTimers = new Set();
    this.disposers = new Set();
    this.destroyed = false;
    this.observer = null;
    this.models = {};
    this.init();
  }
  init() {
    this.createGlobalLoader();
    this.scan(document);
    this.loadComponents(document);
    this.observe();
    this.listenToHistory();
  }
  process(root = document) {
    this.scan(root);
    this.loadComponents(root);
  }
  destroy() {
    this.destroyed = true;
    if (this.observer) this.observer.disconnect();
    this.disposeTree(document.body);
    this.controllers.forEach((controllers) => {
      controllers.forEach((controller) => controller.abort("litewire:destroy"));
    });
    this.controllers.clear();
    this.requestIndicators.clear();
    this.pollTimers.forEach((timer) => clearInterval(timer));
    this.pollTimers.clear();
    this.disposers.forEach((dispose) => dispose());
    this.disposers.clear();
  }
  listen(target, eventName, handler, options) {
    target.addEventListener(eventName, handler, options);
    const dispose = () => target.removeEventListener(eventName, handler, options);
    this.disposers.add(dispose);
    return () => {
      this.disposers.delete(dispose);
      dispose();
    };
  }
  getActiveRequests(el) {
    let active = this.controllers.get(el);
    if (!active) {
      active = new Set();
      this.controllers.set(el, active);
    }
    return active;
  }
  clearRequest(el, controller) {
    const active = this.controllers.get(el);
    if (!active) return;
    active.delete(controller);
    if (active.size === 0) this.controllers.delete(el);
  }
  createGlobalLoader() {
    const existing = document.querySelector("[data-litewire-global-loader]");
    if (existing) {
      this.globalLoader = existing;
      return;
    }

    const loader = document.createElement("div");
    loader.className = "litewire-global-loader";
    loader.setAttribute("data-litewire-global-loader", "");
    loader.setAttribute("role", "status");
    loader.setAttribute("aria-live", "polite");
    loader.setAttribute("aria-atomic", "true");

    const spinner = document.createElement("span");
    spinner.className = "spinner-border spinner-border-sm text-primary";
    spinner.setAttribute("aria-hidden", "true");

    const text = document.createElement("span");
    text.textContent = "Loading...";
    loader.append(spinner, text);
    (document.body || document.documentElement).appendChild(loader);
    this.globalLoader = loader;
  }
  setGlobalLoading(isLoading) {
    this.activeRequestCount = Math.max(
      0,
      this.activeRequestCount + (isLoading ? 1 : -1),
    );
    this.globalLoader?.classList.toggle(
      "is-active",
      this.activeRequestCount > 0,
    );
  }
  startButtonLoading(button) {
    if (!button || button.tagName !== "BUTTON") return null;

    let state = this.buttonLoading.get(button);
    if (!state) {
      state = {
        nodes: Array.from(button.childNodes),
        ariaBusy: button.getAttribute("aria-busy"),
        active: 0,
      };

      const spinner = document.createElement("span");
      spinner.className = "spinner-border spinner-border-sm me-2";
      spinner.setAttribute("aria-hidden", "true");

      const label = document.createElement("span");
      label.textContent = "Loading...";
      button.replaceChildren(spinner, label);
      button.setAttribute("aria-busy", "true");
      this.buttonLoading.set(button, state);
    }

    state.active++;
    return button;
  }
  finishButtonLoading(button) {
    if (!button) return;
    const state = this.buttonLoading.get(button);
    if (!state) return;

    state.active--;
    if (state.active > 0) return;

    button.replaceChildren(...state.nodes);
    if (state.ariaBusy === null) {
      button.removeAttribute("aria-busy");
    } else {
      button.setAttribute("aria-busy", state.ariaBusy);
    }
    this.buttonLoading.delete(button);
  }
  parseDuration(value) {
    const match = String(value || "").trim().match(/^(\d+(?:\.\d+)?)(ms|s|m)?$/i);
    if (!match) return null;
    const amount = Number(match[1]);
    const unit = (match[2] || "ms").toLowerCase();
    const milliseconds = amount * (unit === "s" ? 1000 : unit === "m" ? 60000 : 1);
    return Number.isFinite(milliseconds) && milliseconds > 0
      ? milliseconds
      : null;
  }
  waitForRetry(delay, signal) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason || new DOMException("Aborted", "AbortError"));
        return;
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, delay);
      const onAbort = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        reject(signal.reason || new DOMException("Aborted", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
  disposeTree(root) {
    if (!root || root.nodeType !== Node.ELEMENT_NODE) return;
    const nodes = [root, ...root.querySelectorAll("*")];
    nodes.forEach((el) => {
      if (el._litewirePollTimer) {
        clearInterval(el._litewirePollTimer);
        this.pollTimers.delete(el._litewirePollTimer);
        el._litewirePollTimer = null;
      }
      const active = this.controllers.get(el);
      if (active) {
        active.forEach((controller) => controller.abort("litewire:removed"));
      }
      if (typeof el._litewireUnmount === "function") {
        try {
          el._litewireUnmount();
        } catch (err) {
          console.error("[Litewire Error] Component unmount failed:", err);
        }
        el._litewireUnmount = null;
      }
      el._litewireComponentMounted = false;
      el._litewireMountGeneration = (el._litewireMountGeneration || 0) + 1;
      if (el._litewireDisposers) {
        el._litewireDisposers.forEach((dispose) => dispose());
        el._litewireDisposers = [];
      }
    });
  }
  plugin(name, implementation, options = {}) {
    if (typeof implementation === "undefined") {
      return this.pluginRegistry.get(name);
    }

    if (
      typeof implementation !== "function" &&
      (!implementation || typeof implementation.install !== "function")
    ) {
      throw new TypeError("A Litewire plugin must be a function or provide install(litewire).");
    }

    if (this.pluginInstallations.get(name) === implementation) {
      return this;
    }

    this.pluginRegistry.set(name, implementation);
    if (typeof implementation.install === "function") {
      implementation.install(this, options);
    } else if (typeof implementation === "function") {
      implementation(this, options);
    }
    this.pluginInstallations.set(name, implementation);
    return this;
  }
  extension(name, implementation) {
    if (typeof implementation === "undefined") {
      return this.extensions.get(name);
    }
    this.extensions.set(name, implementation);
    return this;
  }
  store(name, initialState) {
    if (!this.stores.has(name)) {
      const state = this.createReactiveState(
        initialState && typeof initialState === "object" ? initialState : {},
        null,
      );
      this.stores.set(name, state);
      this.storeValues[name] = state;
      this.renderGlobalBindings();
    }
    return this.stores.get(name);
  }
  abort(el) {
    const controllers = el && this.controllers.get(el);
    if (controllers) {
      controllers.forEach((controller) => controller.abort("litewire:manual"));
    }
  }
  async loadComponents(root) {
    const selector = "[lw-component]";
    const elements = root.querySelectorAll
      ? root.querySelectorAll(selector)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(selector)) {
      this.registerComponent(root);
    }
    elements.forEach((el) => this.registerComponent(el));
  }
  registerComponent(el) {
    const trigger = el.getAttribute("lw-trigger");
    if (trigger && trigger !== "load") {
      if (el._litewireComponentTriggerBound) return;
      el._litewireComponentTriggerBound = !0;
      const dispose = this.listen(el, trigger, (e) => {
        if (trigger === "click") e.preventDefault();
        this.mountTriggeredComponent(el);
      });
      (el._litewireDisposers || (el._litewireDisposers = [])).push(dispose);
      return;
    }
    this.mountComponent(el);
  }
  async mountTriggeredComponent(source) {
    const targetSelector = source.getAttribute("lw-target");
    let target = source;
    if (targetSelector) {
      try {
        target = document.querySelector(targetSelector);
      } catch (err) {
        console.error(
          `[Litewire Error] Invalid lw-target selector "${targetSelector}":`,
          err,
        );
        return;
      }
    }
    if (!target) {
      console.error(
        `[Litewire Error] No element matches lw-target selector "${targetSelector}".`,
      );
      return;
    }
    await this.mountComponent(target, source);
  }

  async mountComponent(el, source = el) {
    // Only block repeated mounting if mounting on itself (non-trigger loads)
    if (
      el._litewireComponentMounted ||
      source._litewireComponentLoading
    )
      return;

    const targetGeneration = el._litewireMountGeneration || 0;
    const sourceGeneration = source._litewireMountGeneration || 0;
    const rawPath = source.getAttribute("lw-component");
    if (!rawPath) return;

    source._litewireComponentLoading = true;
    const cleanPath = rawPath.replace(/^\/+/, "");
    const fullPath = `${this.baseUrl}/${cleanPath}`;

    try {
      const module = await import(fullPath);
      if (
        targetGeneration !== (el._litewireMountGeneration || 0) ||
        sourceGeneration !== (source._litewireMountGeneration || 0)
      ) {
        return;
      }
      const params = { ...source.dataset };
      const componentFn = module.default || Object.values(module)[0];

      if (typeof componentFn === "function") {
        let isConstructor = true;
        try {
          Reflect.construct(String, [], componentFn);
        } catch {
          isConstructor = false;
        }

        if (isConstructor) {
          const component = new componentFn(el, params);
          if (component && typeof component.unmount === "function") {
            el._litewireUnmount = component.unmount.bind(component);
          } else if (typeof componentFn.prototype?.destroy === "function") {
            el._litewireUnmount = () => componentFn.prototype.destroy.call(component);
          }
        } else {
          const cleanup = componentFn(el, params);
          if (typeof cleanup === "function") {
            el._litewireUnmount = cleanup;
          } else if (cleanup && typeof cleanup.unmount === "function") {
            el._litewireUnmount = cleanup.unmount.bind(cleanup);
          } else if (cleanup && typeof cleanup.destroy === "function") {
            el._litewireUnmount = cleanup.destroy.bind(cleanup);
          }
        }

        el._litewireComponentMounted = true;
      } else {
        console.error(
          `[Litewire Error] No valid export found in module: ${fullPath}`,
        );
      }
    } catch (err) {
      console.error(
        `[Litewire Error] Failed to mount component from ${fullPath}:`,
        err,
      );
    } finally {
      source._litewireComponentLoading = false;
    }
  }

  scan(root) {
    const requestSelector =
      '[lw-get], [lw-post], [lw-put], [lw-patch], [lw-delete], [lw-trigger="load"]';
    const modelSelector = [
      "[lw\\:model]",
      "[lw\\:model\\.live]",
      "[lw\\:model\\.change]",
      "[lw\\:model\\.blur]",
    ].join(", ");
    const expressionEventNames = new Set([
      "lw:click",
      "lw:input",
      "lw:change",
      "lw:submit",
      "lw:keydown",
      "lw:keyup",
      "lw:focus",
      "lw:blur",
    ]);
    const hasExpressionEvent = (el) =>
      Array.from(el.attributes).some((attr) =>
        expressionEventNames.has(attr.name.split(".")[0]),
      );
    const stateSelector = "[lw\\:state]";
    const textSelector = "[lw\\:text]";
    const showSelector = "[lw\\:show]";
    const classSelector = "[lw\\:class]";
    const bindSelector = "[lw\\:bind]";
    const htmlSelector = "[lw\\:html]";
    const ifSelector = "template[lw\\:if]";
    const forSelector = "template[lw\\:for]";
    const requestElements = root.querySelectorAll
      ? root.querySelectorAll(requestSelector)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(requestSelector)) {
      this.bindElement(root);
    }
    requestElements.forEach((el) => {
      this.bindElement(el);
    });
    const stateElements = root.querySelectorAll
      ? root.querySelectorAll(stateSelector)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(stateSelector)) {
      this.bindState(root);
    }
    stateElements.forEach((el) => {
      this.bindState(el);
    });
    const forElements = root.querySelectorAll
      ? root.querySelectorAll(forSelector)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(forSelector)) {
      this.bindFor(root);
    }
    forElements.forEach((el) => {
      this.bindFor(el);
    });
    const modelElements = root.querySelectorAll
      ? root.querySelectorAll(modelSelector)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(modelSelector)) {
      this.bindModel(root);
    }
    modelElements.forEach((el) => {
      this.bindModel(el);
    });
    const expressionElements = root.querySelectorAll
      ? Array.from(root.querySelectorAll("*")).filter(hasExpressionEvent)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && hasExpressionEvent(root)) {
      this.bindExpression(root);
    }
    expressionElements.forEach((el) => {
      this.bindExpression(el);
    });
    const textElements = root.querySelectorAll
      ? root.querySelectorAll(textSelector)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(textSelector)) {
      this.bindText(root);
    }
    textElements.forEach((el) => {
      this.bindText(el);
    });
    const showElements = root.querySelectorAll
      ? root.querySelectorAll(showSelector)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(showSelector)) {
      this.bindShow(root);
    }
    showElements.forEach((el) => {
      this.bindShow(el);
    });
    const classElements = root.querySelectorAll
      ? root.querySelectorAll(classSelector)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(classSelector)) {
      this.bindClass(root);
    }
    classElements.forEach((el) => {
      this.bindClass(el);
    });
    const bindElements = root.querySelectorAll
      ? root.querySelectorAll(bindSelector)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(bindSelector)) {
      this.bindBindings(root);
    }
    bindElements.forEach((el) => this.bindBindings(el));
    const htmlElements = root.querySelectorAll
      ? root.querySelectorAll(htmlSelector)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(htmlSelector)) {
      this.bindHtml(root);
    }
    htmlElements.forEach((el) => this.bindHtml(el));
    const ifElements = root.querySelectorAll
      ? root.querySelectorAll(ifSelector)
      : [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(ifSelector)) {
      this.bindIf(root);
    }
    ifElements.forEach((el) => this.bindIf(el));
  }
  bindElement(el) {
    if (el._litewireBound) return;
    el._litewireBound = !0;
    const trigger =
      el.getAttribute("lw-trigger") ||
      (el.tagName === "FORM" ? "submit" : "click");
    if (trigger === "load") {
      this.executeRequest(el);
      return;
    }
    const pollMatch = trigger.match(/^every\s+(.+)$/i);
    if (pollMatch) {
      const interval = this.parseDuration(pollMatch[1]);
      if (!interval) {
        console.error(`[Litewire Error] Invalid polling interval "${trigger}".`);
        return;
      }
      const timer = setInterval(() => {
        if (el.isConnected && !this.destroyed) this.executeRequest(el);
      }, interval);
      el._litewirePollTimer = timer;
      this.pollTimers.add(timer);
      return;
    }
    const dispose = this.listen(el, trigger, (e) => {
      if (el.tagName === "FORM" || trigger === "click") {
        e.preventDefault();
      }
      const submitter = el.tagName === "FORM" ? e.submitter : el;
      this.executeRequest(el, false, submitter);
    });
    (el._litewireDisposers || (el._litewireDisposers = [])).push(dispose);
  }
  bindState(el) {
    if (el._litewireStateBound) return;
    el._litewireStateBound = !0;
    const expression = el.getAttribute("lw:state");
    if (!expression) {
      el._litewireState = this.createReactiveState({}, el);
      return;
    }
    try {
      const initialState = this.evaluateState(expression);
      if (initialState === null || typeof initialState !== "object") {
        throw new Error("lw:state must evaluate to an object");
      }
      el._litewireState = this.createReactiveState(initialState, el);
      this.renderState(el);
    } catch (err) {
      console.error(
        "[Litewire Error] Failed to initialize lw:state:",
        expression,
        err,
      );
    }
  }
  evaluateState(expression) {
    if (this.expressionMode === "safe") {
      const normalized = expression.trim();
      if (normalized.startsWith("{") && normalized.endsWith("}")) {
        try {
          return JSON.parse(
            normalized
              .replace(/([{,]\s*)([A-Za-z_$][\w$]*)(\s*:)/g, '$1"$2"$3')
              .replace(/,\s*([}\]])/g, "$1"),
          );
        } catch {
          throw new Error("Safe expression mode requires JSON-compatible lw:state");
        }
      }
      throw new Error("Safe expression mode requires an object literal for lw:state");
    }
    return Function(`"use strict"; return (${expression});`)();
  }
  createReactiveState(initialState, root) {
    const litewire = this;
    const proxies = new WeakMap();
    let batchDepth = 0;
    let renderPending = false;
    const render = () => {
      if (root) {
        litewire.renderState(root);
      } else {
        litewire.renderGlobalBindings();
      }
    };
    const requestRender = () => {
      if (batchDepth) {
        renderPending = true;
      } else {
        render();
      }
    };
    const arrayMutators = new Set([
      "copyWithin",
      "fill",
      "pop",
      "push",
      "reverse",
      "shift",
      "sort",
      "splice",
      "unshift",
    ]);
    const wrap = (value) => {
      if (!value || typeof value !== "object") return value;
      if (proxies.has(value)) return proxies.get(value);
      const proxy = new Proxy(value, {
        get(target, property, receiver) {
          if (Array.isArray(target) && arrayMutators.has(property)) {
            return (...args) => {
              batchDepth++;
              try {
                return Reflect.apply(
                  Array.prototype[property],
                  receiver,
                  args,
                );
              } finally {
                batchDepth--;
                if (!batchDepth && renderPending) {
                  renderPending = false;
                  render();
                }
              }
            };
          }
          const child = Reflect.get(target, property, receiver);
          return wrap(child);
        },
        set(target, property, value) {
          const result = Reflect.set(target, property, wrap(value));
          requestRender();
          return result;
        },
        deleteProperty(target, property) {
          const result = Reflect.deleteProperty(target, property);
          requestRender();
          return result;
        },
      });
      proxies.set(value, proxy);
      proxies.set(proxy, proxy);
      return proxy;
    };
    return wrap(initialState);
  }
  getStateRoot(el) {
    let current = el;
    while (current && current !== document) {
      if (current.nodeType === Node.ELEMENT_NODE) {
        if (current._litewireState) {
          return current;
        }
      }
      current = current.parentElement;
    }
    return null;
  }
  getState(el) {
    const root = this.getStateRoot(el);
    if (root) {
      return root._litewireState;
    }
    return this.models;
  }
  evaluateSafeExpression(expression, scope) {
    const assignment = expression.match(
      /^\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*(\+\+|--|\+=|-=|\*=|\/=|=)\s*(.*?)\s*$/,
    );
    if (assignment) {
      const path = assignment[1].split(".");
      let owner = scope;
      for (let i = 0; i < path.length - 1; i++) {
        owner = owner[path[i]];
        if (owner == null) throw new Error(`Unknown expression path: ${assignment[1]}`);
      }
      const key = path[path.length - 1];
      const operator = assignment[2];
      if (operator === "++" || operator === "--") {
        const oldValue = owner[key];
        owner[key] = oldValue + (operator === "++" ? 1 : -1);
        return owner[key];
      }
      if (assignment[3] === "") throw new Error("Missing assignment value");
      const rightExpression = assignment[3];
      const right = rightExpression === "true" ? true :
        rightExpression === "false" ? false :
        /^["']/.test(rightExpression) ? rightExpression.slice(1, -1) :
        /^\d/.test(rightExpression) ? Number(rightExpression) :
        this.evaluateSafeExpression(rightExpression, scope);
      owner[key] =
        operator === "=" ? right :
        operator === "+=" ? owner[key] + right :
        operator === "-=" ? owner[key] - right :
        operator === "*=" ? owner[key] * right :
        owner[key] / right;
      return owner[key];
    }
    const tokens = expression
      .match(/(?:\b(?:true|false|null|undefined)\b|\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|\b\d+(?:\.\d+)?\b|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|===|!==|==|!=|<=|>=|&&|\|\||=>|\+\+|--|\+=|-=|\*=|\/=|[()[\]{}.?,:+\-*/!<>%])/g)
      || [];
    let index = 0;
    const peek = () => tokens[index];
    const take = () => tokens[index++];
    const readValue = () => {
      const token = take();
      if (token === "true") return true;
      if (token === "false") return false;
      if (token === "null") return null;
      if (token === "undefined") return undefined;
      if (/^["']/.test(token)) {
        try {
          return JSON.parse(token.replace(/^'|'$/g, '"').replace(/\\"/g, '"'));
        } catch {
          return token.slice(1, -1);
        }
      }
      if (/^\d/.test(token)) return Number(token);
      if (token === "(") {
        const value = parseExpression();
        if (take() !== ")") throw new Error("Missing closing parenthesis");
        return value;
      }
      if (token === "[") {
        const values = [];
        while (peek() && peek() !== "]") {
          values.push(parseExpression());
          if (peek() === ",") take();
        }
        if (take() !== "]") throw new Error("Missing closing bracket");
        return values;
      }
      if (!token || /^[()[\]{}.?,:+\-*/!<>%]/.test(token)) {
        throw new Error(`Unsupported expression token: ${token}`);
      }
      const parts = token.split(".");
      let value = scope;
      for (const part of parts) {
        if (value == null) return undefined;
        value = value[part];
      }
      return value;
    };
    const parseUnary = () => {
      const token = peek();
      if (token === "!" || token === "+" || token === "-") {
        take();
        const value = parseUnary();
        return token === "!" ? !value : token === "-" ? -value : +value;
      }
      return readValue();
    };
    const parseMultiplicative = () => {
      let value = parseUnary();
      while (peek() === "*" || peek() === "/" || peek() === "%") {
        const operator = take();
        const right = parseUnary();
        value =
          operator === "*"
            ? value * right
            : operator === "/"
              ? value / right
              : value % right;
      }
      return value;
    };
    const parseAdditive = () => {
      let value = parseMultiplicative();
      while (peek() === "+" || peek() === "-") {
        const operator = take();
        const right = parseMultiplicative();
        value = operator === "+" ? value + right : value - right;
      }
      return value;
    };
    const parseComparison = () => {
      let value = parseAdditive();
      while (
        peek() === "===" ||
        peek() === "!==" ||
        peek() === "==" ||
        peek() === "!=" ||
        peek() === "<" ||
        peek() === ">" ||
        peek() === "<=" ||
        peek() === ">="
      ) {
        const operator = take();
        const right = parseAdditive();
        value =
          operator === "===" ? value === right :
          operator === "!==" ? value !== right :
          operator === "==" ? value == right :
          operator === "!=" ? value != right :
          operator === "<" ? value < right :
          operator === ">" ? value > right :
          operator === "<=" ? value <= right :
          value >= right;
      }
      return value;
    };
    const parseLogical = () => {
      let value = parseComparison();
      while (peek() === "&&" || peek() === "||") {
        const operator = take();
        const right = parseComparison();
        value = operator === "&&" ? value && right : value || right;
      }
      return value;
    };
    const parseExpression = () => {
      const value = parseLogical();
      if (peek() === "?") {
        take();
        const whenTrue = parseExpression();
        if (take() !== ":") throw new Error("Missing ternary separator");
        const whenFalse = parseExpression();
        return value ? whenTrue : whenFalse;
      }
      return value;
    };
    const value = parseExpression();
    if (index !== tokens.length) {
      throw new Error(`Unexpected expression token: ${tokens[index]}`);
    }
    return value;
  }
  evaluateExpression(expression, el, event = null) {
    if (!expression) return undefined;
    const state = this.getState(el);
    const litewire = this;
    const scope = new Proxy(state, {
      has(target, property) {
        if (
          property === "$event" ||
          property === "$el" ||
          property === "$value" ||
          property === "$state" ||
          property === "$wire" ||
          property === "$store" ||
          (property === "$index" && el._litewireLoopScope)
        ) {
          return !0;
        }
        if (
          el._litewireLoopScope &&
          Object.prototype.hasOwnProperty.call(el._litewireLoopScope, property)
        ) {
          return !0;
        }
        return Reflect.has(target, property);
      },
      get(target, property, receiver) {
        if (property === "$event") {
          return event;
        }
        if (property === "$el") {
          return el;
        }
        if (property === "$value") {
          return litewire.getModelValue(el);
        }
        if (property === "$state") {
          return target;
        }
        if (property === "$wire") {
          return litewire;
        }
        if (property === "$store") {
          return litewire.storeValues;
        }
        if (property === "$index" && el._litewireLoopScope) {
          return el._litewireLoopScope.$index;
        }
        if (
          el._litewireLoopScope &&
          Object.prototype.hasOwnProperty.call(el._litewireLoopScope, property)
        ) {
          return el._litewireLoopScope[property];
        }
        return Reflect.get(target, property, receiver);
      },
      set(target, property, value, receiver) {
        if (
          el._litewireLoopScope &&
          Object.prototype.hasOwnProperty.call(el._litewireLoopScope, property)
        ) {
          el._litewireLoopScope[property] = value;
          return !0;
        }
        return Reflect.set(target, property, value, receiver);
      },
      deleteProperty(target, property) {
        return Reflect.deleteProperty(target, property);
      },
    });
    try {
      if (this.expressionMode === "safe") {
        return this.evaluateSafeExpression(expression, scope);
      }
      return Function(
        "$scope",
        `
                    with ($scope) {
                        return (${expression});
                    }
                `,
      )(scope);
    } catch (err) {
      console.error(`[Litewire Expression Error] ${expression}`, err);
      return undefined;
    }
  }
  bindExpression(el) {
    if (el._litewireExpressionBound) return;
    el._litewireExpressionBound = !0;
    const eventNames = new Set([
      "click",
      "input",
      "change",
      "submit",
      "keydown",
      "keyup",
      "focus",
      "blur",
    ]);
    const attributes = Array.from(el.attributes);
    const expressionAttributes = attributes.filter((attr) =>
      attr.name.startsWith("lw:"),
    );
    expressionAttributes.forEach((attr) => {
      const rawName = attr.name;
      const parts = rawName.split(".");
      const directive = parts.shift();
      if (!directive.startsWith("lw:")) {
        return;
      }
      const eventName = directive.substring(3);
      if (!eventNames.has(eventName)) {
        return;
      }
      const modifiers = parts;
      const expression = attr.value;
      if (!expression) return;
      this.bindExpressionEvent(el, eventName, expression, modifiers);
    });
  }
  bindExpressionEvent(el, eventName, expression, modifiers) {
    let target = modifiers.includes("outside") ? document : el;
    if (modifiers.includes("window")) {
      target = window;
    }
    if (modifiers.includes("document")) {
      target = document;
    }
    const debounceIndex = modifiers.indexOf("debounce");
    const throttleIndex = modifiers.indexOf("throttle");
    const modifierDelay = (index) => {
      const match = modifiers[index + 1]?.match(/^(\d+)ms$/);
      return match ? Number(match[1]) : 250;
    };
    const debounceDelay =
      debounceIndex >= 0 ? modifierDelay(debounceIndex) : null;
    const throttleDelay =
      throttleIndex >= 0 ? modifierDelay(throttleIndex) : null;
    let timeout;
    let lastRun = 0;
    let handler = (event) => {
      if (modifiers.includes("self") && event.target !== el) {
        return;
      }
      if (modifiers.includes("outside") && el.contains(event.target)) {
        return;
      }
      if (modifiers.includes("prevent")) {
        event.preventDefault();
      }
      if (modifiers.includes("stop")) {
        event.stopPropagation();
      }
      if (debounceDelay !== null) {
        clearTimeout(timeout);
        timeout = setTimeout(
          () => this.evaluateExpression(expression, el, event),
          debounceDelay,
        );
        return;
      }
      if (throttleDelay !== null) {
        const now = Date.now();
        if (now - lastRun < throttleDelay) {
          return;
        }
        lastRun = now;
      }
      this.evaluateExpression(expression, el, event);
    };
    if (modifiers.includes("once")) {
      handler = this.once(handler);
    }
    const options = {
      capture: modifiers.includes("capture"),
      passive: modifiers.includes("passive"),
      once: !1,
    };
    const dispose = this.listen(target, eventName, handler, options);
    (el._litewireDisposers || (el._litewireDisposers = [])).push(dispose);
  }
  once(handler) {
    let executed = !1;
    return (event) => {
      if (executed) return;
      executed = !0;
      handler(event);
    };
  }
  bindText(el) {
    if (el._litewireTextBound) return;
    el._litewireTextBound = !0;
    this.updateText(el);
  }
  updateText(el) {
    const expression = el.getAttribute("lw:text");
    if (!expression) return;
    const value = this.evaluateExpression(expression, el);
    el.textContent = value === null || value === undefined ? "" : String(value);
  }
  bindShow(el) {
    if (el._litewireShowBound) return;
    el._litewireShowBound = !0;
    this.updateShow(el);
  }
  updateShow(el) {
    const expression = el.getAttribute("lw:show");
    if (!expression) return;
    const value = this.evaluateExpression(expression, el);
    el.hidden = !Boolean(value);
  }
  bindClass(el) {
    if (el._litewireClassBound) return;
    el._litewireClassBound = !0;
    if (!el._litewireClassTokens) {
      el._litewireClassTokens = new Set();
    }
    this.updateClass(el);
  }
  updateClass(el) {
    if (!el._litewireClassTokens) {
      el._litewireClassTokens = new Set();
    }
    const expression = el.getAttribute("lw:class");
    if (!expression) return;
    const value = this.evaluateExpression(expression, el);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      console.error(
        "[Litewire Error] lw:class must evaluate to an object:",
        expression,
      );
      return;
    }
    const nextTokens = new Set();
    Object.entries(value).forEach(([classNames, enabled]) => {
      if (!enabled) return;
      classNames
        .split(/\s+/)
        .filter(Boolean)
        .forEach((token) => nextTokens.add(token));
    });
    el._litewireClassTokens.forEach((token) => {
      if (!nextTokens.has(token)) {
        el.classList.remove(token);
      }
    });
    nextTokens.forEach((token) => el.classList.add(token));
    el._litewireClassTokens = nextTokens;
  }
  bindBindings(el) {
    if (el._litewireBindBound) return;
    el._litewireBindBound = true;
    if (!el._litewireBoundAttributes) {
      el._litewireBoundAttributes = new Map();
    }
    this.updateBindings(el);
  }
  updateBindings(el) {
    const expression = el.getAttribute("lw:bind");
    if (!expression) return;
    if (!el._litewireBoundAttributes) {
      el._litewireBoundAttributes = new Map();
    }
    const values = this.evaluateExpression(expression, el);
    if (!values || typeof values !== "object" || Array.isArray(values)) {
      console.error("[Litewire Error] lw:bind must evaluate to an object:", expression);
      return;
    }
    const nextNames = new Set(Object.keys(values));
    el._litewireBoundAttributes.forEach((previousValue, name) => {
      if (nextNames.has(name)) return;
      if (name === "class" && previousValue instanceof Set) {
        previousValue.forEach((className) => el.classList.remove(className));
      } else if (name === "style" && previousValue instanceof Set) {
        previousValue.forEach((property) => el.style.removeProperty(property));
      } else {
        el.removeAttribute(name);
        if (name in el && typeof el[name] === "boolean") el[name] = false;
      }
      el._litewireBoundAttributes.delete(name);
    });
    Object.entries(values).forEach(([name, value]) => {
      if (/^on/i.test(name) || name === "innerHTML" || name === "outerHTML") {
        console.error(`[Litewire Error] lw:bind cannot set "${name}".`);
        return;
      }
      if (name === "class" && value && typeof value === "object") {
        const nextClasses = new Set();
        Object.entries(value).forEach(([className, enabled]) => {
          className.split(/\s+/).filter(Boolean).forEach((token) => {
            nextClasses.add(token);
            el.classList.toggle(token, Boolean(enabled));
          });
        });
        const previousClasses = el._litewireBoundAttributes.get(name);
        if (previousClasses instanceof Set) {
          previousClasses.forEach((token) => {
            if (!nextClasses.has(token)) el.classList.remove(token);
          });
        }
        el._litewireBoundAttributes.set(name, nextClasses);
        return;
      }
      if (name === "style" && value && typeof value === "object") {
        const nextProperties = new Set();
        Object.entries(value).forEach(([property, propertyValue]) => {
          const cssProperty = property.replace(
            /[A-Z]/g,
            (letter) => `-${letter.toLowerCase()}`,
          );
          nextProperties.add(cssProperty);
          el.style.setProperty(
            cssProperty,
            propertyValue == null ? "" : String(propertyValue),
          );
        });
        const previousProperties = el._litewireBoundAttributes.get(name);
        if (previousProperties instanceof Set) {
          previousProperties.forEach((property) => {
            if (!nextProperties.has(property)) el.style.removeProperty(property);
          });
        }
        el._litewireBoundAttributes.set(name, nextProperties);
        return;
      }
      if (value === false || value === null || value === undefined) {
        el.removeAttribute(name);
        if (name in el && typeof el[name] === "boolean") el[name] = false;
        return;
      }
      if (name in el && name !== "form" && name !== "list") {
        try {
          el[name] = value;
        } catch {
          el.setAttribute(name, String(value));
        }
      } else {
        el.setAttribute(name, value === true ? "" : String(value));
      }
      el._litewireBoundAttributes.set(name, value);
    });
  }
  bindHtml(el) {
    if (el._litewireHtmlBound) return;
    el._litewireHtmlBound = true;
    this.updateHtml(el);
  }
  updateHtml(el) {
    const expression = el.getAttribute("lw:html");
    if (!expression) return;
    const value = this.evaluateExpression(expression, el);
    const html = value == null ? "" : String(value);
    if (el._litewireHtmlValue === html) return;
    Array.from(el.children).forEach((child) => this.disposeTree(child));
    el.innerHTML = html;
    el._litewireHtmlValue = html;
    this.scan(el);
    this.loadComponents(el);
  }
  bindIf(el) {
    if (el._litewireIfBound) return;
    el._litewireIfBound = true;
    if (el._litewireIfVisible === undefined) el._litewireIfVisible = false;
    this.updateIf(el);
  }
  updateIf(el) {
    if (!el.isConnected || !el.content || !el.parentNode) return;
    const expression = el.getAttribute("lw:if");
    if (!expression) return;
    const visible = Boolean(this.evaluateExpression(expression, el));
    if (visible === el._litewireIfVisible) return;
    if (visible) {
      const fragment = el.content.cloneNode(true);
      const nodes = Array.from(fragment.childNodes);
      el.parentNode.insertBefore(fragment, el.nextSibling);
      el._litewireIfNodes = nodes;
      el._litewireIfVisible = true;
      this.scan(el.parentNode);
      this.loadComponents(el.parentNode);
      return;
    }
    (el._litewireIfNodes || []).forEach((node) => {
      if (node.nodeType === Node.ELEMENT_NODE) this.disposeTree(node);
      node.parentNode?.removeChild(node);
    });
    el._litewireIfNodes = [];
    el._litewireIfVisible = false;
  }
  getLoopScope(el) {
    let current = el;
    while (current && current !== document) {
      if (current._litewireLoopScope) return current._litewireLoopScope;
      current = current.parentElement;
    }
    return null;
  }
  bindFor(el) {
    if (el._litewireForBound) return;
    el._litewireForBound = !0;
    this.updateFor(el);
  }
  updateFor(el) {
    if (
      el._litewireForUpdating ||
      !el.isConnected ||
      !el.content ||
      !el.parentNode
    )
      return;
    el._litewireForBound = !0;
    const expression = el.getAttribute("lw:for") || "";
    const match = expression.match(
      /^\s*(?:\(\s*([$\w]+)\s*,\s*([$\w]+)\s*\)|([$\w]+))\s+(?:of|in)\s+([\s\S]+?)\s*$/,
    );
    if (!match) {
      console.error("[Litewire Error] Invalid lw:for expression:", expression);
      return;
    }
    const itemName = match[1] || match[3];
    const indexName = match[2];
    const iterable = this.evaluateExpression(match[4], el);
    let items;
    if (iterable == null) {
      items = [];
    } else {
      try {
        if (typeof iterable[Symbol.iterator] !== "function") {
          console.error(
            "[Litewire Error] lw:for value must be iterable:",
            expression,
          );
          return;
        }
        items = Array.from(iterable);
      } catch (err) {
        console.error(
          "[Litewire Error] Failed to read lw:for iterable:",
          expression,
          err,
        );
        return;
      }
    }
    el._litewireForUpdating = !0;
    try {
      const inheritedScope = this.getLoopScope(el);
      const keyExpression = el.getAttribute("lw:key");
      const previousGroups = new Map();
      const previousUnkeyedNodes = [];
      if (keyExpression && el._litewireForNodes instanceof Map) {
        el._litewireForNodes.forEach((group, key) => {
          previousGroups.set(key, Array.isArray(group) ? group : [group]);
        });
      } else if (keyExpression) {
        (el._litewireForNodes || []).forEach((node) => {
          const key = node._litewireLoopKey;
          if (!previousGroups.has(key)) previousGroups.set(key, []);
          previousGroups.get(key).push(node);
        });
      } else if (el._litewireForNodes instanceof Map) {
        el._litewireForNodes.forEach((group) => {
          previousUnkeyedNodes.push(...(Array.isArray(group) ? group : [group]));
        });
      } else {
        previousUnkeyedNodes.push(...(el._litewireForNodes || []));
      }
      const nextGroups = new Map();
      const orderedNodes = [];
      const applyScope = (node, scope, key) => {
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        node._litewireLoopScope = scope;
        if (keyExpression) node._litewireLoopKey = key;
        node.querySelectorAll("*").forEach((child) => {
          child._litewireLoopScope = scope;
          if (keyExpression) child._litewireLoopKey = key;
        });
      };
      const refreshBindings = (nodes) => {
        nodes.forEach((node) => {
          const refresh = (boundNode) => {
            if (boundNode.matches?.("[lw\\:text]")) this.updateText(boundNode);
            if (boundNode.matches?.("[lw\\:show]")) this.updateShow(boundNode);
            if (boundNode.matches?.("[lw\\:class]")) this.updateClass(boundNode);
            if (boundNode.matches?.("[lw\\:bind]")) this.updateBindings(boundNode);
            if (boundNode.matches?.("[lw\\:html]")) this.updateHtml(boundNode);
          };
          refresh(node);
          node.querySelectorAll?.(
            "[lw\\:text], [lw\\:show], [lw\\:class], [lw\\:bind], [lw\\:html]",
          ).forEach(refresh);
        });
      };
      let duplicateKey = false;
      items.forEach((item, index) => {
        const scope = {
          ...(inheritedScope || {}),
          [itemName]: item,
          $index: index,
        };
        if (indexName) {
          scope[indexName] = index;
        }
        let key;
        if (keyExpression) {
          el._litewireLoopScope = scope;
          key = this.evaluateExpression(keyExpression, el);
          el._litewireLoopScope = null;
          if (nextGroups.has(key)) {
            console.error(`[Litewire Error] Duplicate lw:key value "${key}".`);
            duplicateKey = true;
            return;
          }
        }
        const fragment = el.content.cloneNode(!0);
        let group = Array.from(fragment.childNodes);
        if (keyExpression && previousGroups.has(key)) {
          group = previousGroups.get(key);
          previousGroups.delete(key);
        }
        group.forEach((node) => applyScope(node, scope, key));
        if (keyExpression) nextGroups.set(key, group);
        orderedNodes.push(...group);
      });
      if (duplicateKey) return;
      previousGroups.forEach((group) => {
        group.forEach((node) => {
          if (node.nodeType === Node.ELEMENT_NODE) this.disposeTree(node);
          node.parentNode?.removeChild(node);
        });
      });
      previousUnkeyedNodes.forEach((node) => {
        if (node.nodeType === Node.ELEMENT_NODE) this.disposeTree(node);
        node.parentNode?.removeChild(node);
      });
      let insertionPoint = el.nextSibling;
      orderedNodes.forEach((node) => {
        if (node !== insertionPoint) {
          el.parentNode.insertBefore(node, insertionPoint);
        }
        insertionPoint = node.nextSibling;
      });
      if (keyExpression) {
        el._litewireForNodes = nextGroups;
      } else {
        el._litewireForNodes = orderedNodes;
      }
      if (orderedNodes.length) {
        this.scan(el.parentNode);
        this.loadComponents(el.parentNode);
      }
      if (keyExpression) {
        refreshBindings(orderedNodes);
      }
    } finally {
      el._litewireForUpdating = !1;
    }
  }
  renderState(root) {
    if (!root) return;
    const textElements = [
      ...(root.matches?.("[lw\\:text]") ? [root] : []),
      ...(root.querySelectorAll ? root.querySelectorAll("[lw\\:text]") : []),
    ];
    const showElements = [
      ...(root.matches?.("[lw\\:show]") ? [root] : []),
      ...(root.querySelectorAll ? root.querySelectorAll("[lw\\:show]") : []),
    ];
    const classElements = [
      ...(root.matches?.("[lw\\:class]") ? [root] : []),
      ...(root.querySelectorAll ? root.querySelectorAll("[lw\\:class]") : []),
    ];
    const bindingElements = [
      ...(root.matches?.("[lw\\:bind]") ? [root] : []),
      ...(root.querySelectorAll ? root.querySelectorAll("[lw\\:bind]") : []),
    ];
    const htmlElements = [
      ...(root.matches?.("[lw\\:html]") ? [root] : []),
      ...(root.querySelectorAll ? root.querySelectorAll("[lw\\:html]") : []),
    ];
    const forElements = [
      ...(root.matches?.("template[lw\\:for]") ? [root] : []),
      ...(root.querySelectorAll
        ? root.querySelectorAll("template[lw\\:for]")
        : []),
    ];
    const ifElements = [
      ...(root.matches?.("template[lw\\:if]") ? [root] : []),
      ...(root.querySelectorAll
        ? root.querySelectorAll("template[lw\\:if]")
        : []),
    ];
    ifElements.forEach((el) => {
      if (this.getStateRoot(el) === root) this.updateIf(el);
    });
    forElements.forEach((el) => {
      if (this.getStateRoot(el) === root) {
        this.updateFor(el);
      }
    });
    textElements.forEach((el) => {
      if (this.getStateRoot(el) !== root) {
        return;
      }
      this.updateText(el);
    });
    showElements.forEach((el) => {
      if (this.getStateRoot(el) !== root) {
        return;
      }
      this.updateShow(el);
    });
    classElements.forEach((el) => {
      if (this.getStateRoot(el) !== root) {
        return;
      }
      this.updateClass(el);
    });
    bindingElements.forEach((el) => {
      if (this.getStateRoot(el) === root) this.updateBindings(el);
    });
    htmlElements.forEach((el) => {
      if (this.getStateRoot(el) === root) this.updateHtml(el);
    });
    root.dispatchEvent(
      new CustomEvent("litewire:render", {
        bubbles: !0,
        detail: { state: root._litewireState },
      }),
    );
  }
  bindModel(el) {
    if (el._litewireModelBound) return;
    el._litewireModelBound = !0;
    const model =
      el.getAttribute("lw:model") ||
      el.getAttribute("lw:model.live") ||
      el.getAttribute("lw:model.change") ||
      el.getAttribute("lw:model.blur");
    if (!model) return;
    let event = "input";
    if (el.hasAttribute("lw:model.change")) {
      event = "change";
    }
    if (el.hasAttribute("lw:model.blur")) {
      event = "blur";
    }
    el.addEventListener(event, () => {
      if (el.type === "radio" && !el.checked) {
        return;
      }
      const value = this.getModelValue(el);
      if (model.startsWith("#") || model.startsWith(".")) {
        this.updateModelTarget(model, value);
        return;
      }
      const stateRoot = this.getStateRoot(el);
      if (stateRoot) {
        stateRoot._litewireState[model] = value;
        return;
      }
      this.setModel(model, value);
    });
    if (el.type === "radio" && !el.checked) {
      return;
    }
    const initialValue = this.getModelValue(el);
    if (model.startsWith("#") || model.startsWith(".")) {
      this.updateModelTarget(model, initialValue);
      return;
    }
    const stateRoot = this.getStateRoot(el);
    if (stateRoot) {
      if (
        !Object.prototype.hasOwnProperty.call(stateRoot._litewireState, model)
      ) {
        stateRoot._litewireState[model] = initialValue;
      }
      return;
    }
    this.setModel(model, initialValue);
  }
  getModelValue(el) {
    if (el.type === "checkbox") {
      return el.checked;
    }
    if (el.type === "radio") {
      return el.checked ? el.value : null;
    }
    return el.value ?? "";
  }
  updateModelTarget(selector, value) {
    const targets = document.querySelectorAll(selector);
    targets.forEach((target) => {
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        if (target.type === "checkbox") {
          target.checked = Boolean(value);
        } else {
          target.value = value ?? "";
        }
      } else {
        target.textContent = value ?? "";
      }
      target.dispatchEvent(
        new CustomEvent("litewire:model", { bubbles: !0, detail: { value } }),
      );
    });
  }
  setModel(name, value) {
    this.models[name] = value;
    this.updateModelText(name, value);
    this.renderGlobalBindings();
    document.dispatchEvent(
      new CustomEvent("litewire:model", {
        bubbles: !0,
        detail: { name, value },
      }),
    );
  }
  renderGlobalBindings() {
    document.querySelectorAll("[lw\\:text]").forEach((el) => {
      if (!this.getStateRoot(el)) this.updateText(el);
    });
    document.querySelectorAll("[lw\\:show]").forEach((el) => {
      if (!this.getStateRoot(el)) this.updateShow(el);
    });
    document.querySelectorAll("[lw\\:class]").forEach((el) => {
      if (!this.getStateRoot(el)) {
        this.updateClass(el);
      }
    });
    document.querySelectorAll("template[lw\\:for]").forEach((el) => {
      if (!this.getStateRoot(el)) {
        this.updateFor(el);
      }
    });
    document.querySelectorAll("template[lw\\:if]").forEach((el) => {
      if (!this.getStateRoot(el)) this.updateIf(el);
    });
    document.querySelectorAll("[lw\\:bind]").forEach((el) => {
      if (!this.getStateRoot(el)) this.updateBindings(el);
    });
    document.querySelectorAll("[lw\\:html]").forEach((el) => {
      if (!this.getStateRoot(el)) this.updateHtml(el);
    });
  }
  getModel(name) {
    return this.models[name];
  }
  updateModelText(name, value) {
    const elements = document.querySelectorAll(
      `[lw\\:text="${CSS.escape(name)}"]`,
    );
    elements.forEach((el) => {
      el.textContent = value ?? "";
    });
  }
  getIndicators(el) {
    const indicatorAttr = el.getAttribute("lw-indicator");
    if (!indicatorAttr) {
      return Array.from(el.querySelectorAll(".litewire-indicator"));
    }
    return Array.from(document.querySelectorAll(indicatorAttr));
  }
  async executeRequest(el, isPopState = !1, submitter = null) {
    const method =
      ["post", "put", "patch", "delete", "get"].find((m) =>
        el.hasAttribute(`lw-${m}`),
      ) || "get";
    const path = el.getAttribute(`lw-${method}`);
    if (!path) return;
    const cleanPath = path.replace(/^\/+/, "");
    let url = el._litewireRequestUrl || `${this.baseUrl}/${cleanPath}`;
    const options = {
      method: method.toUpperCase(),
      headers: { ...this.requestDefaults.headers },
      credentials: el.getAttribute("lw-credentials") ||
        this.requestDefaults.credentials ||
        "same-origin",
    };
    const customHeaders = el.getAttribute("lw-headers");
    if (customHeaders) {
      try {
        Object.entries(JSON.parse(customHeaders)).forEach(([name, value]) => {
          options.headers[name] = String(value);
        });
      } catch (err) {
        console.error("[Litewire Error] lw-headers must contain valid JSON:", err);
      }
    }
    const csrfToken = document
      .querySelector('meta[name="csrf-token"]')
      ?.getAttribute("content");
    if (csrfToken) {
      options.headers["X-CSRF-TOKEN"] = csrfToken;
    }
    if (method === "get") {
      const form = el.tagName === "FORM" ? el : el.closest("form");
      let params = new URLSearchParams();
      if (form) {
        params = new URLSearchParams(new FormData(form));
      } else if (el.name && el.value !== undefined) {
        params.append(el.name, el.value);
      }
      const queryString = params.toString();
      if (queryString) {
        url += (url.includes("?") ? "&" : "?") + queryString;
      }
    } else {
      const form = el.tagName === "FORM" ? el : el.closest("form");
      if (el.hasAttribute("lw-json")) {
        const expression = el.getAttribute("lw-json");
        let payload;
        if (expression) {
          payload = this.evaluateExpression(expression, el);
        } else if (form) {
          payload = Object.fromEntries(new FormData(form).entries());
        }
        options.body = JSON.stringify(payload ?? {});
        options.headers["Content-Type"] =
          options.headers["Content-Type"] || "application/json";
      } else if (form) {
        options.body = new FormData(form);
      }
    }
    const concurrency =
      el.getAttribute("lw-concurrency") ||
      (el._litewirePollTimer ? "cancel" : this.requestDefaults.concurrency);
    const activeRequests = this.controllers.get(el);
    if (concurrency === "cancel" && activeRequests?.size) return;
    if (concurrency === "replace" && activeRequests?.size) {
      activeRequests.forEach((controller) =>
        controller.abort("litewire:replace"),
      );
    }

    let indicators = [];
    let requestController = null;
    let timeoutId = null;
    let timedOut = false;
    let requestTimeout = 0;
    let loadingButton = null;
    let globalLoadingStarted = false;
    try {
      this.setGlobalLoading(true);
      globalLoadingStarted = true;
      loadingButton = this.startButtonLoading(submitter);
      indicators = this.getIndicators(el);
      el.classList.add(this.loadingClass);
      indicators.forEach((ind) => {
        ind.classList.add(this.loadingClass);
      });
      el.dispatchEvent(
        new CustomEvent("litewire:beforeRequest", {
          bubbles: !0,
          detail: { method, url, options },
        }),
      );
      const controller = new AbortController();
      requestController = controller;
      this.getActiveRequests(el).add(controller);
      this.requestIndicators.set(controller, indicators);
      options.signal = controller.signal;
      const timeoutValue = el.hasAttribute("lw-timeout")
        ? Number(el.getAttribute("lw-timeout"))
        : Number(this.requestDefaults.timeout) || 0;
      requestTimeout = timeoutValue;
      if (timeoutValue > 0) {
        timeoutId = setTimeout(() => {
          timedOut = true;
          controller.abort("litewire:timeout");
        }, timeoutValue);
      }
      const retryCount = el.hasAttribute("lw-retries")
        ? Math.max(0, Number(el.getAttribute("lw-retries")) || 0)
        : Math.max(0, Number(this.requestDefaults.retries) || 0);
      const retryDelay = el.hasAttribute("lw-retry-delay")
        ? Math.max(0, Number(el.getAttribute("lw-retry-delay")) || 0)
        : Math.max(0, Number(this.requestDefaults.retryDelay) || 250);
      let response;
      let attempts = 0;
      while (!response) {
        try {
          response = await fetch(url, options);
          if (
            !response.ok &&
            attempts < retryCount &&
            [408, 429, 500, 502, 503, 504].includes(response.status)
          ) {
            response = null;
            attempts++;
            await this.waitForRetry(retryDelay * attempts, controller.signal);
          }
        } catch (err) {
          if (controller.signal.aborted || attempts >= retryCount) throw err;
          attempts++;
          await this.waitForRetry(retryDelay * attempts, controller.signal);
        }
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const html = await response.text();
      const targetSelector = el.getAttribute("lw-target") || "";
      const historyTarget = targetSelector
        ? document.querySelector(targetSelector)
        : el;
      const pushAttr = el.getAttribute("lw-push-url");
      if (pushAttr && pushAttr !== "false" && historyTarget &&
          !targetSelector && !historyTarget.id) {
        let generatedId = `litewire-history-${Date.now()}`;
        while (document.getElementById(generatedId)) {
          generatedId += "-1";
        }
        historyTarget.id = generatedId;
      }
      const previousHtml = historyTarget
        ? (el.getAttribute("lw-swap") || "innerHTML") === "outerHTML"
          ? historyTarget.outerHTML
          : historyTarget.innerHTML
        : "";
      const previousOuterHtml = historyTarget?.outerHTML || "";
      const swapType = el.getAttribute("lw-swap") || "innerHTML";
      const target = this.swapHTML(el, html);
      if (!isPopState) {
        this.handleHistoryPush(
          el,
          url,
          target,
          previousHtml,
          swapType,
          historyTarget,
          previousOuterHtml,
        );
      }
      el.dispatchEvent(
        new CustomEvent("litewire:afterRequest", {
          bubbles: !0,
          detail: { method, url, status: response.status, response },
        }),
      );
    } catch (err) {
      if (timedOut) {
        el.dispatchEvent(
          new CustomEvent("litewire:timeout", {
            bubbles: true,
            detail: { method, url, timeout: requestTimeout, error: err },
          }),
        );
      } else if (requestController?.signal.aborted) {
        el.dispatchEvent(
          new CustomEvent("litewire:abort", {
            bubbles: true,
            detail: {
              method,
              url,
              reason: requestController.signal.reason,
            },
          }),
        );
        return;
      }
      console.error(
        `[Litewire Error] ${method.toUpperCase()} ${url} failed:`,
        err,
      );
      el.dispatchEvent(
        new CustomEvent("litewire:error", {
          bubbles: !0,
          detail: { error: err },
        }),
      );
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (requestController) {
        this.clearRequest(el, requestController);
        this.requestIndicators.delete(requestController);
      }
      const activeIndicators = new Set(
        Array.from(this.requestIndicators.values()).flat(),
      );
      if (
        !this.controllers.get(el)?.size &&
        !activeIndicators.has(el)
      ) {
        el.classList.remove(this.loadingClass);
      }
      indicators.forEach((ind) => {
        if (!activeIndicators.has(ind)) ind.classList.remove(this.loadingClass);
      });
      this.finishButtonLoading(loadingButton);
      if (globalLoadingStarted) this.setGlobalLoading(false);
    }
  }
  swapHTML(el, html) {
    const targetSelector = el.getAttribute("lw-target");
    const target = targetSelector ? document.querySelector(targetSelector) : el;
    const swapType = el.getAttribute("lw-swap") || "innerHTML";
    if (!target) return target;
    const template = document.createElement("template");
    template.innerHTML = html;
    const oobNodes = Array.from(
      template.content.querySelectorAll("[lw-swap-oob]"),
    );
    const historySwaps = [];
    const swapAndRecord = (swapTarget, selector, swapType, markup) => {
      const before = swapTarget?.outerHTML ?? null;
      const result = swapTarget
        ? this.swapTarget(swapTarget, markup, swapType, selector)
        : null;
      const afterTarget = result ||
        (selector ? document.querySelector(selector) : null);
      historySwaps.push({
        targetSelector: selector,
        before,
        after: afterTarget?.outerHTML ?? null,
      });
      return result;
    };
    oobNodes.forEach((node) => {
      const specification = node.getAttribute("lw-swap-oob") || "true";
      const separator = specification.indexOf(":");
      const oobSwap = separator >= 0
        ? specification.slice(0, separator).trim()
        : "outerHTML";
      const targetSpec = separator >= 0
        ? specification.slice(separator + 1).trim()
        : specification.trim();
      const selector = !targetSpec || targetSpec === "true"
        ? node.id
          ? `#${CSS.escape(node.id)}`
          : null
        : targetSpec;
      if (!selector) {
        console.error("[Litewire Error] OOB swap needs an element id or target selector.");
        node.remove();
        return;
      }
      let oobTarget;
      try {
        oobTarget = document.querySelector(selector);
      } catch (err) {
        console.error(`[Litewire Error] Invalid OOB target "${selector}":`, err);
      }
      if (!oobTarget) {
        el.dispatchEvent(
          new CustomEvent("litewire:oobError", {
            bubbles: true,
            detail: { selector, node },
          }),
        );
        node.remove();
        return;
      }
      node.removeAttribute("lw-swap-oob");
      const markup = oobSwap === "innerHTML" ? node.innerHTML : node.outerHTML;
      swapAndRecord(oobTarget, selector, oobSwap, markup);
      node.remove();
    });

    const select = el.getAttribute("lw-select");
    let responseHtml = template.innerHTML;
    if (select) {
      try {
        const selected = template.content.querySelectorAll(select);
        responseHtml = Array.from(selected, (node) => node.outerHTML).join("");
      } catch (err) {
        console.error(`[Litewire Error] Invalid lw-select selector "${select}":`, err);
        el._litewireLastSwaps = historySwaps;
        return target;
      }
    }
    const mainSelector = targetSelector ||
      (target.id ? `#${CSS.escape(target.id)}` : "");
    const swappedTarget = swapAndRecord(
      target,
      mainSelector,
      swapType,
      responseHtml,
    );
    el._litewireLastSwaps = historySwaps;
    return swappedTarget;
  }
  swapTarget(target, html, swapType = "innerHTML", targetSelector = "") {
    const update = (root) => {
      if (root) {
        this.process(root);
      }
    };
    if (swapType === "none") return target;
    if (swapType === "delete") {
      this.disposeTree(target);
      target.remove();
      return null;
    }
    if (swapType === "textContent") {
      Array.from(target.children).forEach((child) => this.disposeTree(child));
      target.textContent = html;
      return target;
    }
    if (swapType === "outerHTML") {
      const parent = target.parentElement;
      this.disposeTree(target);
      target.outerHTML = html;
      update(parent);
      return targetSelector ? document.querySelector(targetSelector) : null;
    }
    if (swapType === "beforebegin" || swapType === "afterend") {
      target.insertAdjacentHTML(swapType, html);
      update(target.parentElement);
      return target;
    }
    if (swapType === "prepend" || swapType === "afterbegin") {
      target.insertAdjacentHTML("afterbegin", html);
      update(target);
      return target;
    }
    if (swapType === "append" || swapType === "beforeend") {
      target.insertAdjacentHTML("beforeend", html);
      update(target);
      return target;
    }
    if (swapType !== "innerHTML") {
      console.error(`[Litewire Error] Unsupported lw-swap value "${swapType}".`);
      return target;
    }
    Array.from(target.children).forEach((child) => this.disposeTree(child));
    target.innerHTML = html;
    update(target);
    return target;
  }
  handleHistoryPush(
    el,
    requestUrl,
    target,
    previousHtml,
    swapType,
    historyTarget,
    previousOuterHtml,
  ) {
    const pushAttr = el.getAttribute("lw-push-url");
    if (!pushAttr || pushAttr === "false") {
      return;
    }
    const newUrl = pushAttr === "true" ? requestUrl : pushAttr;
    const targetSelector =
      el.getAttribute("lw-target") ||
      (historyTarget?.id ? `#${CSS.escape(historyTarget.id)}` : "");
    let resolvedUrl;
    try {
      resolvedUrl = new URL(newUrl, window.location.href);
    } catch (err) {
      el.dispatchEvent(
        new CustomEvent("litewire:historyError", {
          bubbles: true,
          detail: { error: err, url: newUrl },
        }),
      );
      return;
    }
    if (resolvedUrl.origin !== window.location.origin) {
      el.dispatchEvent(
        new CustomEvent("litewire:historyError", {
          bubbles: true,
          detail: { error: new Error("History URLs must be same-origin"), url: newUrl },
        }),
      );
      return;
    }
    const currentTarget = target ||
      (historyTarget?.id ? document.getElementById(historyTarget.id) : null);
    const currentHtml = currentTarget
      ? swapType === "outerHTML"
        ? currentTarget.outerHTML
        : currentTarget.innerHTML
      : "";
    const currentOuterHtml = currentTarget?.outerHTML || "";
    const requestSwaps = el._litewireLastSwaps || [];
    const previousLitewireState = {
      litewireUrl: window.location.href,
      targetSelector,
      swapType,
      html: previousHtml,
      historySnapshot: swapType === "outerHTML" ? previousHtml : previousOuterHtml,
      swaps: requestSwaps.map((swap) => ({
        targetSelector: swap.targetSelector,
        html: swap.before,
      })),
      scrollX: window.scrollX,
      scrollY: window.scrollY,
    };
    const existing = history.state && typeof history.state === "object"
      ? history.state
      : {};
    if (!existing.litewire) {
      history.replaceState(
        { ...existing, litewire: previousLitewireState },
        "",
        window.location.href,
      );
    }
    const nextState = {
      litewireUrl: resolvedUrl.href,
      targetSelector,
      swapType,
      html: currentHtml,
      historySnapshot: currentOuterHtml,
      swaps: requestSwaps.map((swap) => ({
        targetSelector: swap.targetSelector,
        html: swap.after,
      })),
      scrollX: window.scrollX,
      scrollY: window.scrollY,
    };
    history.pushState(
      { ...(history.state || {}), litewire: nextState },
      "",
      resolvedUrl.href,
    );
  }
  listenToHistory() {
    this.listen(window, "popstate", (e) => {
      if (!e.state) return;
      const state = e.state.litewire || e.state;
      const {
        targetSelector,
        html,
        historySnapshot,
        swaps,
        litewireUrl,
        swapType = "innerHTML",
        scrollX = 0,
        scrollY = 0,
      } = state;
      if (Array.isArray(swaps)) {
        swaps.forEach((swap) => {
          if (!swap.targetSelector) return;
          let target;
          try {
            target = document.querySelector(swap.targetSelector);
          } catch (err) {
            console.error(
              `[Litewire Error] Invalid history target "${swap.targetSelector}":`,
              err,
            );
            return;
          }
          if (swap.html === null) {
            if (target) {
              this.disposeTree(target);
              target.remove();
            }
          } else if (target) {
            this.swapTarget(
              target,
              swap.html,
              "outerHTML",
              swap.targetSelector,
            );
          }
        });
        window.scrollTo(scrollX, scrollY);
        return;
      }
      if (targetSelector && (historySnapshot !== undefined || html !== undefined)) {
        const target = document.querySelector(targetSelector);
        if (target) {
          if (historySnapshot !== undefined) {
            this.swapTarget(target, historySnapshot, "outerHTML", targetSelector);
          } else {
            this.swapTarget(
              target,
              html,
              swapType === "outerHTML" ? "outerHTML" : "innerHTML",
              targetSelector,
            );
          }
          window.scrollTo(scrollX, scrollY);
          return;
        }
      }
      const fallbackEl = document.createElement("div");
      fallbackEl.setAttribute("lw-get", "/");
      fallbackEl._litewireRequestUrl = litewireUrl || window.location.href;
      if (targetSelector) {
        fallbackEl.setAttribute("lw-target", targetSelector);
      }
      if (swapType) {
        fallbackEl.setAttribute("lw-swap", swapType);
      }
      this.executeRequest(fallbackEl, !0);
    });
  }
  observe() {
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        mutation.removedNodes.forEach((node) => {
          if (
            node.nodeType === Node.ELEMENT_NODE &&
            !node.isConnected
          ) {
            this.disposeTree(node);
          }
        });
        mutation.addedNodes.forEach((node) => {
          if (node.nodeType === Node.ELEMENT_NODE) {
            this.scan(node);
            this.loadComponents(node);
          }
        });
      }
    });
    this.observer = observer;
    observer.observe(document.body, { childList: !0, subtree: !0 });
  }
}
if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      if (!window.litewire) {
        window.litewire = new Litewire();
      }
    });
  } else {
    if (!window.litewire) {
      window.litewire = new Litewire();
    }
  }
}
Litewire.version = "1.1.0";
Litewire.VERSION = Litewire.version;
export { Litewire };
export default Litewire;
