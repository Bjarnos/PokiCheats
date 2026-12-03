// ==UserScript==
// @name         Poki Ad Spoofer
// @namespace    https://poki.com/
// @version      1.2
// @author       Bjarnos
// @description  Skip Poki ads instantly, but still get the reward
// @match        https://*.gdn.poki.com/*/index.html*
// @icon         https://icons.duckduckgo.com/ip2/poki.com.ico
// @run-at       document-start
// @grant        none
// ==/UserScript==

// Shift + Q = replay last ad
// Shift + E = print last ad callback function sources
// Shift + R = spam replay last ad

(function () {
    //console.debug("[PokiSpoof] Injected in", window.location.href);

    function notify(msg) {
        const note = document.createElement("p");
        Object.assign(note.style, {
            color: "white",
            fontFamily: "monospace",
            backgroundColor: "rgba(0,0,0,0.7)",
            padding: "5px 10px",
            borderRadius: "4px",
            position: "fixed",
            top: "10px",
            left: "10px",
            zIndex: 9999
        });
        note.textContent = msg;
        document.body.appendChild(note);
        setTimeout(() => note.remove(), 3000);
    }

    window.__pokiSpoof = window.__pokiSpoof || {
        lastThen: null,
        lastFinally: null,
        replayCount: 0
    };

    function replayLast() {
        const ctx = window.__pokiSpoof;
        if (!ctx.lastThen && !ctx.lastFinally) {
            notify("No ad callback to replay");
            return;
        }

        try {
            if (typeof ctx.lastThen === "function") {
                queueMicrotask(() => {
                    try { ctx.lastThen(true); } catch (e) { console.error("replay then error", e); }
                });
            }
            if (typeof ctx.lastFinally === "function") {
                queueMicrotask(() => {
                    try { ctx.lastFinally(true); } catch (e) { console.error("replay finally error", e); }
                });
            }
            ctx.replayCount = (ctx.replayCount || 0) + 1;
            notify(`Replayed ad callbacks (${ctx.replayCount})`);
        } catch (e) {
            console.error("Error while replaying ad callbacks", e);
            notify("Replay error (see console)");
        }
    }

    window.addEventListener("keydown", (ev) => {
        const target = ev.target;
        const tag = target && target.tagName && target.tagName.toLowerCase();
        const isTyping = tag === "input" || tag === "textarea" || target.isContentEditable;

        if (isTyping) return;
        if (!ev.shiftKey) return;

        if (ev.key.toLowerCase() === "q") {
            ev.preventDefault();

            replayLast();
        } else if (ev.key.toLowerCase() === "e") {
            ev.preventDefault();

            const ctx = window.__pokiSpoof;

            console.group("[PokiSpoof] Last Ad Callbacks");
            console.log("lastThen:", String(ctx.lastThen));
            console.log("lastFinally:", String(ctx.lastFinally));
            console.log("replayCount:", ctx.replayCount);
            console.groupEnd();

            notify("Printed last ad callbacks to console");
        } else if (ev.key.toLowerCase() === "r" && ev.shiftKey) {
            ev.preventDefault();

            const ctx = window.__pokiSpoof;
            if (!ctx.lastThen && !ctx.lastFinally) {
                notify("No ad callback to replay");
                return;
            }

            try {
                if (typeof ctx.lastThen === "function") {
                    const lastThen = ctx.lastThen;
                    setInterval(() => {
                        try { lastThen(true); } catch (e) { console.error("replay then error", e); }
                    }, 10);
                }
                if (typeof ctx.lastFinally === "function") {
                    const lastFinally = ctx.lastFinally;
                    setInterval(() => {
                        try { lastFinally(true); } catch (e) { console.error("replay finally error", e); }
                    }, 10);
                }
                ctx.replayCount = (ctx.replayCount || 0) + 1;
                notify(`Replayed ad callbacks (${ctx.replayCount})`);
            } catch (e) {
                console.error("Error while replaying ad callbacks", e);
                notify("Replay error (see console)");
            }
        }
    });

    function waitForGlobal(name, cb) {
        const check = () => {
            if (window[name]) {
                clearInterval(interval);
                console.debug(`[PokiSpoof] Found ${name} in`, window.location.href);
                cb(window[name]);
            }
        };
        const interval = setInterval(check, 200);
        check();
    }

    waitForGlobal("PokiSDK", (PokiSDK) => {
        console.debug("found it!");
        setTimeout(() => {
            PokiSDK.rewardedBreak = function (...args) {
                const self = {
                    then: function (onFulfilled) {
                        try {
                            if (typeof onFulfilled === "function") {
                                window.__pokiSpoof.lastThen = onFulfilled;
                                queueMicrotask(() => {
                                    try { onFulfilled(true); } catch (e) { console.error("then handler error", e); }
                                });
                            }
                        } catch (e) {
                            console.error("setting lastThen failed", e);
                        }
                        return self;
                    },
                    catch: function (onRejected) {
                        return self;
                    },
                    finally: function (onFinally) {
                        try {
                            if (typeof onFinally === "function") {
                                window.__pokiSpoof.lastFinally = onFinally;
                                queueMicrotask(() => {
                                    try { onFinally(true); } catch (e) { console.error("finally handler error", e); }
                                });
                            }
                        } catch (e) {
                            console.error("setting lastFinally failed", e);
                        }
                        return self;
                    }
                };
                return self;
            };

            PokiSDK.commercialBreak = function (...args) {
                return new Promise((resolve, reject) => {
                    resolve(true);
                });
            };

            console.debug("[PokiSpoof] Hooking rewardedBreak in", window.location.href);
            notify("Successfully patched ads!");
        }, 10);
    });
})();
