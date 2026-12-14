// dsh-siyuan-panel — Client half (web platform).
//
// Loaded exactly once by the module loader: the id below must equal the
// package name, because the loader keys the factory table by it and rejects
// a second registration of the same id.
//
// Shape notes that matter:
//   * the factory receives require only and returns the module exports;
//   * everything this plugin touches lives inside apply — the stylesheet,
//     the message listener, the slot registrations — and each is returned as
//     a disposer through ctx.effect, so uninstalling leaves nothing behind;
//   * the `main` slot renders only the selected key, so its occupant is
//     unmounted whenever another panel is selected. That occupant is therefore
//     only a measured placeholder; the persistent SiYuan iframe lives in a
//     root-scoped `shell.overlay` entry, which the shell renders independently
//     of the selected main panel. A small store links the two: the placeholder
//     toggles visibility and reports its box, and the overlay layer follows it;
//   * the `@` document handoff does NOT look for the host composer in the
//     DOM. It queues the prompt, switches back to the conversation through
//     the `layout` service, and a bridge registered in
//     `conversation.composer.dock` writes the text with the documented
//     `inputActions` contract.

window.__ModuleLoader__.load({
	id: "dsh-siyuan-panel",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const React = require("react");
		const e = React.createElement;
		const useLayoutEffect = typeof React.useLayoutEffect === "function" ? React.useLayoutEffect : React.useEffect;

		// ── SiYuan kernel target ─────────────────────────────────────────────
		// The panel is served by the kernel, so the target is the page host
		// whenever the page itself is not local: kernelBase on 127.0.0.1,
		// otherwise the forwarded host + path.
		const LOCAL_HOSTS = ["127.0.0.1", "localhost", "", "::1", "[::1]"];
		const REMOTE_FALLBACK = "http://{host}:8443/siyuan/";

		function resolveUrl(template) {
			return String(template).replace("{host}", location.hostname);
		}

		// The address lives in the host half's Config, and the client half reads
		// it from the entry config — the *second* apply() argument, whose keys are
		// exactly the Config keys (kernelUrl / remoteKernelUrl / kernelUiPath).
		// Never read ctx.config here: a client context throws
		//   cannot get property "config" without inject
		// which fails the whole entry (and, before the apply() guard, the boot).
		function clientTargets(config) {
			const c = config !== null && typeof config === "object" ? config : {};
			const str = (value, fallback) => (typeof value === "string" && value !== "" ? value : fallback);
			return {
				kernelBase: str(c.kernelUrl, "http://127.0.0.1:6806"),
				remoteBase: str(c.remoteKernelUrl, ""),
				uiPath: str(c.kernelUiPath, "stage/build/desktop/"),
			};
		}

		/** Bare kernel URL for this page, always ending in a slash. */
		function kernelBase(props) {
			const C = (props && props.config) || {};
			const local = LOCAL_HOSTS.indexOf(location.hostname) !== -1;
			const raw = local
				? C.kernelBase || "http://127.0.0.1:6806/"
				: resolveUrl(C.remoteBase || REMOTE_FALLBACK);
			return /\/$/.test(raw) ? raw : raw + "/";
		}

		function panelUiUrl(props) {
			const path = String((props && props.uiPath) || "stage/build/desktop/").replace(/^\/+/, "");
			return kernelBase(props) + path;
		}

		function cacheBusted(url) {
			return url + (url.includes("?") ? "&" : "?") + "r=" + Math.random().toString(36).slice(2);
		}

		// The configuration apply() captured; the message bridge needs the same
		// kernel address as the pane, and it is not handed a props object.
		let PANEL_PROPS = null;
		// The client `layout` service face (selectPanel), captured in register().
		let layoutService = null;
		// The window of the currently mounted SiYuan iframe, used to check that
		// an incoming message really comes from the embedded notes UI.
		let notesFrameWindow = null;

		// ── dictionaries (owned by this plugin, registered in apply) ─────────
		const NS = "dsh-siyuan-panel";
		// Slot identity: the sidebar row and the pane have to agree on this value.
		const PANEL_ID = "siyuan-notes";
		const zh = {
			navTitle: "思源笔记",
			reload: "强制重载思源界面",
			kernelChecking: "检测中",
			kernelUp: "内核在线",
			kernelDown: "内核未运行",
			checkingHint: "正在检测思源内核是否可用…",
			offlineHint: "未找到可用的思源内核。请确认内核已启动，或检查插件配置中的 kernelUrl / kernelExe。",
			degraded: "内核连接中断，正在重试…",
			retry: "重试",
			atDoc: "文档",
			atBlock: "块",
			atRead: "@阅读《{title}》({kind})",
			atPath: "路径:{path}",
			atId: "id:{id}",
			atAsk: "请阅读上面这个思源{kind}，用简洁中文总结要点。如需原文，用 siyuan-notes 读取 id={id}。",
			atAskMany: "请阅读上面这些思源条目，用简洁中文分别总结要点。如需原文，用 siyuan-notes 读取 id: {ids}。",
			atInserted: "已从思源插入引用，请检查后按 Enter 发送",
			atNoComposer: "未能写入输入框，已复制到剪贴板",
		};
		const en = {
			navTitle: "SiYuan Notes",
			reload: "Reload the SiYuan UI",
			kernelChecking: "Checking…",
			kernelUp: "Kernel online",
			kernelDown: "Kernel offline",
			checkingHint: "Checking whether the SiYuan kernel is reachable…",
			offlineHint: "No SiYuan kernel is reachable. Start it or check kernelUrl / kernelExe in the plugin config.",
			degraded: "Lost connection to the kernel — retrying…",
			retry: "Retry",
			atDoc: "document",
			atBlock: "block",
			atRead: "@Read \"{title}\" ({kind})",
			atPath: "path: {path}",
			atId: "id: {id}",
			atAsk: "Read the SiYuan {kind} above and summarise the key points concisely. Use siyuan-notes with id={id} when you need the original text.",
			atAskMany: "Read the SiYuan items above and summarise each one concisely. Use siyuan-notes with these ids when you need the original text: {ids}.",
			atInserted: "Inserted the SiYuan reference — review it and press Enter to send",
			atNoComposer: "Could not insert into the composer — copied to the clipboard",
		};

		/** Rebound to the bound translate in apply; falls back to zh before that. */
		let t = (key, vars) => {
			const dict = zh;
			let s = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key;
			if (vars) for (const k of Object.keys(vars)) s = s.split("{" + k + "}").join(String(vars[k]));
			return s;
		};

		// ── host design tokens, with literal fallbacks ───────────────────────
		const SURFACE = "var(--dsw-alias-bg-layer-1, #f7f7f7)";
		const BAR_BG = "var(--dsw-alias-bg-layer-2, #efefef)";
		const LINE = "var(--dsw-alias-border-l1, rgba(128,128,128,.25))";
		const LABEL = "var(--dsw-alias-label-primary, #1f1f1f)";
		const HOVER = "var(--dsw-alias-bg-layer-2, rgba(128,128,128,.16))";

		const css = [
			".syp-pane{display:flex;flex-direction:column;height:100%;min-height:0;background:" + SURFACE + ";color:" + LABEL + "}",
			".syp-layer{position:fixed;overflow:hidden;visibility:hidden;pointer-events:none;box-sizing:border-box}",
			".syp-layer--visible{visibility:visible;pointer-events:auto}",
			".syp-placeholder{display:block;flex:1 1 auto;align-self:stretch;width:100%;min-height:0;pointer-events:none}",
			".syp-bar{display:flex;align-items:center;gap:8px;padding:6px 10px;background:" + BAR_BG + ";font-size:12px;flex:0 0 auto;border-bottom:1px solid " + LINE + "}",
			".syp-dot{width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:var(--dsw-alias-state-warn-primary, #facc15);transition:background .3s}",
			".syp-dot.up{background:var(--dsw-alias-state-success-primary, #4ade80)}",
			".syp-dot.bad{background:var(--dsw-alias-state-error-primary, #f87171)}",
			".syp-status{font-size:11px;color:var(--dsw-alias-label-secondary, #6b6b6b);white-space:nowrap}",
			".syp-grow{flex:1}",
			".syp-btn{background:transparent;border:1px solid " + LINE + ";color:" + LABEL + ";border-radius:5px;padding:2px 9px;cursor:pointer;font-size:11.5px;transition:background .15s,border-color .15s}",
			".syp-btn:hover{background:" + HOVER + "}",
			".syp-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary, #4c8dff);outline-offset:1px}",
			".syp-btn:disabled{opacity:.5;cursor:default}",
			".syp-body{position:relative;flex:1;display:flex;min-height:0}",
			".syp-frame{flex:1;width:100%;border:none;background:" + SURFACE + ";min-height:0;display:block}",
			".syp-banner{position:absolute;top:8px;left:50%;transform:translateX(-50%);z-index:2;padding:4px 10px;border-radius:6px;border:1px solid " + LINE + ";background:var(--dsw-alias-bg-overlay, #fff);color:" + LABEL + ";font-size:12px;box-shadow:0 2px 8px rgba(0,0,0,.12);pointer-events:none;white-space:nowrap}",
			".syp-host{flex:1;display:flex;min-height:0;padding:16px;box-sizing:border-box}",
			".syp-host-card{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center;border:1px solid " + LINE + ";border-radius:10px;background:" + SURFACE + ";color:" + LABEL + ";padding:28px}",
			".syp-host-title{font-size:14px;font-weight:600}",
			".syp-host-hint{font-size:12px;opacity:.7;max-width:44ch;line-height:1.6}",
			".syp-host-url{font-size:11.5px;opacity:.55;font-family:ui-monospace,monospace;word-break:break-all}",
			".syp-glyph{display:block}",
			".syp-at-notice{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary, #6b6b6b);padding:2px 8px;border-radius:5px;background:" + BAR_BG + ";border:1px solid " + LINE + ";margin:4px auto;width:max-content;max-width:90%;text-align:center}",
			".syp-at-notice.bad{color:var(--dsw-alias-state-error-primary, #f87171)}",
		].join("\n");

		// ── components ───────────────────────────────────────────────────────
		// What the rail renders. The sidebar paints the row, its hover and its
		// selected state and passes { size, active }, so this only draws the
		// mark at the requested size and leaves colour to the theme.
		function makeGlyph() {
			return function NotesGlyph(props) {
				const size = (props && props.size) || 20;
				return e(
					"svg",
					{ className: "syp-glyph", width: size, height: size, viewBox: "0 0 24 24", fill: "none", "aria-hidden": "true" },
					e("rect", { x: 3.75, y: 2.75, width: 16.5, height: 18.5, rx: 3, stroke: "currentColor", strokeWidth: 1.6 }),
					e("path", { d: "M8 8.25h8M8 12h8M8 15.75h5", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" }),
				);
			};
		}

		// ── selection ↔ persistent-layer store ────────────────────────────────
		// The `main` slot is a keyed cell that renders only the selected key, so
		// its occupant is destroyed every time the user switches away. The
		// iframe must NOT share that lifetime: it lives in the root-scoped
		// `shell.overlay` entry below and this store carries the two facts that
		// link them — whether the notes cell is selected, and the box it covers.
		// `activated` latches on the first selection so the iframe is loaded
		// lazily (not at DSH boot) but never torn down by later switches.
		function createPanelStore() {
			let state = { active: false, activated: false, rect: null };
			const listeners = new Set();
			const sameRect = (a, b) =>
				a === b ||
				(!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);
			const emit = () => {
				for (const listener of Array.from(listeners)) {
					try {
						listener();
					} catch (error) {
						console.warn("[dsh-siyuan-panel] panel store listener failed:", error);
					}
				}
			};
			const update = (patch) => {
				const next = Object.assign({}, state, patch);
				if (
					next.active === state.active &&
					next.activated === state.activated &&
					sameRect(next.rect, state.rect)
				) {
					return;
				}
				state = next;
				emit();
			};
			return {
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				get() {
					return state;
				},
				show(rect) {
					update({ active: true, activated: true, rect: rect || state.rect });
				},
				measure(rect) {
					if (rect) update({ rect });
				},
				hide() {
					update({ active: false });
				},
			};
		}

		function readRect(el) {
			if (!el || typeof el.getBoundingClientRect !== "function") return null;
			const box = el.getBoundingClientRect();
			return { left: box.left, top: box.top, width: box.width, height: box.height };
		}

		// The `main` keyed cell. It renders no UI; it only reports when it is
		// mounted (the notes panel is selected) and measures the main-area box
		// the persistent layer has to cover.
		function makePanel(store) {
			return function NotesPlaceholder() {
				const ref = React.useRef(null);
				useLayoutEffect(() => {
					const el = ref.current;
					let alive = true;
					const sync = () => {
						if (!alive) return;
						const box = readRect(el);
						if (box) store.show(box);
					};
					sync();
					let observer = null;
					if (el && typeof ResizeObserver === "function") {
						observer = new ResizeObserver(sync);
						observer.observe(el);
					}
					window.addEventListener("resize", sync);
					return () => {
						alive = false;
						if (observer) observer.disconnect();
						window.removeEventListener("resize", sync);
						store.hide();
					};
				}, [store]);
				return e("div", { ref, className: "syp-placeholder", "aria-hidden": "true" });
			};
		}

		// Persistent SiYuan host. Registered in the root-scoped `shell.overlay`
		// list, which is rendered independently of the selected main panel, so
		// the iframe survives switching to the conversation and back. When the
		// placeholder unmounts the layer becomes visibility:hidden but stays in
		// the document — no reload, no SiYuan splash replay — and the geometry
		// from the placeholder's last box is kept until it mounts again.
		function makeLayer(store) {
			return function NotesLayer(props) {
				const snapshot = React.useSyncExternalStore(store.subscribe, store.get, store.get);
				const visible = snapshot.active;
				const activated = snapshot.activated;
				const rect = snapshot.rect;
				const base = kernelBase(props);
				const ui = panelUiUrl(props);
				const versionUrl = base + "api/system/version";
				const [status, setStatus] = React.useState("checking");
				const [degraded, setDegraded] = React.useState(false);
				const [frameSrc, setFrameSrc] = React.useState(() => cacheBusted(ui));
				const statusRef = React.useRef("checking");
				const failuresRef = React.useRef(0);
				const aliveRef = React.useRef(true);
				const layerRef = React.useRef(null);
				const frameElRef = React.useRef(null);

				const setFrame = React.useCallback((el) => {
					frameElRef.current = el || null;
					notesFrameWindow = el && el.contentWindow ? el.contentWindow : null;
				}, []);

				const onProbeFailed = () => {
					failuresRef.current += 1;
					if (statusRef.current === "up") {
						// Keep the iframe mounted on a transient probe failure; a
						// banner reports the outage and the next success clears it.
						setDegraded(true);
						return;
					}
					if (statusRef.current !== "bad") {
						statusRef.current = "bad";
						setStatus("bad");
					}
				};

				const ping = React.useCallback(() => {
					const controller = typeof AbortController === "function" ? new AbortController() : null;
					const timer = controller
						? setTimeout(() => {
								try { controller.abort(); } catch { /* already done */ }
							}, 5000)
						: null;
					const opts = { method: "POST" };
					if (controller) opts.signal = controller.signal;
					return fetch(versionUrl, opts)
						.then((r) => r.json())
						.then((j) => {
							if (!aliveRef.current) return;
							if (j && j.code === 0) {
								failuresRef.current = 0;
								setDegraded(false);
								if (statusRef.current !== "up") {
									statusRef.current = "up";
									setStatus("up");
								}
							} else {
								onProbeFailed();
							}
						})
						.catch(() => {
							if (aliveRef.current) onProbeFailed();
						})
						.finally(() => {
							if (timer) clearTimeout(timer);
						});
				}, [versionUrl]);

				React.useEffect(() => {
					if (!visible) {
						aliveRef.current = false;
						return undefined;
					}
					aliveRef.current = true;
					let stopped = false;
					let timer = null;
					// Probe immediately on every reveal, then keep polling only
					// while the layer is on screen: a 30s heartbeat once healthy,
					// and a short retry while the host is still bringing the
					// kernel up, so a stale offline card never waits half a
					// minute for the next tick.
					const tick = () => {
						if (stopped) return;
						Promise.resolve(ping()).finally(() => {
							if (stopped) return;
							timer = setTimeout(tick, statusRef.current === "up" ? 30000 : 2500);
						});
					};
					tick();
					return () => {
						stopped = true;
						aliveRef.current = false;
						if (timer) clearTimeout(timer);
					};
				}, [visible, ping]);

				// A visibility:hidden iframe is still focusable if it was the
				// active element when the user switched away, so make the layer
				// inert and release focus on hide.
				useLayoutEffect(() => {
					const el = layerRef.current;
					if (!el) return;
					try {
						el.inert = !visible;
					} catch { /* older engines: visibility:hidden still applies */ }
					if (!visible) {
						const frame = frameElRef.current;
						if (frame && document.activeElement === frame && typeof frame.blur === "function") {
							try {
								frame.blur();
							} catch { /* ignore */ }
						}
					}
				}, [visible]);

				const statusKey = status === "up" ? "kernelUp" : status === "bad" ? "kernelDown" : "kernelChecking";
				const hostHint = status === "checking" ? t("checkingHint") : t("offlineHint");
				// DSH's column resize handles are 8px wide, centered on the
				// border between columns (4px inside the main panel). Inset the
				// layer by 4px on both sides so the handles stay grabbable.
				const box = rect
					? {
							left: rect.left + 4,
							top: rect.top,
							width: Math.max(0, rect.width - 8),
							height: Math.max(0, rect.height),
						}
					: null;
				const layerStyle = box
					? {
							left: box.left + "px",
							top: box.top + "px",
							width: box.width + "px",
							height: box.height + "px",
						}
					: { left: "0px", top: "0px", width: "0px", height: "0px" };
				return e(
					"div",
					{
						ref: layerRef,
						className: "syp-layer" + (visible ? " syp-layer--visible" : ""),
						style: layerStyle,
						"aria-hidden": visible ? undefined : "true",
					},
					e(
						"section",
						{ className: "syp-pane", "aria-label": t("navTitle") },
						e(
							"header",
							{ className: "syp-bar" },
							e("span", { className: "syp-dot " + (status === "up" ? "up" : status === "bad" ? "bad" : ""), "aria-hidden": "true" }),
							e("strong", { style: { fontSize: 12.5 } }, t("navTitle")),
							e("span", { className: "syp-status", role: "status", "aria-live": "polite" }, t(statusKey)),
							e("div", { className: "syp-grow" }),
							status === "up" &&
								e(
									"button",
									{
										type: "button",
										className: "syp-btn",
										title: t("reload"),
										"aria-label": t("reload"),
										onClick: () => setFrameSrc(cacheBusted(ui)),
									},
									"⟳",
								),
						),
						e(
							"div",
							{ className: "syp-body" },
							status === "up"
								? activated
									? e("iframe", {
											ref: setFrame,
											className: "syp-frame",
											src: frameSrc,
											title: t("navTitle"),
											allow: "clipboard-read; clipboard-write; fullscreen",
										})
									: null
								: e(
										"div",
										{ className: "syp-host" },
										e(
											"div",
											{ className: "syp-host-card" },
											e("p", { className: "syp-host-title" }, t(statusKey)),
											e("p", { className: "syp-host-hint" }, hostHint),
											e("p", { className: "syp-host-url" }, base),
											status === "bad" &&
												e("button", { type: "button", className: "syp-btn", onClick: ping }, t("retry")),
										),
									),
							degraded &&
								status === "up" &&
								e("div", { className: "syp-banner", role: "status", "aria-live": "polite" }, t("degraded")),
						),
					),
				);
			};
		}

		// ── @-document handoff queue ─────────────────────────────────────────
		// The SiYuan side posts a message while its layer is on screen. The
		// conversation composer is NOT mounted then: `main` is a keyed slot
		// showing the notes placeholder instead. So the handler only queues the
		// prompt and switches to the conversation; the composer bridge below
		// consumes the queue after `layout.selectPanel(null)`. The persistent
		// iframe stays alive (hidden) while the bridge drains the queue.
		const atQueue = { text: "", listeners: new Set() };

		function enqueueAt(text) {
			if (!text) return;
			atQueue.text = atQueue.text ? atQueue.text + "\n\n" + text : text;
			for (const listener of Array.from(atQueue.listeners)) {
				try { listener(); } catch { /* a consumer must not break the others */ }
			}
		}

		function subscribeAt(listener) {
			atQueue.listeners.add(listener);
			return () => { atQueue.listeners.delete(listener); };
		}

		function takeAt() {
			const text = atQueue.text;
			atQueue.text = "";
			return text;
		}

		function kindLabel(kind) {
			return t(kind === "block" ? "atBlock" : "atDoc");
		}

		function formatAtItem(item) {
			const kind = item && item.kind === "block" ? "block" : "doc";
			return [
				t("atRead", { title: String((item && item.title) || "(untitled)"), kind: kindLabel(kind) }),
				t("atPath", { path: String((item && item.hpath) || "(unknown)") }),
				t("atId", { id: String((item && item.id) || "") }),
			].join("\n");
		}

		function buildAtPrompt(d) {
			if (Array.isArray(d.items)) {
				const items = d.items.filter((it) => it && it.id).slice(0, 50);
				if (!items.length) return null;
				const ids = items.map((it) => String(it.id)).join(", ");
				return items.map(formatAtItem).join("\n\n") + "\n\n" + t("atAskMany", { ids });
			}
			if (!d.id) return null;
			const kind = d.kind === "block" ? "block" : "doc";
			return (
				formatAtItem({ id: d.id, title: d.title, hpath: d.hpath, kind }) +
				"\n\n" +
				t("atAsk", { kind: kindLabel(kind), id: String(d.id) })
			);
		}

		function handleSiYuanAt(ev) {
			const d = ev.data;
			if (!d || d.type !== "siyuan-at-ai") return;
			// Only the currently mounted notes iframe may drive the handoff.
			if (!notesFrameWindow || ev.source !== notesFrameWindow) return;
			let origin = "";
			try {
				origin = new URL(kernelBase(PANEL_PROPS)).origin;
			} catch {
				return;
			}
			if (ev.origin !== origin) return;

			const prompt = buildAtPrompt(d);
			if (!prompt) return;
			enqueueAt(prompt);
			if (layoutService && typeof layoutService.selectPanel === "function") {
				try {
					// null selects the Conversation; the composer bridge mounts
					// there and drains the queue with inputActions.
					layoutService.selectPanel(null);
				} catch (error) {
					console.warn("[dsh-siyuan-panel] could not switch back to the conversation:", error);
				}
			}
		}

		/** Best-effort focus of the host composer after the bridge inserts text. */
		function focusComposer() {
			const nodes = document.querySelectorAll(
				'textarea, [contenteditable="true"], [contenteditable="plaintext-only"]',
			);
			let best = null;
			let bestArea = 0;
			for (const node of nodes) {
				const r = node.getBoundingClientRect();
				const area = r.width * r.height;
				if (area > bestArea && r.width > 40 && r.height > 10) {
					best = node;
					bestArea = area;
				}
			}
			if (best && typeof best.focus === "function") best.focus();
		}

		// Registered in `conversation.composer.dock` (session scope), where the
		// framework supplies the documented `inputActions` face. It mounts
		// exactly while the conversation/composer is on screen.
		function makeComposerBridge() {
			return function NotesComposerBridge(props) {
				const actions = props && props.inputActions;
				const [notice, setNotice] = React.useState(null);
				const noticeTimerRef = React.useRef(null);

				function showNotice(text, bad) {
					if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
					setNotice({ text, bad: !!bad });
					noticeTimerRef.current = setTimeout(() => {
						noticeTimerRef.current = null;
						setNotice(null);
					}, 4000);
				}

				React.useEffect(() => () => {
					if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
				}, []);

				React.useEffect(() => {
					if (!actions) return undefined;
					let cancelled = false;
					let retries = 0;
					const attempt = () => {
						if (cancelled || !atQueue.text) return;
						const text = atQueue.text;
						let ok = false;
						try {
							const span = actions.captureInsertion();
							ok = actions.insertText(text, span);
						} catch {
							ok = false;
						}
						if (ok) {
							takeAt();
							showNotice(t("atInserted"), false);
							setTimeout(() => {
								if (!cancelled) focusComposer();
							}, 0);
							return;
						}
						if (retries < 2) {
							retries += 1;
							setTimeout(attempt, 250 * retries);
							return;
						}
						const dropped = takeAt();
						try {
							if (navigator.clipboard) {
								Promise.resolve(navigator.clipboard.writeText(dropped)).catch(() => {});
							}
						} catch { /* clipboard unavailable */ }
						console.warn("[dsh-siyuan-panel]", t("atNoComposer"));
						showNotice(t("atNoComposer"), true);
					};
					attempt();
					const unsubscribe = subscribeAt(() => {
						retries = 0;
						attempt();
					});
					return () => {
						cancelled = true;
						unsubscribe();
					};
				}, [actions]);

				if (!notice) return null;
				return e(
					"div",
					{
						className: "syp-at-notice" + (notice.bad ? " bad" : ""),
						role: "status",
						"aria-live": "polite",
					},
					notice.text,
				);
			};
		}

		const inject = ["slots", "locale", "layout"];

		// "sidebar.panellist", "main", "shell.overlay" and
		// "conversation.composer.dock" are slots whose parents declare them in a
		// children table that may not be on the ledger yet when this entry
		// applies. A direct register() would throw
		//   slot "<key>" is not declared (a parent entry children table must declare it)
		// and kill the entry, so registration waits on slots.inject, which runs
		// the callback immediately when the declaration already exists and
		// re-registers on every declaration lifetime.
		function bindSlot(slots, options, component) {
			if (typeof slots.inject === "function") {
				return slots.inject(options.name, () => slots.register(options, component));
			}
			return slots.register(options, component);
		}

		function apply(ctx, config) {
			// A client half must never be able to block the Web app's boot: the
			// boot gate fails the whole page when any entry does not activate, so
			// anything thrown in here is reported and swallowed — the panel is
			// then simply absent instead of the application being unopenable.
			try {
				register(ctx, config);
			} catch (error) {
				console.error("[dsh-siyuan-panel] client registration failed:", error);
			}
		}

		function register(ctx, config) {
			const slots = ctx.get("slots");
			if (slots === undefined) return;

			const layout = ctx.get("layout");
			layoutService = layout && typeof layout.selectPanel === "function" ? layout : null;

			const locale = ctx.get("locale");
			if (locale !== undefined) {
				ctx.effect(() => locale.register(NS, { zh, en }), "siyuan-notes: dictionaries");
				const bound = locale.bind(NS);
				t = (key, vars) => {
					const s = bound(key);
					let out = s === key ? (Object.prototype.hasOwnProperty.call(zh, key) ? zh[key] : key) : s;
					if (vars) for (const k of Object.keys(vars)) out = out.split("{" + k + "}").join(String(vars[k]));
					return out;
				};
			}

			const STYLE_ID = "dsh-siyuan-panel-style";
			ctx.effect(() => {
				const el = document.createElement("style");
				el.id = STYLE_ID;
				el.textContent = css;
				document.head.appendChild(el);
				return () => {
					el.remove();
				};
			}, "siyuan-notes: stylesheet");

			const cfg = clientTargets(config);
			const panelProps = () => ({
				config: { kernelBase: cfg.kernelBase, remoteBase: cfg.remoteBase },
				uiPath: cfg.uiPath,
			});
			PANEL_PROPS = panelProps();
			const panelStore = createPanelStore();

			ctx.effect(
				() =>
					bindSlot(
						slots,
						{ name: "sidebar.panellist", id: PANEL_ID, order: 60, locale: NS, label: () => t("navTitle"), inject: panelProps },
						makeGlyph(),
					),
				"siyuan-notes: rail entry",
			);
			ctx.effect(
				() =>
					bindSlot(
						slots,
						{ name: "main", key: PANEL_ID, locale: NS, inject: panelProps },
						makePanel(panelStore),
					),
				"siyuan-notes: selection placeholder",
			);
			ctx.effect(
				() =>
					bindSlot(
						slots,
						{ name: "shell.overlay", id: "siyuan-notes-host", order: -100, inject: panelProps },
						makeLayer(panelStore),
					),
				"siyuan-notes: persistent frame host",
			);
			ctx.effect(
				() =>
					bindSlot(
						slots,
						{ name: "conversation.composer.dock", id: "siyuan-at-bridge", order: 100, locale: NS },
						makeComposerBridge(),
					),
				"siyuan-notes: composer bridge",
			);

			ctx.effect(() => {
				window.addEventListener("message", handleSiYuanAt, false);
				return () => {
					window.removeEventListener("message", handleSiYuanAt, false);
					notesFrameWindow = null;
				};
			}, "siyuan-notes: @-doc bridge");
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
