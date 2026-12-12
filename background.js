/* 后台服务：同组路由、截图裁剪及消息转发。所有数据仅在内存中处理。 */
"use strict";
importScripts("common.js");
const {VERSION, siteForUrl, validImages, log, RelayError, reportFailure} = globalThis.__relayCommon;
const audit = (level,event,data) => log("background",level,event,data);
const locks = new Set();
const captureLocks = new Set();
const captureGrants = new Map();
const CAPTURE_GRANT_MS = 5 * 60 * 1000;
let captureEpoch = 0;
// 任何标签切换、导航、窗口焦点变化都会使进行中的截图失效。
chrome.tabs.onActivated?.addListener(() => { captureEpoch++; });
chrome.tabs.onUpdated?.addListener((id, change) => {
  if (change.url || change.status === "loading") {
    captureEpoch++;
    captureGrants.delete(id);
  }
});
chrome.tabs.onRemoved?.addListener(id => { captureEpoch++; captureGrants.delete(id); });
chrome.windows?.onFocusChanged?.addListener(() => { captureEpoch++; });
chrome.action.onClicked.addListener(async tab => {
  if (!tab.id || !tab.url || !siteForUrl(tab.url)) return;
  captureGrants.set(tab.id,{url:tab.url,windowId:tab.windowId,until:Date.now()+CAPTURE_GRANT_MS});
  try { await chrome.tabs.sendMessage(tab.id, {type:"group-relay:capture-ready"}, {frameId:0}); }
  catch { /* 刷新页面后内容脚本才可用。 */ }
});

// sender.tab 是消息快照，路由和截图均以操作开始时的实时标签状态为准。
async function currentSource(sender, sourceUrl) {
  const site = siteForUrl(sender.url);
  if (!sender.tab?.id || sender.frameId !== 0 || !site || siteForUrl(sourceUrl) !== site)
    throw new RelayError("INVALID_SOURCE","无效的来源页面","source_check");
  const current = await chrome.tabs.get(sender.tab.id);
  if (current.url !== sourceUrl) throw new RelayError("SOURCE_CHANGED","来源页面已变化，请重新选择","source_check");
  if (current.groupId < 0) throw new RelayError("UNGROUPED","请先将 " + site.name + " 加入标签组","source_check");
  return current;
}

async function capture(region, sender, sourceUrl) {
  const epoch = captureEpoch;
  const tab = await currentSource(sender, sourceUrl);
  const grant = captureGrants.get(tab.id);
  if (!grant || grant.until < Date.now() || grant.url !== tab.url || grant.windowId !== tab.windowId)
    throw new RelayError("CAPTURE_GRANT_REQUIRED","请先点击 AI Tab Relay 图标授权当前标签截图（5分钟内有效）","capture_check");
  const {x,y,width,height,vw,vh} = region || {};
  if (![x,y,width,height,vw,vh].every(Number.isFinite) || x < 0 || y < 0 ||
      width < 20 || height < 20 || vw <= 0 || vh <= 0 ||
      x+width > vw+0.5 || y+height > vh+0.5) throw new RelayError("INVALID_REGION","无效截图范围","capture_check");
  if (captureLocks.has(tab.windowId)) throw new RelayError("CAPTURE_BUSY","正在截图，请稍后重试","capture_check");
  captureLocks.add(tab.windowId);
  let bitmap;
  try {
    const verify = async () => {
      const live = await chrome.tabs.get(tab.id);
      const win = await chrome.windows.get(tab.windowId);
      if (epoch !== captureEpoch || Date.now() > grant.until || captureGrants.get(tab.id) !== grant ||
          !live.active || !win.focused || live.windowId !== tab.windowId ||
          live.url !== tab.url || live.groupId < 0 || live.groupId !== tab.groupId)
        throw new RelayError("CAPTURE_SOURCE_CHANGED","来源标签页已切换或不在标签组，请重新复制","capture_check");
    };
    await verify();
    audit("info","capture_start");
    let screenshot;
    try { screenshot = await chrome.tabs.captureVisibleTab(tab.windowId,{format:"png"}); }
    catch { throw new RelayError("CAPTURE_GRANT_REQUIRED","请先点击 Edge 工具栏中的 AI Tab Relay图标，授权当前标签截图","capture_check"); }
    await verify();
    bitmap = await createImageBitmap(await (await fetch(screenshot)).blob());
    const sx = bitmap.width/vw, sy = bitmap.height/vh;
    if (Math.abs(sx/sy-1) > 0.04) throw new RelayError("CAPTURE_SCALE_CHANGED","截图比例发生变化，请重新复制","capture_check");
    const sw = Math.min(bitmap.width-Math.floor(x*sx),Math.ceil(width*sx));
    const sh = Math.min(bitmap.height-Math.floor(y*sy),Math.ceil(height*sy));
    const factor = Math.min(1,1600/Math.max(sw,sh));
    const canvas = new OffscreenCanvas(Math.max(1,Math.round(sw*factor)),Math.max(1,Math.round(sh*factor)));
    canvas.getContext("2d").drawImage(bitmap,Math.floor(x*sx),Math.floor(y*sy),sw,sh,0,0,canvas.width,canvas.height);
    const blob = await canvas.convertToBlob({type:"image/png"});
    await verify();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length > 2_200_000) throw new RelayError("CAPTURE_TOO_LARGE","单张截图过大，请缩小图形后重试","capture_check");
    let binary = "";
    for (let i=0;i<bytes.length;i+=32768) binary += String.fromCharCode(...bytes.subarray(i,i+32768));
    audit("info","capture_done");
    return {ok:true,image:"data:image/png;base64,"+btoa(binary)};
  } finally {
    bitmap?.close();
    captureLocks.delete(tab.windowId);
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.type === "group-relay:capture") {
    if (message.version !== VERSION) { respond(reportFailure(audit,"capture_rejected",new RelayError("VERSION_MISMATCH","扩展已更新，请刷新页面"),"capture_check")); return; }
    capture(message.region,sender,message.sourceUrl).then(respond,error=>{ respond(reportFailure(audit,"capture_rejected",error,"capture")); });
    return true;
  }
  if (message?.type !== "group-relay:send") return;
  relay(message, sender).then(respond, error => { respond(reportFailure(audit,"relay_rejected",error,"route_lookup")); });
  return true;
});

async function relay(message, sender) {
  const site = siteForUrl(sender.url);
  if (message.version !== VERSION) throw new RelayError("VERSION_MISMATCH","扩展已更新，请刷新来源页面","source_check");
  if (typeof message.text !== "string" || !message.text.trim()) throw new RelayError("EMPTY_TEXT","没有选中文本","source_check");
  const images = message.images ?? [];
  if (!validImages(images))
    throw new RelayError("INVALID_IMAGES","无效或过大的截图附件","source_check");
  const started = Date.now();
  const current = await currentSource(sender, message.sourceUrl);
  const route = {windowId:current.windowId,groupId:current.groupId,url:"https://"+site.target+"/*"};
  const targets = await chrome.tabs.query(route);
  if (!targets.length) throw new RelayError("TARGET_MISSING","同组内没有 " + site.targetName + " 标签页","route_lookup");
  if (targets.length !== 1) throw new RelayError("TARGET_AMBIGUOUS","同组存在多个 " + site.targetName + "，请仅保留一个目标","route_lookup");
  const id = targets[0].id;
  if (locks.has(id)) throw new RelayError("TARGET_BUSY","正在发送，请稍后再试","route_lookup");
  locks.add(id);
  const requestId = crypto.randomUUID();
  let stage = "target_check";
  audit("info","relay_start",{id:requestId,site:site.name,target:site.targetName,chars:message.text.length,images:images.length});
  try {
    const target = targets[0];
    if (target.groupId !== current.groupId || target.windowId !== current.windowId ||
        !target.url?.startsWith("https://" + site.target + "/")) throw new RelayError("TARGET_CHANGED","目标标签页已变化");
    if (images.length && !current.active) throw new RelayError("SOURCE_CHANGED","来源标签页已变化");
    stage = "activate";
    await chrome.tabs.update(id, {active: true});
    stage = "handshake";
    // 仅在没有接收器时补注入；旧版本仍在响应时要求刷新，避免混用协议。
    let pong;
    try {
      pong = await chrome.tabs.sendMessage(id, {type:"group-relay:ping"}, {frameId:0});
    } catch {
      await chrome.scripting.executeScript({target:{tabId:id},files:["common.js","gpt_receiver.js"]});
      pong = await chrome.tabs.sendMessage(id, {type:"group-relay:ping"}, {frameId:0});
    }
    if (!pong?.ok || pong.version !== VERSION) throw new RelayError("VERSION_MISMATCH","目标页面脚本版本不一致，请刷新目标页面");
    // 激活及初始化可能耗时；发送前再次核对来源、目标的地址和组。
    stage = "route_recheck";
    const [liveSource, liveTarget, latestTargets] = await Promise.all([
      chrome.tabs.get(current.id),chrome.tabs.get(id),chrome.tabs.query(route)
    ]);
    if (liveSource.url !== current.url || liveSource.groupId !== current.groupId ||
        liveSource.windowId !== current.windowId || liveTarget.url !== target.url ||
        liveTarget.groupId !== current.groupId || liveTarget.windowId !== current.windowId || !liveTarget.active)
      throw new RelayError("ROUTE_CHANGED","来源或目标标签页已变化，未发送");
    stage = "deliver";
    if (latestTargets.length !== 1 || latestTargets[0].id !== id)
      throw new RelayError("TARGET_AMBIGUOUS","目标标签页已变化或不唯一，未发送");
    audit("info","route_ready",{id:requestId,elapsed:Date.now()-started});
    const result = await chrome.tabs.sendMessage(id, {
      type:"group-relay:receive", version:VERSION, id:requestId, targetUrl:target.url, text:message.text, images
    }, {frameId:0});
    if (!result?.ok) {
      if (!result?.code) throw new Error("Invalid receiver response");
      audit("info","relay_rejected",{id:requestId,stage:result.stage,code:result.code,elapsed:Date.now()-started});
      return result;
    }
    audit("info",result.unconfirmed ? "relay_unconfirmed" : "relay_done",{id:requestId,elapsed:Date.now()-started});
    return result;
  } catch (error) {
    return reportFailure(audit,"relay_rejected",error,stage,{id:requestId,elapsed:Date.now()-started});
  } finally {
    locks.delete(id);
  }
}
