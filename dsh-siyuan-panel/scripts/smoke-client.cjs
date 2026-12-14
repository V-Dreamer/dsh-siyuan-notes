// Smoke test for the client half: load the bundle, run apply() against a
// stubbed browser + cordis context, render the registered components, and
// exercise the @-document bridge end to end (message -> queue -> switch to the
// conversation -> composer bridge -> inputActions.insertText).
//
// Why this exists: the Web boot gate fails the whole page when any client entry
// does not activate, so a ReferenceError thrown inside apply() does not degrade
// to "missing panel" — it makes the app unopenable. This runs in a second and
// catches exactly that class of mistake.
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
const realSetTimeout = global.setTimeout;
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
	removeEventListener: () => {},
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
};
global.navigator = { clipboard: { writeText: () => Promise.resolve() } };
global.fetch = async () => ({ json: async () => ({ code: 0 }) });

// Minimal persistent `useState` store so a second render behaves like React's
// state (the cache-busted iframe src must stay identical across re-renders).
const hookStores = new Map();
let activeStore = null;
let hookCursor = 0;
function renderComponent(name, component, props) {
	let store = hookStores.get(name);
	if (!store) {
		store = [];
		hookStores.set(name, store);
	}
	activeStore = store;
	hookCursor = 0;
	try {
		return component(props);
	} finally {
		activeStore = null;
	}
}

const React = {
	createElement: (type, props, ...kids) => ({ type, props: props || {}, kids }),
	// The panel starts as "checking"; present it as healthy so the iframe is
	// rendered and its callback ref can be captured.
	useState: (v) => {
		const store = activeStore || (activeStore = []);
		const i = hookCursor++;
		if (!(i in store)) {
			let value = typeof v === "function" ? v() : v;
			if (value === "checking") value = "up";
			store[i] = value;
		}
		return [store[i], (next) => { store[i] = typeof next === "function" ? next(store[i]) : next; }];
	},
	useEffect: (fn) => {
		try {
			fn();
		} catch (error) {
			problems.push("useEffect threw: " + (error && error.stack ? error.stack : error));
		}
	},
	useRef: (v) => ({ current: v }),
	useCallback: (fn) => fn,
	useMemo: (fn) => fn(),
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
for (const want of ["main", "sidebar.panellist", "conversation.composer.dock"]) {
	if (!names.includes(want)) problems.push("slot not registered: " + want);
}
const panellist = registered.find((r) => r.options.name === "sidebar.panellist");
const pane = registered.find((r) => r.options.name === "main");
const bridge = registered.find((r) => r.options.name === "conversation.composer.dock");
if (panellist && !panellist.options.id) problems.push("sidebar.panellist needs an id");
if (pane && !pane.options.key) problems.push("main needs a key");
if (panellist && pane && panellist.options.id !== pane.options.key) {
	problems.push("panellist id and main key must match (selection is keyed by them)");
}
if (pane && typeof pane.options.inject === "function") {
	const injected = pane.options.inject();
	if (!injected.config || injected.config.kernelBase !== entryConfig.kernelUrl) {
		problems.push("pane did not receive the entry kernelUrl: " + JSON.stringify(injected));
	}
	if (injected.uiPath !== entryConfig.kernelUiPath) {
		problems.push("pane did not receive the entry kernelUiPath: " + String(injected.uiPath));
	}
}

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

let iframeNode = null;
try {
	const glyphProps = {
		...(panellist && typeof panellist.options.inject === "function" ? panellist.options.inject() : {}),
		size: 18,
		active: true,
	};
	const glyph = panellist && renderComponent("glyph", panellist.component, glyphProps);
	if (!glyph || !glyph.type) problems.push("component sidebar.panellist rendered nothing");
	const panelProps = {
		...(pane && typeof pane.options.inject === "function" ? pane.options.inject() : {}),
	};
	const panel = pane && renderComponent("main", pane.component, panelProps);
	if (!panel || !panel.type) problems.push("component main rendered nothing");
	walk(panel, (node) => {
		if (node.type === "iframe" && !iframeNode) iframeNode = node;
	});
	if (!iframeNode) {
		problems.push("healthy panel did not render an iframe");
	} else if (typeof iframeNode.props.ref === "function") {
		iframeNode.props.ref({ contentWindow: fakeFrameWindow });
		// A second render must keep the exact same iframe src (cache-busting is
		// generated once, not per render). The stub has no persistent hook state,
		// so compare the two rendered trees instead of the component internals.
		const panelAgain = renderComponent("main", pane.component, panelProps);
		let iframeAgain = null;
		walk(panelAgain, (node) => {
			if (node.type === "iframe" && !iframeAgain) iframeAgain = node;
		});
		if (iframeAgain && iframeAgain.props.src !== iframeNode.props.src) {
			problems.push("iframe src changed across re-renders");
		}
	} else {
		problems.push("iframe is missing its callback ref");
	}
} catch (error) {
	problems.push("component main threw: " + error.message);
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
	try {
		renderComponent("bridge", bridge.component, { inputActions: fakeActions, sessionId: "s1" });
	} catch (error) {
		problems.push("composer bridge threw: " + error.message);
	}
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
	try {
		renderComponent("bridge", bridge.component, { inputActions: fakeActions, sessionId: "s1" });
	} catch (error) {
		problems.push("composer bridge threw on batch: " + error.message);
	}
}
const batchText = inserted[1] && inserted[1].text;
if (!batchText || !batchText.includes("20260101000000-aaaaaab") || !batchText.includes("20260101000000-aaaaaac")) {
	problems.push("batch prompt is missing one of the document ids: " + String(batchText));
}

global.setTimeout = realSetTimeout;
if (problems.length) {
	console.error("\nSMOKE FAILED:\n- " + problems.join("\n- "));
	process.exit(1);
}
console.log("slots:", names.join(", "), "| pane key:", pane && pane.options.key);
console.log("smoke OK — apply, slot registrations, iframe render, @-doc queue and composer bridge ran clean");
