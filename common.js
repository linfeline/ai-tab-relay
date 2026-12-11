/* 公共协议、平台配置与脱敏日志。后台和两个页面执行环境分别加载。 */
(() => {
  "use strict";
  if (globalThis.__relayCommon) return;
  const VERSION = "0.1.1";
  const SITES = Object.freeze({
    "gemini.google.com": Object.freeze({name: "Gemini", target: "chatgpt.com", targetName: "GPT"}),
    "chatgpt.com": Object.freeze({name: "GPT", target: "gemini.google.com", targetName: "Gemini"})
  });
  const LIMITS = Object.freeze({images: 4, imageLength: 3_000_000, copyWindow: 8000});
  const validImages = images => Array.isArray(images) && images.length <= LIMITS.images &&
    images.every(value => typeof value === "string" && value.length <= LIMITS.imageLength &&
      /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value));
  function siteForUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === "https:" && Object.hasOwn(SITES,u.hostname) ? SITES[u.hostname] : null;
    } catch { return null; }
  }
  // 日志仅允许状态、长度、数量、版本和随机请求标识；不输出正文、网址、附件或异常对象。
  function log(scope, level, event, data = {}) {
    const safe = {version: VERSION, scope, event};
    for (const key of ["id","site","target","stage","mode","code"]) {
      if (typeof data[key] === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(data[key])) safe[key] = data[key];
    }
    for (const key of ["chars","images","elapsed","count"]) {
      if (Number.isSafeInteger(data[key]) && data[key] >= 0) safe[key] = data[key];
    }
    const fn = level === "warn" ? "warn" : level === "error" ? "error" : "info";
    console[fn]("[AI Tab Relay]", safe);
  }
  // 只识别整条回答的原生复制按钮，排除代码块、用户消息。
  function responseCopyButton(event) {
    const b = event.composedPath().find(node => node instanceof HTMLButtonElement);
    if (!b || b.closest("pre, code, code-block, user-query")) return null;
    const name = (b.getAttribute("aria-label") || b.title || "").trim();
    if (location.hostname === "chatgpt.com") {
      if (b.dataset.testid === "copy-turn-action-button") return b;
      return /^(复制|Copy|复制回答|Copy response)$/i.test(name) &&
        b.closest('[data-talvt-turn-state], [data-message-author-role="assistant"], [data-testid^="conversation-turn-"]') ? b : null;
    }
    return (/^(复制|复制回答|复制回复|Copy|Copy response|Copy answer)$/i.test(name) || b.closest("copy-button")) &&
      (b.closest("model-response, message-actions, response-container, copy-button") ||
        /^(复制回答|复制回复|Copy response|Copy answer)$/i.test(name)) ? b : null;
  }
  Object.defineProperty(globalThis,"__relayCommon",{
    value:Object.freeze({VERSION,SITES,LIMITS,validImages,siteForUrl,log,responseCopyButton}),
    configurable:false,writable:false
  });
})();
