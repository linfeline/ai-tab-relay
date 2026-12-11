/* 双平台接收端：编辑器写入、完整内容校验、附件验证和单次提交。 */
(() => {
  "use strict";
  const {VERSION, validImages, log} = globalThis.__relayCommon;
  const audit = (level,event,data) => log("receiver",level,event,data);
  if (globalThis.__edgeGroupRelayReceiver) return;
  globalThis.__edgeGroupRelayReceiver = true;
  let busy = false;
  const gemini = location.hostname === "gemini.google.com";
  const siteName = gemini ? "Gemini" : "ChatGPT";
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = el => el && el.getClientRects().length > 0;
  const editor = () => (gemini
    ? [...document.querySelectorAll('.ql-editor[contenteditable="true"][role="textbox"]')]
    : [document.querySelector("#prompt-textarea"),
       ...document.querySelectorAll('[data-composer-markdown][contenteditable="true"], main .ProseMirror[contenteditable="true"][role="textbox"]')]
  ).find(el => visible(el) && (el.isContentEditable || el.matches("textarea,input")));
  // 根据逻辑段落重建文本，避免 innerText 受到 CSS 段落间距影响。
  function logicalText(root) {
    const blocks = new Set(["P", "DIV", "LI", "PRE", "BLOCKQUOTE",
      "H1", "H2", "H3", "H4", "H5", "H6"]);
    const lines = [];
    let inline = "";
    function content(node) {
      if (node.nodeType === 3) return node.nodeValue || "";
      if (node.nodeType !== 1) return "";
      if (node.classList?.contains("ProseMirror-widget") ||
          node.classList?.contains("ProseMirror-trailingBreak") ||
          node.hasAttribute("data-inline-url-icon")) return "";
      if (node.tagName === "BR") return "\n";
      return Array.from(node.childNodes, content).join("");
    }
    for (const node of root.childNodes) {
      if (node.nodeType === 1 && blocks.has(node.tagName)) {
        if (inline) { lines.push(inline); inline = ""; }
        // 编辑器的 <p><br></p> 占位符代表一个空行。
        lines.push(node.childNodes.length === 1 && node.firstChild?.nodeName === "BR"
          ? "" : content(node));
      } else {
        inline += content(node);
      }
    }
    if (inline) lines.push(inline);
    return lines.join("\n");
  }
  const readText = el => el.matches("textarea,input") ? el.value
    : logicalText(el);
  // 比较完整内容，只容忍空白差异；写入仍使用原始 Markdown。
  const normalize = text => (text || "").replace(/\s+/g, " ").trim();
  function matchesText(el, expected) {
    if (!el) return false;
    const want = normalize(expected);
    if (!want) return false;
    if (normalize(readText(el)) === want) return true;
    // 对嵌套结构，补用可见文本进行完整比较。
    return !el.matches("textarea,input") && normalize(el.innerText) === want;
  }
  function selectEditorContents(el) {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  function signalInput(el, text) {
    el.dispatchEvent(new InputEvent("input", {
      bubbles:true, inputType:"insertText", data:text
    }));
  }
  async function injectTextToEditor(el, text) {
    el.focus();
    if (el.matches("textarea,input")) {
      const proto = el.matches("textarea") ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,"value").set.call(el,text);
      signalInput(el,text);
      return;
    }
    selectEditorContents(el);
    // 双平台优先使用原生编辑事务。
    try { document.execCommand("insertText",false,text); } catch {}
    await sleep(120);
    el = editor() || el;
    // 仅在第一次完全没有写入时回退，避免重复插入。
    if (!normalize(readText(el)) && !normalize(el.innerText)) {
      if (gemini) {
        selectEditorContents(el);
        const data = new DataTransfer();
        data.setData("text/plain",text);
        el.dispatchEvent(new ClipboardEvent("paste",{
          clipboardData:data,bubbles:true,cancelable:true
        }));
        await sleep(120);
        el = editor() || el;
      }
      if (!normalize(readText(el)) && !normalize(el.innerText)) {
        const lines = text.split(/\r\n?|\n/).map(line => {
          const p = document.createElement("p");
          if (line) p.textContent = line;
          else p.append(document.createElement("br"));
          return p;
        });
        el.replaceChildren(...lines);
        signalInput(el,text);
      }
    }
  }
  const sendButton = () => Array.from(document.querySelectorAll(gemini
    ? 'button[aria-label="发送"], button[aria-label="Send message"], button[aria-label="Send"], button.send-button'
    : 'button[data-testid="send-button"], button#composer-submit-button, button[aria-label="Send prompt"], button[aria-label="发送提示词"], button[aria-label="发送"], button[aria-label="Send"]'
  )).find(el => visible(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true" &&
    !/stop|voice|停止|语音/i.test(el.getAttribute("aria-label") || "") &&
    el.getAttribute("data-testid") !== "stop-button");

  const generating = () => [...document.querySelectorAll(
    '[data-testid="stop-button"], button[aria-label*="停止"], button[aria-label*="Stop"]'
  )].some(visible);
  const submitted = text => gemini && [...document.querySelectorAll('user-query .query-text, user-query .query-text-line, user-query')]
    .some(node => normalize(node.innerText || node.textContent || "") === normalize(text));

  function showError(text) {
    const el = document.createElement("div");
    el.setAttribute("role","status");
    el.textContent = "AI Tab Relay：" + text;
    Object.assign(el.style,{position:"fixed",bottom:"24px",left:"50%",transform:"translateX(-50%)",
      padding:"10px 18px",background:"#303030",color:"#fff",borderRadius:"12px",
      zIndex:"2147483647",font:"14px Arial,sans-serif",boxShadow:"0 4px 16px #0003"});
    document.body.append(el);
    setTimeout(() => el.remove(), 5000);
  }
  const imageInput = () => [...document.querySelectorAll('input[type="file"]')].find(el => gemini
    ? el.accept === "image/*,video/*" && !el.disabled
    : /^(附加文件|Attach files|Add files)$/i.test(el.getAttribute("aria-label") || "") && !el.disabled)
    || (!gemini ? [...document.querySelectorAll('input[type="file"]')].find(el =>
      /^(添加照片|Add photos|附加照片或视频|Attach photos or videos)$/i.test(el.getAttribute("aria-label") || "") && !el.disabled) : null);
  const attachmentArea = () => gemini
    ? [...document.querySelectorAll(".attachment-preview-wrapper")].filter(visible).flatMap(el => [...el.children])
    : [...document.querySelectorAll('.composer-attachment-surface[role="button"]')].filter(visible);
  const attachmentReady = (names) => {
    if (gemini) {
      const area = attachmentArea();
      // 空附件容器或发送按钮可用，不代表附件已上传。
      return area.length > 0 && names.every(name => area.some(el =>
        [el,...el.querySelectorAll("[title],[aria-label],[alt]")].some(n =>
          [n.title,n.getAttribute("aria-label"),n.getAttribute("alt"),n.textContent?.trim()].some(v=>v === name))));
    }
    return names.every(name => attachmentArea().some(el =>
      el.getAttribute("aria-label") === name && !!el.querySelector("img") &&
      !el.querySelector('[role="progressbar"], [aria-busy="true"]')));
  };
  async function attachImages(images) {
    if (!images.length) return [];
    const input = imageInput();
    if (!input) throw new Error("未找到图片上传入口，未自动发送");
    const stamp = Date.now();
    const files = await Promise.all(images.map(async (data,i) => {
      const blob = await (await fetch(data)).blob();
      if (blob.type !== "image/png") throw new Error("截图格式无效");
      return new File([blob], "group-relay-"+stamp+"-"+(i+1)+".png", {type:"image/png"});
    }));
    if (attachmentArea().length) throw new Error("目标已有附件，未自动覆盖");
    const dt = new DataTransfer();
    files.forEach(file=>dt.items.add(file));
    input.files = dt.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));
    const names = files.map(file=>file.name);
    const deadline = Date.now()+18000;
    do {
      await sleep(250);
      if (attachmentReady(names) && ![...document.querySelectorAll('[role="progressbar"], [aria-busy="true"]')]
          .some(el=>visible(el)&&el.closest('.attachment-preview-wrapper, .composer-attachment-surface')))
        return names;
    } while (Date.now() < deadline);
    throw new Error("图片附件未确认，文本已保留，请检查附件后手动发送");
  }
  async function submit(text, images = [], requestId) {
    if (busy) throw new Error("正在处理上一条文本");
    busy = true;
    const started = Date.now();
    let stage = "editor_check";
    audit("info","receive_start",{id:requestId,site:siteName,chars:text.length,images:images.length});
    try {
      let el;
      for (let i=0; i<40 && !(el=editor()); i++) await sleep(100);
      if (!el) throw new Error("未找到 " + siteName + " 输入框");
      if (normalize(readText(el)) || (!el.matches("textarea,input") && normalize(el.innerText)) || attachmentArea().length)
        throw new Error("目标已有草稿或附件，未覆盖或发送");
      if (generating()) throw new Error(siteName + " 正在生成，请稍后再试");
      stage = "inject";
      await injectTextToEditor(el, text);
      await sleep(gemini ? 350 : 150);
      stage = "verify_text";
      if (!matchesText(editor(), text))
        throw new Error("输入内容校验失败，未自动发送");
      audit("info","text_verified",{id:requestId,chars:text.length});
      stage = "attachments";
      const names = await attachImages(images);
      if (names.length) audit("info","attachments_verified",{id:requestId,images:names.length});
      stage = "send_check";
      let button;
      for (let i=0; i<40 && !(button=sendButton()); i++) await sleep(100);
      if (!button) throw new Error("发送按钮不可用，文本已保留");
      if (!matchesText(editor(), text)) throw new Error("输入内容校验失败，未自动发送");
      if (names.length && !attachmentReady(names)) throw new Error("附件状态变化，未自动发送");
      if (generating()) throw new Error(siteName + " 正在生成，未自动发送");
      const hadQuery = submitted(text);
      stage = "submit";
      button.click();
      audit("info","submit_clicked",{id:requestId});
      // 禁止重复提交；通过输入框、生成状态或新消息确认。
      const deadline = Date.now() + 15000;
      do {
        await sleep(200);
        const current = editor();
        if ((current && !normalize(readText(current)) &&
             (current.matches("textarea,input") || !normalize(current.innerText))) || generating() ||
            (!hadQuery && submitted(text))) {
          audit("info","submit_confirmed",{id:requestId,elapsed:Date.now()-started});
          return {ok:true};
        }
      } while (Date.now() < deadline);
      audit("warn","submit_unconfirmed",{id:requestId,elapsed:Date.now()-started});
      return {ok:true, unconfirmed:true};
    } catch(error) {
      audit("warn","receive_rejected",{id:requestId,stage,elapsed:Date.now()-started});
      throw error;
    } finally { busy = false; }
  }
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type === "group-relay:ping") { respond({ok:true,version:VERSION}); return; }
    if (message?.type !== "group-relay:receive" || typeof message.text !== "string" || !message.text.trim()) return;
    if (message.version !== VERSION) { respond({ok:false,error:"扩展已更新，请刷新目标页面"}); return; }
    const images = message.images ?? [];
    if (!validImages(images)) {
      respond({ok:false,error:"无效截图附件"}); return;
    }
    submit(message.text, images, message.id).then(respond, error => {
      showError(error.message);
      respond({ok:false,error:error.message});
    });
    return true;
  });
})();
