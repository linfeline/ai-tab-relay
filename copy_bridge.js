/* 原生复制桥接：只在 MAIN world 执行，不读取系统剪贴板。 */
(() => {
  "use strict";
  const {LIMITS, copyButton, sensitiveTarget, copyShortcut, selectedText} = globalThis.__relayCommon;
  const copyEvent = "edge-group-relay:native-copy";
  let pending = null, legacy = null, eventCopy = null;
  function arm(duration, mode) {
    pending = {expires:Date.now()+duration,mode};
    return pending;
  }
  // 已知复制控件允许异步完成；未知控件仅短暂关联真正成功的写入。
  window.addEventListener("click", event => {
    pending = null;
    if (event.isTrusted && !sensitiveTarget(event))
      arm(copyButton(event)?LIMITS.copyWindow:1000,"click");
  }, true);
  window.addEventListener("keydown", event => {
    if (!event.isTrusted) return;
    pending = null;
    if (copyShortcut(event) && !sensitiveTarget(event)) arm(LIMITS.copyWindow,"keyboard");
  }, true);
  const active = () => pending && Date.now() <= pending.expires ? pending : null;
  function publish(ticket, text) {
    if (!ticket || ticket !== active() || typeof text !== "string" || !text.trim()) return;
    pending = null;
    window.dispatchEvent(new CustomEvent(copyEvent,{detail:{text,mode:ticket.mode}}));
  }
  // 真正的 copy 事件覆盖键盘、右键菜单及旧式复制。事件内 setData 优先，
  // 默认浏览器复制则使用本次选区；不主动访问剪贴板。
  window.addEventListener("copy", event => {
    if (!event.isTrusted || sensitiveTarget(event)) return;
    const ticket = active() || arm(LIMITS.copyWindow,"copy");
    const transaction = {ticket,text:null,transfer:event.clipboardData};
    eventCopy = transaction;
    let selection = "";
    try { selection = selectedText(); } catch {}
    // 等事件传播结束，避免在网页 copy 处理器运行前读取默认选区。
    const fromLegacy = !!legacy;
    setTimeout(() => {
      if (eventCopy === transaction) eventCopy = null;
      if (fromLegacy) return;
      const value = transaction.text || (!event.defaultPrevented ? selection : "");
      if (value) publish(ticket,value);
    },0);
  },true);
  function wrap(proto,key,observer) {
    if (!proto || typeof proto[key] !== "function") return;
    const native = proto[key];
    try { proto[key] = function(...args){ return observer.call(this,native,args); }; }
    catch { /* API 不可修改时保持原行为。 */ }
  }
  function afterSuccess(result,action) {
    Promise.resolve(result).then(action,()=>{}).catch(()=>{});
  }
  const clipboardProto = globalThis.Clipboard?.prototype;
  wrap(clipboardProto,"writeText",function(native,args) {
    const ticket = active();
    const result = Reflect.apply(native,this,args);
    if (ticket && typeof args[0] === "string") afterSuccess(result,()=>publish(ticket,args[0]));
    return result;
  });
  wrap(clipboardProto,"write",function(native,args) {
    const ticket = active();
    const result = Reflect.apply(native,this,args);
    if (ticket) afterSuccess(result,async()=>{
      for (const item of args[0] || []) {
        if (!item.types?.includes("text/plain")) continue;
        const text = await (await item.getType("text/plain")).text();
        if (text.trim()) {publish(ticket,text);break;}
      }
    });
    return result;
  });
  wrap(globalThis.DataTransfer?.prototype,"setData",function(native,args) {
    const result = Reflect.apply(native,this,args);
    if (/^(text\/plain|text)$/i.test(args[0]) && typeof args[1] === "string") {
      if (legacy) legacy.text = args[1];
      if (eventCopy?.transfer === this) eventCopy.text = args[1];
    }
    return result;
  });
  wrap(Document.prototype,"execCommand",function(native,args) {
    const ticket = active();
    if (!ticket || String(args[0]).toLowerCase() !== "copy") return Reflect.apply(native,this,args);
    const transaction = {text:null};
    const previous = legacy;
    legacy = transaction;
    let selection = "";
    try { selection = selectedText(); } catch {}
    try {
      const result = Reflect.apply(native,this,args);
      if (result) queueMicrotask(()=>publish(ticket,transaction.text || selection));
      return result;
    } finally {legacy = previous;}
  });
})();
