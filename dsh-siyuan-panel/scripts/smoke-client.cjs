// Smoke test for the client half: load the bundle, run apply() against a
// stubbed browser + cordis context, render the registered components, and
// exercise the persistent host lifecycle plus the @-document bridge end to
// end (message -> queue -> switch to the conversation -> composer bridge ->
// inputActions.insertText).
//
// Why this exists: the Web boot gate fails the whole page when any client entry
// does not activate, so a ReferenceError thrown inside apply() does not degrade
// to "missing panel" — it makes the app unopenable. This runs in a second and
// catches exactly that class of mistake.
//
// It also guards the panel's core requirement: the SiYuan iframe lives in the
// persistent `shell.overlay` host, not in the `main` cell, so deselecting the
// notes panel must not unmount/reload it.
//
//   node scripts/smoke-client.cjs
//
const fs = require("fs");
const path = require("path");

const clientPath = path.join(__dirname, "..", "client.js");
const src = fs.readFileSync(clientPath, "utf8");
const problems = [];
const logged = [];
const origError = console.error;
console.error = (...args) => {
	logged.push(args.map(String).join(" "));
	origError(...args);
};

// Keep the test synchronous: the components schedule their notice/retry timers
// with these globals, but the smoke run only needs the synchronous first pass.
global.setTimeout = () => 0;
global.clearTimeout = () => {};
global.setInterval = () => 0;
global.clearInterval = () => {};

let registration = null;
const listeners = [];
const fakeFrameWindow = { name: "siyuan-at-ai-frame" };
global.window = {
	__ModuleLoader__: {
		load(reg) {
			if (registration) throw new Error("duplicate factory registration for " + reg.id);
			registration = reg;
		},
	},
	addEventListener: (t, fn) => listeners.push([t, fn]),
	removeEventListener: (t, fn) => {
		const i = listeners.findIndex(([et, efn]) => et === t && efn === fn);
		if (i >= 0) listeners.splice(i, 1);
	},
};
global.location = { hostname: "127.0.0.1" };
global.document = {
	createElement: () => ({ style: {}, remove() {}, id: "", textContent: "" }),
	head: { appendChild() {} },
	getElementById: () => null,
	addEventListener() {},
	removeEventListener() {},
	querySelector: () => null,
	querySelectorAll: () => [],
	activeElement: null,
};
global.navigator = { clipboard: { writeText: () => Promise.resolve() } };
const kernelProbes = [];
global.fetch = async (url) => {
	kernelProbes.push(String(url));
	return { json: async () => ({ code: 0 }) };
};

// ── a deliberately small React renderer ──────────────────────────────────────
// It keeps hook state across renders, attaches callback refs before running
// effects (the placeholder measures its element in a layout effect), and keeps
// effect cleanups so a component can be unmounted/simulated as a panel switch.
// Effects run every render (deps are not modelled); that is fine for this test.
const runtimes = new Map();
let activeHooks = null;
let pendingEffects = null;
let hookCursor = 0;

function walk(node, visit) {
	if (!node) return;
	if (Array.isArray(node)) {
		for (const item of node) walk(item, visit);
		return;
	}
	if (typeof node !== "object") return;
	if (node.type || node.props) visit(node);
	if (Array.isArray(node.kids)) for (const kid of node.kids) walk(kid, visit);
}

function runCleanups(runtime) {
	const list = runtime.cleanups;
	runtime.cleanups = [];
	for (const cleanup of list) {
		try {
			cleanup();
		} catch (error) {
			problems.push("effect cleanup threw: " + (error && error.stack ? error.stack : error));
		}
	}
}

const fakeBox = { left: 250, top: 40, width: 800, height: 600 };
function fakeElement(node) {
	const el = {
		inert: false,
		getBoundingClientRect: () => ({ ...fakeBox, right: fakeBox.left + fakeBox.width, bottom: fakeBox.top + fakeBox.height }),
		blur() {},
	};
	if (node.type === "iframe") el.contentWindow = fakeFrameWindow;
	return el;
}

function renderComponent(name, component, props) {
	let runtime = runtimes.get(name);
	if (!runtime) {
		runtime = { hooks: [], cleanups: [] };
		runtimes.set(name, runtime);
	} else {
		runCleanups(runtime);
	}
	activeHooks = runtime.hooks;
	pendingEffects = [];
	hookCursor = 0;
	let tree;
	try {
		tree = component(props);
	} catch (error) {
		problems.push("component " + name + " threw: " + (error && error.stack ? error.stack : error));
		activeHooks = null;
		pendingEffects = null;
		return null;
	}
	walk(tree, (node) => {
		const ref = node.props && node.props.ref;
		try {
			if (typeof ref === "function") {
				ref(fakeElement(node));
			} else if (ref && typeof ref === "object" && "current" in ref) {
				ref.current = fakeElement(node);
			}
		} catch (error) {
			problems.push("ref in " + name + " threw: " + error.message);
		}
	});
	const effects = pendingEffects;
	activeHooks = null;
	pendingEffects = null;
	for (const effect of effects) {
		try {
			const cleanup = effect();
			if (typeof cleanup === "function") runtime.cleanups.push(cleanup);
		} catch (error) {
			problems.push("effect in " + name + " threw: " + (error && error.stack ? error.stack : error));
		}
	}
	return tree;
}

function unmountComponent(name) {
	const runtime = runtimes.get(name);
	if (!runtime) return;
	runCleanups(runtime);
	runtimes.delete(name);
}

const React = {
	createElement: (type, props, ...kids) => ({ type, props: props || {}, kids }),
	// The panel starts as "checking"; present it as healthy so the iframe is
	// rendered and its callback ref can be captured.
	useState: (v) => {
		const store = activeHooks || (activeHooks = []);
		const i = hookCursor++;
		if (!(i in store)) {
			let value = typeof v === "function" ? v() : v;
			if (value === "checking") value = "up";
			store[i] = value;
		}
		return [store[i], (next) => { store[i] = typeof next === "function" ? next(store[i]) : next; }];
	},
	useEffect: (fn) => {
		pendingEffects.push(fn);
	},
	useLayoutEffect: (fn) => {
		pendingEffects.push(fn);
	},
	useRef: (v) => {
		const store = activeHooks || (activeHooks = []);
		const i = hookCursor++;
		if (!(i in store)) store[i] = { current: v };
		return store[i];
	},
	useCallback: (fn) => fn,
	useMemo: (fn) => fn(),
	useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
};

new Function("window", "document", "location", "navigator", "fetch", src)(
	window,
	document,
	location,
	navigator,
	fetch,
);
if (!registration) throw new Error("client.js did not register a factory");
console.log("factory id:", registration.id);

const mod = registration.factory((name) => {
	if (name === "react") return React;
	throw new Error("unexpected require: " + name);
});
if (typeof mod.apply !== "function") problems.push("module does not export apply()");

const calls = [];
const registered = [];
const layoutCalls = [];
const slots = {
	inject(key, cb) {
		calls.push("inject:" + key);
		const disposer = cb();
		return () => {
			if (typeof disposer === "function") disposer();
		};
	},
	register(options, component) {
		calls.push("register:" + options.name);
		if (typeof component !== "function") problems.push("component for " + options.name + " is not a function");
		registered.push({ options, component });
		return () => {};
	},
};
const locale = {
	register: (ns) => {
		calls.push("locale.register:" + ns);
		return () => {};
	},
	bind: () => (key) => key,
};
const layout = {
	selectPanel: (panelId) => layoutCalls.push(panelId),
};
const surface = {
	get: (k) => (k === "slots" ? slots : k === "locale" ? locale : k === "layout" ? layout : undefined),
	effect(fn) {
		fn();
		return () => {};
	},
};
// A client context throws when a plugin reads a property it does not inject
// ("cannot get property \"config\" without inject"), so the stub does the same:
// a stray ctx.config must fail here instead of reaching the browser.
const ctx = new Proxy(surface, {
	get(target, prop) {
		if (prop in target) return target[prop];
		throw new Error('cannot get property "' + String(prop) + '" without inject');
	},
});

// What the host hands the client half: the entry config, keyed exactly like the
// host's Config schema.
const entryConfig = {
	kernelUrl: "http://127.0.0.1:6806",
	remoteKernelUrl: "",
	kernelUiPath: "stage/build/desktop/",
};

mod.apply(ctx, entryConfig);
if (logged.length) problems.push("apply() reported an error: " + logged.join(" | "));

const names = registered.map((r) => r.options.name).sort();
for (const want of ["main", "shell.overlay", "sidebar.panellist", "conversation.composer.dock"]) {
	if (!names.includes(want)) problems.push("slot not registered: " + want);
}
const panellist = registered.find((r) => r.options.name === "sidebar.panellist");
const pane = registered.find((r) => r.options.name === "main");
const host = registered.find((r) => r.options.name === "shell.overlay");
const bridge = registered.find((r) => r.options.name === "conversation.composer.dock");
if (panellist && !panellist.options.id) problems.push("sidebar.panellist needs an id");
if (pane && !pane.options.key) problems.push("main needs a key");
if (host && !host.options.id) problems.push("shell.overlay needs an id");
if (host && !(host.options.order < 0)) problems.push("shell.overlay host should sort below host overlays (order < 0)");
if (panellist && pane && panellist.options.id !== pane.options.key) {
	problems.push("panellist id and main key must match (selection is keyed by them)");
}
for (const [label, reg] of [["main", pane], ["shell.overlay", host]]) {
	if (reg && typeof reg.options.inject === "function") {
		const injected = reg.options.inject();
		if (!injected.config || injected.config.kernelBase !== entryConfig.kernelUrl) {
			problems.push(label + " did not receive the entry kernelUrl: " + JSON.stringify(injected));
		}
		if (injected.uiPath !== entryConfig.kernelUiPath) {
			problems.push(label + " did not receive the entry kernelUiPath: " + String(injected.uiPath));
		}
	}
}

const paneProps = pane && typeof pane.options.inject === "function" ? pane.options.inject() : {};
const hostProps = host && typeof host.options.inject === "function" ? host.options.inject() : {};

function findNode(tree, predicate) {
	let found = null;
	walk(tree, (node) => {
		if (!found && predicate(node)) found = node;
	});
	return found;
}

try {
	const glyphProps = {
		...(panellist && typeof panellist.options.inject === "function" ? panellist.options.inject() : {}),
		size: 18,
		active: true,
	};
	const glyph = panellist && renderComponent("glyph", panellist.component, glyphProps);
	if (!glyph || !glyph.type) problems.push("component sidebar.panellist rendered nothing");

	// The persistent host is mounted from the root overlay list before the notes
	// panel is selected: it must exist, stay hidden, and not load SiYuan yet.
	let layer = host && renderComponent("layer", host.component, hostProps);
	if (!layer || !layer.type) problems.push("component shell.overlay rendered nothing");
	if (layer && String(layer.props.className || "").includes("syp-layer--visible")) {
		problems.push("shell.overlay host was visible before the notes panel was selected");
	}
	if (layer && findNode(layer, (node) => node.type === "iframe")) {
		problems.push("shell.overlay host loaded the iframe before the notes panel was selected");
	}
	if (kernelProbes.length !== 0) {
		problems.push("hidden shell.overlay host probed the kernel before the notes panel was selected");
	}

	// Selecting notes mounts the main cell: it is only a measured placeholder.
	const placeholder = pane && renderComponent("placeholder", pane.component, paneProps);
	if (!placeholder || placeholder.type !== "div") {
		problems.push("component main rendered no placeholder");
	}
	if (placeholder && !String(placeholder.props.className || "").includes("syp-placeholder")) {
		problems.push("main placeholder is missing its class");
	}
	if (placeholder && findNode(placeholder, (node) => node.type === "iframe")) {
		problems.push("main placeholder must not render the iframe itself");
	}

	// Re-render the host after activation: it must be visible, cover the
	// placeholder's box, and contain the lazily-created iframe.
	layer = host && renderComponent("layer", host.component, hostProps);
	if (layer && !String(layer.props.className || "").includes("syp-layer--visible")) {
		problems.push("shell.overlay host did not become visible after selecting notes");
	}
	const box = (layer && layer.props.style) || {};
	if (box.left !== "254px" || box.top !== "40px" || box.width !== "792px" || box.height !== "600px") {
		problems.push("shell.overlay host did not follow the placeholder box: " + JSON.stringify(box));
	}
	if (kernelProbes.length === 0) {
		problems.push("showing the notes panel did not probe the kernel immediately");
	}
	let iframeNode = layer && findNode(layer, (node) => node.type === "iframe");
	if (!iframeNode) {
		problems.push("healthy persistent host did not render an iframe after selection");
	} else {
		const src = String(iframeNode.props.src || "");
		if (!src.startsWith(entryConfig.kernelUrl + "/" + entryConfig.kernelUiPath)) {
			problems.push("iframe did not load the configured SiYuan UI: " + src);
		}
		if (!src.includes("r=")) problems.push("iframe src is missing its cache-busting query");
		if (typeof iframeNode.props.ref !== "function") problems.push("iframe is missing its callback ref");
		const initialSrc = src;

		// Deselecting notes unmounts the main cell only; the host hides but the
		// iframe must remain mounted with the exact same src (no reload).
		unmountComponent("placeholder");
		const hidden = host && renderComponent("layer", host.component, hostProps);
		if (hidden && String(hidden.props.className || "").includes("syp-layer--visible")) {
			problems.push("shell.overlay host stayed visible after deselecting notes");
		}
		const hiddenFrame = hidden && findNode(hidden, (node) => node.type === "iframe");
		if (!hiddenFrame) {
			problems.push("deselecting notes unmounted the iframe (it must stay alive)");
		} else if (hiddenFrame.props.src !== initialSrc) {
			problems.push("hidden iframe src changed (it would reload on reselect)");
		}
		if (hidden && hidden.props["aria-hidden"] !== "true") {
			problems.push("hidden host is still exposed to assistive technology");
		}
		const probesWhileHidden = kernelProbes.length;

		// Selecting notes again remounts a fresh placeholder; the host shows the
		// same iframe again without changing src, and probes the kernel now.
		renderComponent("placeholder", pane.component, paneProps);
		const shown = host && renderComponent("layer", host.component, hostProps);
		if (shown && !String(shown.props.className || "").includes("syp-layer--visible")) {
			problems.push("shell.overlay host did not become visible again after reselecting notes");
		}
		const shownFrame = shown && findNode(shown, (node) => node.type === "iframe");
		if (!shownFrame || shownFrame.props.src !== initialSrc) {
			problems.push("iframe was recreated/reloaded when the panel was reselected");
		}
		if (kernelProbes.length <= probesWhileHidden) {
			problems.push("reselecting the notes panel did not probe the kernel immediately");
		}
	}
} catch (error) {
	problems.push("component rendering threw: " + (error && error.stack ? error.stack : error));
}

// ── @-doc bridge: message -> queue -> layout.selectPanel(null) -> inputActions
const messageListeners = listeners.filter(([t]) => t === "message").map(([, fn]) => fn);
if (!messageListeners.length) problems.push("message listener was not registered");
const inserted = [];
const fakeActions = {
	captureInsertion: () => ({ revision: 1, selection: 0 }),
	insertText: (text, span) => {
		inserted.push({ text, span });
		return true;
	},
};

function fireAt(payload, options = {}) {
	for (const fn of messageListeners) {
		try {
			fn({
				data: payload,
				origin: options.origin || "http://127.0.0.1:6806",
				source: "source" in options ? options.source : fakeFrameWindow,
			});
		} catch (error) {
			problems.push("message listener threw: " + error.message);
		}
	}
}

fireAt({ type: "other" });
const layoutBefore = layoutCalls.length;

// Wrong origin and wrong source are ignored.
fireAt(
	{ type: "siyuan-at-ai", kind: "doc", id: "20260101000000-aaaaaaa", title: "T", hpath: "/p" },
	{ origin: "http://evil.example" },
);
fireAt(
	{ type: "siyuan-at-ai", kind: "doc", id: "20260101000000-aaaaaaa", title: "T", hpath: "/p" },
	{ source: { name: "other-frame" } },
);
if (layoutCalls.length !== layoutBefore) problems.push("untrusted message triggered panel switching");

fireAt({
	type: "siyuan-at-ai",
	kind: "doc",
	id: "20260101000000-aaaaaaa",
	title: "T",
	hpath: "/p",
});
if (layoutCalls.length !== layoutBefore + 1 || layoutCalls[layoutCalls.length - 1] !== null) {
	problems.push("valid @-doc message did not switch back to the conversation: " + JSON.stringify(layoutCalls));
}
if (bridge) {
	renderComponent("bridge", bridge.component, { inputActions: fakeActions, sessionId: "s1" });
}
if (!inserted.length) {
	problems.push("@-doc message was not inserted through inputActions");
} else if (!inserted[0].text.includes("20260101000000-aaaaaaa")) {
	problems.push("inserted prompt is missing the document id: " + inserted[0].text);
}

// Multi-document batch arrives as one message and becomes one prompt.
fireAt({
	type: "siyuan-at-ai",
	kind: "docs",
	items: [
		{ kind: "doc", id: "20260101000000-aaaaaab", title: "A", hpath: "/A" },
		{ kind: "doc", id: "20260101000000-aaaaaac", title: "B", hpath: "/B" },
	],
});
if (bridge) {
	renderComponent("bridge", bridge.component, { inputActions: fakeActions, sessionId: "s1" });
}
const batchText = inserted[1] && inserted[1].text;
if (!batchText || !batchText.includes("20260101000000-aaaaaab") || !batchText.includes("20260101000000-aaaaaac")) {
	problems.push("batch prompt is missing one of the document ids: " + String(batchText));
}

if (problems.length) {
	console.error("\nSMOKE FAILED:\n- " + problems.join("\n- "));
	process.exit(1);
}
console.log("slots:", names.join(", "), "| pane key:", pane && pane.options.key);
console.log("smoke OK — apply, slot registrations, persistent iframe lifecycle, @-doc queue and composer bridge ran clean");
