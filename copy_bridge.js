/* 原生复制桥接：只在 MAIN world 执行，不调用扩展权限 API。 */
(() => {
  "use strict";
  // 页面主执行环境：仅捕获用户点击原生回答复制按钮后的写入，不读取系统剪贴板。
  const {LIMITS, responseCopyButton} = globalThis.__relayCommon;
  const copyEvent = "edge-group-relay:native-copy";
  let pending = null;
  let legacy = null;

  window.addEventListener("click", event => {
    pending = event.isTrusted && responseCopyButton(event)
      ? {expires: Date.now() + LIMITS.copyWindow} : null;
  }, true);
  const active = () => pending && Date.now() <= pending.expires ? pending : null;
  function publish(ticket, text) {
    if (!ticket || ticket !== active() || typeof text !== "string" || !text.trim()) return;
    pending = null;
    window.dispatchEvent(new CustomEvent(copyEvent, {detail:{text}}));
  }
  // 保留原生方法的参数、返回值及 Promise 对象，不改变复制结果。
  function wrap(proto, key, observer) {
    if (!proto || typeof proto[key] !== "function") return;
    const native = proto[key];
    try {
      proto[key] = function(...args) {
        return observer.call(this, native, args);
      };
    } catch { /* API 不可修改时保留原生行为。 */ }
  }
  function afterSuccess(result, action) {
    Promise.resolve(result).then(action, () => {}).catch(() => {});
  }
  const clipboardProto = globalThis.Clipboard?.prototype;
  wrap(clipboardProto, "writeText", function(native, args) {
    const ticket = active();
    const result = Reflect.apply(native, this, args);
    if (ticket && typeof args[0] === "string") {
      afterSuccess(result, () => publish(ticket, args[0]));
    }
    return result;
  });
  wrap(clipboardProto, "write", function(native, args) {
    const ticket = active();
    const result = Reflect.apply(native, this, args);
    if (ticket) afterSuccess(result, async () => {
      for (const item of args[0] || []) {
        if (!item.types?.includes("text/plain")) continue;
        const text = await (await item.getType("text/plain")).text();
        if (text.trim()) { publish(ticket, text); break; }
      }
    });
    return result;
  });
  // 兼容旧式 execCommand(copy) 中的文本写入事件。
  wrap(globalThis.DataTransfer?.prototype, "setData", function(native, args) {
    const result = Reflect.apply(native, this, args);
    if (legacy && /^(text\/plain|text)$/i.test(args[0]) && typeof args[1] === "string") {
      legacy.text = args[1];
    }
    return result;
  });
  wrap(Document.prototype, "execCommand", function(native, args) {
    const ticket = active();
    if (!ticket || String(args[0]).toLowerCase() !== "copy") {
      return Reflect.apply(native, this, args);
    }
    const transaction = {text:null};
    const previous = legacy;
    legacy = transaction;
    try {
      const result = Reflect.apply(native, this, args);
      if (result) queueMicrotask(() => publish(ticket, transaction.text));
      return result;
    } finally { legacy = previous; }
  });
})();
