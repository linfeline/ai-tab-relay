/* 公共协议、平台配置与脱敏日志。后台和两个页面执行环境分别加载。 */
(() => {
  "use strict";
  if (globalThis.__relayCommon) return;
  const VERSION = "0.2.3";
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
  class RelayError extends Error {
    constructor(code, message, stage) {
      super(message);
      this.code = code;
      this.stage = stage;
    }
  }
  // 业务拒绝保留固定提示；未知异常不记录原始异常内容（可能包含网址或正文）。
  function failure(error, stage) {
    return error instanceof RelayError
      ? {ok:false,error:error.message,code:error.code,stage:error.stage || stage}
      : {ok:false,error:"扩展内部异常，请查看诊断日志",code:"INTERNAL_ERROR",stage};
  }
  function reportFailure(audit, event, error, stage, data = {}) {
    const result = failure(error, stage);
    audit(result.code === "INTERNAL_ERROR" ? "error" : "info",event,
      {...data,code:result.code,stage:result.stage});
    return result;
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
    console[fn]("[AI Tab Relay] " + JSON.stringify(safe));
  }
  // 所有原生复制控件（回答、代码块、消息、链接等）共享识别逻辑。
  function copyButton(event) {
    const path = event.composedPath();
    const b = path.find(node => node instanceof HTMLButtonElement ||
      node?.getAttribute?.("role") === "button" || node?.getAttribute?.("role") === "menuitem" ||
      node?.tagName?.toLowerCase() === "copy-button");
    if (!b) return null;
    const name = [b.getAttribute("aria-label"), b.getAttribute("title"), b.dataset?.testid,
      b.getAttribute("mattooltip"), b.getAttribute("data-tooltip"), b.textContent?.trim()].filter(Boolean);
    return name.some(value=>/^(?:copy(?:$|[\s_-])|复制|拷贝)/i.test(value)) ||
      b.closest?.("copy-button") ? b : null;
  }
  // 只有整条回答复制可以附带其图形；代码块等复制必须保留原样。
  function responseCopyButton(event) {
    const b = copyButton(event);
    if (!b || b.closest?.("pre, code, code-block, .code-block, user-query, [data-message-author-role=user], [data-testid*=code-block]") ||
        /code|link|message|代码|链接|消息/i.test([b.dataset?.testid,b.getAttribute("aria-label"),b.title].join(" "))) return null;
    const name = (b.getAttribute("aria-label") || b.title || "").trim();
    if (location.hostname === "chatgpt.com") {
      if (b.dataset?.testid === "copy-turn-action-button") return b;
      return /^(复制|Copy|复制回答|Copy response)$/i.test(name) &&
        b.closest('[data-talvt-turn-state], [data-message-author-role="assistant"], [data-testid^="conversation-turn-"]') ? b : null;
    }
    return (/^(复制|复制回答|复制回复|Copy|Copy response|Copy answer)$/i.test(name) || b.closest("copy-button")) &&
      (b.closest("model-response, message-actions, response-container, copy-button") ||
        /^(复制回答|复制回复|Copy response|Copy answer)$/i.test(name)) ? b : null;
  }
  function sensitiveTarget(event) {
    return event.composedPath().some(node => node?.matches?.(
      'input[type="password"], input[autocomplete="one-time-code"], input[autocomplete="current-password"], input[autocomplete="new-password"]'));
  }
  function copyShortcut(event) {
    return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key?.toLowerCase() === "c";
  }
  function selectedText() {
    const el = document.activeElement;
    if (el?.matches?.('input[type="password"], input[autocomplete="one-time-code"], input[autocomplete="current-password"], input[autocomplete="new-password"]')) return "";
    if (el?.matches?.("input, textarea") && typeof el.selectionStart === "number" && typeof el.selectionEnd === "number")
      return el.value.slice(el.selectionStart,el.selectionEnd);
    return window.getSelection()?.toString() || "";
  }
  Object.defineProperty(globalThis,"__relayCommon",{
    value:Object.freeze({VERSION,SITES,LIMITS,validImages,siteForUrl,log,RelayError,reportFailure,copyButton,responseCopyButton,sensitiveTarget,copyShortcut,selectedText}),
    configurable:false,writable:false
  });
})();
