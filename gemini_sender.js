/* 双平台发送端：划词、原生复制、胶囊界面与可选截图。 */
(() => {
  "use strict";
  const {VERSION, LIMITS, copyButton, responseCopyButton, sensitiveTarget, copyShortcut, selectedText, log, RelayError, reportFailure} = globalThis.__relayCommon;
  const audit = (level,event,data) => log("sender",level,event,data);
  if (globalThis.__edgeGroupRelaySender) return;
  globalThis.__edgeGroupRelaySender = true;
  const targetName = location.hostname === "chatgpt.com" ? "Gemini" : "GPT";
  const label = "发给同组 " + targetName;
  let capsule = null, busy = false, toastTimer, copyPending = null;
  let lastPointer = {x:16,y:16};
  const copyEvent = "edge-group-relay:native-copy";

  function hide() { capsule?.remove(); capsule = null; }
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id === chrome.runtime.id && message?.type === "group-relay:capture-ready")
      notify("当前标签截图已授权（5分钟内有效）");
  });
  function notify(text) {
    document.getElementById("edge-group-relay-notice")?.remove();
    clearTimeout(toastTimer);
    const el = document.createElement("div");
    el.id = "edge-group-relay-notice";
    el.textContent = text;
    Object.assign(el.style, {
      position:"fixed",bottom:"24px",left:"50%",transform:"translateX(-50%)",
      padding:"10px 18px",background:"#303030",color:"#fff",borderRadius:"12px",
      zIndex:"2147483647",font:"14px Arial,sans-serif",boxShadow:"0 4px 16px #0003"
    });
    document.body.append(el);
    toastTimer = setTimeout(() => el.remove(), 4500);
  }
  document.addEventListener("pointerdown", e => {
    if (!capsule || !e.composedPath().includes(capsule)) {
      hide();
      copyPending = null;
      if (e.isTrusted) lastPointer = {x:e.clientX,y:e.clientY};
    }
  }, true);
  document.addEventListener("scroll", hide, true);
  window.addEventListener("resize", hide);
  document.addEventListener("keydown", e => {
    if (!e.isTrusted) return;
    if (e.key === "Escape") { hide(); copyPending = null; return; }
    if (copyShortcut(e) && !sensitiveTarget(e) && !busy) {
      hide();
      armCopy(selectionRect(),null,LIMITS.copyWindow);
    } else copyPending = null;
  }, true);
  function selectionRect() {
    const selection = window.getSelection();
    const rect = selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).getBoundingClientRect();
    if (rect && (rect.width || rect.height)) return rect;
    const focused = document.activeElement;
    if (focused?.matches?.("input, textarea, [contenteditable=true]")) return focused.getBoundingClientRect();
    return {left:lastPointer.x,bottom:lastPointer.y,width:0,height:0};
  }
  function armCopy(rect, root, ttl) {
    const pending = {rect,root,expires:Date.now()+ttl,url:location.href};
    copyPending = pending;
    setTimeout(()=>{if(copyPending===pending) copyPending=null;},ttl);
    return pending;
  }
  document.addEventListener("mouseup", e => {
    if (!e.isTrusted || e.button !== 0 || busy || sensitiveTarget(e) ||
        (capsule && e.composedPath().includes(capsule))) return;
    hide();
    const text = selectedText();
    if (!text?.trim()) return;
    showCapsule(text,selectionRect(),false);
  });
  window.addEventListener("click", e => {
    if (!e.isTrusted || busy || sensitiveTarget(e) || (capsule && e.composedPath().includes(capsule))) return;
    const b = copyButton(e);
    const answer = responseCopyButton(e);
    if (b) hide();
    // Unknown copy controls can still call the native clipboard API.
    const rect = b?.getBoundingClientRect() || {left:e.clientX,bottom:e.clientY};
    armCopy(rect,answer ? answerRoot(answer) : null,b ? LIMITS.copyWindow : 1000);
  }, true);
  function acceptCopy(pending,text) {
    if (!pending || busy || Date.now()>pending.expires || pending.url!==location.href ||
        typeof text!=="string" || !text.trim()) return;
    if (copyPending===pending) copyPending=null;
    // 代码、消息、链接及普通复制原样转发；仅整条回答保留原有 Markdown 清理。
    const needsCleaning = /[&\\]/.test(text);
    const value = pending.root && needsCleaning ? cleanMarkdown(text,pending.root.innerText || "") : text;
    const visuals = visualNodes(pending.root);
    audit("info","native_copy",{chars:value.length,images:visuals.length});
    showCapsule(value,pending.rect,true,visuals);
  }
  window.addEventListener(copyEvent, e => acceptCopy(copyPending,e.detail?.text));
  document.addEventListener("copy", e => {
    if (!e.isTrusted || busy || sensitiveTarget(e)) return;
    const pending = copyPending || armCopy(selectionRect(),null,LIMITS.copyWindow);
    hide();
    const selection = selectedText();
    // 等待 MAIN world 对实际复制文本的捕获；未取消的浏览器默认复制才用选区回退。
    setTimeout(()=>{
      if(copyPending!==pending) return;
      let text = "";
      try { text = e.clipboardData?.getData("text/plain") || ""; } catch {}
      if (!text && !e.defaultPrevented) text=selection;
      acceptCopy(pending,text);
    },16);
  },true);
  function answerRoot(button) {
    if (location.hostname === "chatgpt.com") {
      const root = button.closest('[data-talvt-turn-state], [data-testid^="conversation-turn-"]');
      return root?.querySelector('[data-final-response], [data-chatgpt-assistant-response], [data-message-author-role="assistant"]') || null;
    }
    return button.closest('model-response') || button.closest('response-container')?.querySelector('model-response, message-content') || null;
  }
  function cleanMarkdown(raw, rendered) {
    // 原生 Markdown 优先；仅在可见文字佐证时清理重复转义，保护代码及公式。
    let fence = null, inMath = false;
    const flat = s => s.replace(/\s+/g, " ").trim();
    const visible = flat(rendered);
    const decode = s => s.replace(/&(amp|lt|gt|quot|apos|nbsp|#39|#34|#160|#x27|#x22|#xA0);/gi, entity => {
      const t = document.createElement("textarea");
      t.innerHTML = entity;
      return t.value;
    });
    return raw.replace(/\r\n?/g, "\n").split("\n").map(line => {
      const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
      if (f) {
        if (!fence) fence = f[1];
        else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
        return line;
      }
      if (/^\s*\$\$/.test(line)) {
        if ((line.match(/\$\$/g) || []).length % 2) inMath = !inMath;
        return line;
      }
      if (fence || inMath || /^( {4}|\t)/.test(line) ||
          /[`$]|https?:|!?(?:\[.*\]\()|^\s*</.test(line)) return line;
      // 仅移除一层有显示证据的冗余转义，不破坏有效 Markdown 转义。
      const candidate = decode(line).replace(/\\\\([*_[\]#|!+.-])/g, "\\$1");
      if (candidate === line) return line;
      const display = v => flat(v.replace(/^\s{0,3}(?:#{1,6}\s+|[-+*]\s+|>\s*|\d+[.)]\s+)/, "")
        .replace(/\\([*_[\]#|!+.-])/g, "$1"));
      const before = display(line), after = display(candidate);
      return after.length >= 4 && before !== after && visible.includes(after) &&
        !visible.includes(before) ? candidate : line;
    }).join("\n");
  }
  function visualNodes(root) {
    if (!root) return [];
    const nodes = [...root.querySelectorAll('svg, canvas, iframe, [role="img"], [data-testid*="chart" i], [data-testid*="visualization" i], [data-testid*="widget" i]')];
    const candidates = nodes.filter(node => {
      const r = node.getBoundingClientRect();
      return r.width >= 120 && r.height >= 60 && !node.closest('button, pre, code, [data-markdown-copy="exclude"]') &&
        getComputedStyle(node).visibility !== "hidden";
    });
    return candidates.filter(node => !candidates.some(other => other !== node && other.contains(node))).slice(0, LIMITS.images);
  }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function captureVisuals(nodes, sourceUrl) {
    const images = [];
    for (const node of nodes) {
      if (!node.isConnected) throw new RelayError("VISUAL_CHANGED","回答组件已变化，请重新复制","capture");
      node.scrollIntoView({block:"center", inline:"nearest", behavior:"instant"});
      await sleep(550);
      const r = node.getBoundingClientRect();
      const vw = innerWidth, vh = innerHeight;
      const x = Math.max(0, r.left), y = Math.max(0, r.top);
      const width = Math.min(vw, r.right)-x, height = Math.min(vh, r.bottom)-y;
      if (visualViewport?.scale !== 1 || width < r.width-2 || height < r.height-2)
        throw new RelayError("VISUAL_OUTSIDE_VIEW","图形超过可见区域，请缩小页面后重新复制","capture");
      // 检查九个采样点，阻止明显遮挡的截图；最终仍须人工预览确认。
      const points = [0.1,0.5,0.9];
      for (const fx of points) for (const fy of points) {
        const hit = document.elementFromPoint(x+width*fx,y+height*fy);
        if (!hit || (hit !== node && !node.contains(hit))) throw new RelayError("VISUAL_OBSCURED","图形被遮挡，请关闭浮窗后重试","capture");
      }
      const result = await chrome.runtime.sendMessage({type:"group-relay:capture",version:VERSION,sourceUrl,
        region:{x,y,width,height,vw,vh}});
      if (!result?.ok) {
        if (!result?.code) throw new Error("Invalid capture response");
        throw new RelayError(result.code,result.error,result.stage);
      }
      images.push(result.image);
    }
    return images;
  }
  // 截图必须先由用户预览并确认；预览关闭、导航或超时均取消发送。
  function confirmImages(images, sourceUrl) {
    return new Promise(resolve => {
      const host = document.createElement("div");
      Object.assign(host.style,{position:"fixed",inset:"0",zIndex:"2147483647"});
      const shadow = host.attachShadow({mode:"closed"});
      const overlay = document.createElement("div");
      Object.assign(overlay.style,{position:"absolute",inset:"0",background:"#0009",display:"grid",placeItems:"center"});
      const panel = document.createElement("div");
      Object.assign(panel.style,{background:"#fff",color:"#202124",padding:"20px",borderRadius:"14px",
        maxWidth:"min(720px,90vw)",maxHeight:"85vh",overflow:"auto",font:"14px Arial,sans-serif"});
      const title = document.createElement("p");
      title.textContent = "预览截图：确认没有私人信息或无关内容后，发送给同组 " + targetName;
      panel.append(title);
      for (const image of images) {
        const img = document.createElement("img");
        img.src = image;
        img.alt = "待发送截图";
        Object.assign(img.style,{display:"block",maxWidth:"100%",maxHeight:"45vh",margin:"10px auto",objectFit:"contain"});
        panel.append(img);
      }
      const actions = document.createElement("div");
      Object.assign(actions.style,{display:"flex",gap:"10px",justifyContent:"flex-end"});
      let done = false;
      const finish = value => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        document.removeEventListener("visibilitychange",onVisibility);
        window.removeEventListener("keydown",onKey,true);
        host.remove();
        resolve(value && location.href === sourceUrl && document.visibilityState === "visible");
      };
      const onVisibility = () => { if (document.hidden) finish(false); };
      const onKey = e => { if (e.key === "Escape") finish(false); };
      for (const [name,value] of [["取消",false],["确认附图发送",true]]) {
        const btn = document.createElement("button");
        btn.type = "button"; btn.textContent = name;
        Object.assign(btn.style,{padding:"9px 14px",border:"1px solid #ddd",borderRadius:"8px",cursor:"pointer",
          color:value?"#fff":"#202124",background:value?"#1769d1":"#fff"});
        btn.addEventListener("click",e=>{ if (e.isTrusted) finish(value); });
        actions.append(btn);
      }
      panel.append(actions); overlay.append(panel); shadow.append(overlay);
      const timer = setTimeout(()=>finish(false),60000);
      document.addEventListener("visibilitychange",onVisibility);
      window.addEventListener("keydown",onKey,true);
      document.body.append(host);
    });
  }
  function showCapsule(text, rect, fromCopy, visuals = []) {
    const sourceUrl = location.href;
    hide();
    capsule = document.createElement("div");
    capsule.id = "edge-group-relay-capsule";
    Object.assign(capsule.style, {position:"fixed",zIndex:"2147483647",left:"0px",top:"0px"});
    const shadow = capsule.attachShadow({mode:"closed"});
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label",label);
    button.innerHTML = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 10 4 5m0 0 5-5" transform="translate(1 5)"/><path d="M5 10h8a6 6 0 0 1 6 6v3"/></svg><span></span>';
    button.querySelector("span").textContent = label;
    Object.assign(button.style,{
      all:"initial",display:"inline-flex",alignItems:"center",gap:"8px",
      padding:"10px 15px",whiteSpace:"nowrap",cursor:"pointer",color:"#1f1f1f",
      font:"500 14px/20px Arial, sans-serif",background:"#ffffff",
      borderRadius:"9999px",border:"1px solid rgba(0,0,0,0.08)",
      boxShadow:"0 4px 16px rgba(0,0,0,0.14)",boxSizing:"border-box"
    });
    button.addEventListener("pointerdown", ev => { ev.preventDefault(); ev.stopPropagation(); });
    async function send(ev, withImages) {
      ev.preventDefault(); ev.stopPropagation();
      if (!ev.isTrusted) return;
      hide();
      copyPending=null;
      if (busy) return;
      busy = true;
      try {
        if (location.href !== sourceUrl) throw new RelayError("SOURCE_CHANGED","来源页面已变化，请重新选择","source_check");
        const images = withImages ? await captureVisuals(visuals, sourceUrl) : [];
        if (images.length && !await confirmImages(images,sourceUrl)) return;
        if (location.href !== sourceUrl || document.hidden) throw new RelayError("SOURCE_CHANGED","来源页面已变化，请重新选择","source_check");
        audit("info","send_requested",{mode:fromCopy?"copy":"selection",chars:text.length,images:images.length});
        const result = await chrome.runtime.sendMessage({type:"group-relay:send",version:VERSION,sourceUrl,text,images});
        if (!result?.ok) {
          if (!result?.code) throw new Error("Invalid relay response");
          audit("info","send_rejected",{code:result.code,stage:result.stage});
          notify(result.error + "（" + result.code + "）");
        }
        else if (result.unconfirmed) notify("已触发发送，请在目标页面确认，勿重复发送");
      } catch (error) {
        const result = reportFailure(audit,"send_failed",error,"send_request");
        notify(result.error + "（" + result.code + "）");
      }
      finally { busy = false; }
    }
    button.addEventListener("click", ev => send(ev, false));
    const group = document.createElement("div");
    Object.assign(group.style, {display:"flex", gap:"6px", alignItems:"center"});
    group.append(button);
    if (visuals.length) {
      const rich = button.cloneNode(true);
      rich.querySelector("span").textContent = "附图发送 (" + visuals.length + ")";
      rich.setAttribute("aria-label", "附图发送");
      rich.title = "先点击扩展图标授权当前标签截图，再发送当前回答的图形";
      rich.addEventListener("pointerdown", ev => { ev.preventDefault(); ev.stopPropagation(); });
      rich.addEventListener("click", ev => send(ev, true));
      group.append(rich);
    }
    shadow.append(group);
    document.body.append(capsule);
    const size = group.getBoundingClientRect();
    capsule.style.left = Math.max(8, Math.min(rect.left, innerWidth-size.width-8)) + "px";
    const below = rect.bottom + (fromCopy ? 8 : 54);
    capsule.style.top = Math.max(8, Math.min(below, innerHeight-size.height-8)) + "px";
  }
})();
