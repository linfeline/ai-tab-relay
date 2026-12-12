/* 测试使用模拟 DOM 与扩展 API，不访问网页、账号或剪贴板。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const {randomUUID} = require("node:crypto");
const read = name => fs.readFileSync(path.join(__dirname,"..",name),"utf8");
const manifest = JSON.parse(read("manifest.json"));
const silent = {info(){},warn(){},error(){}};
function context(extra = {}) {
  const ctx = vm.createContext({URL,console:silent,queueMicrotask,...extra});
  vm.runInContext(read("common.js"),ctx);
  return ctx;
}
test("清单版本、权限及脚本加载顺序",()=>{
  const c=context();
  assert.equal(c.__relayCommon.VERSION,manifest.version);
  assert.deepEqual(manifest.permissions.sort(),["activeTab","scripting","tabs"]);
  assert.deepEqual(manifest.host_permissions.sort(),["https://chatgpt.com/*","https://gemini.google.com/*"]);
  for(const item of manifest.content_scripts){
    assert.equal(item.js[0],"common.js");
    item.js.forEach(file=>assert.ok(read(file)));
  }
  assert.ok(read(manifest.background.service_worker));
  assert.ok(!c.__relayCommon.siteForUrl("https://chatgpt.com.example.org/"));
  assert.ok(!c.__relayCommon.siteForUrl("http://chatgpt.com/"));
});
test("日志不记录正文、网址、截图数据",()=>{
  const logs=[];
  const c=context({console:{info:(...v)=>logs.push(v)}});
  c.__relayCommon.log("test","info","event",{id:"abc",chars:42,text:"secret",url:"secret",image:"secret"});
  assert.ok(!JSON.stringify(logs).includes("secret"));
  assert.equal(logs[0].length,1);
  assert.equal(JSON.parse(logs[0][0].slice("[AI Tab Relay] ".length)).chars,42);
});
test("正常拒绝不产生警告，未知异常只记录脱敏诊断",()=>{
  const logs=[];
  const c=context({console:Object.fromEntries(["info","warn","error"].map(level=>[level,(line)=>logs.push({level,line})]))});
  const {log,RelayError,reportFailure}=c.__relayCommon;
  const audit=(level,event,data)=>log("test",level,event,data);
  const rejected=reportFailure(audit,"relay_rejected",new RelayError("UNGROUPED","请先分组","source_check"),"route_lookup");
  const unexpected=reportFailure(audit,"relay_rejected",new Error("private https://example.org/secret"),"deliver");
  assert.equal(rejected.code,"UNGROUPED");assert.equal(rejected.stage,"source_check");
  assert.equal(unexpected.code,"INTERNAL_ERROR");assert.equal(unexpected.stage,"deliver");
  assert.deepEqual(logs.map(l=>l.level),["info","error"]);
  for(const l of logs){const data=JSON.parse(l.line.slice("[AI Tab Relay] ".length));assert.equal(data.event,"relay_rejected");assert.ok(data.code);assert.ok(data.stage);}
  assert.ok(!JSON.stringify([logs,unexpected]).includes("secret"));
});
test("附件格式及数量限制",()=>{
  const {validImages}=context().__relayCommon;
  const png="data:image/png;base64,AAAA";
  assert.ok(validImages([png]));
  assert.ok(validImages([]));
  assert.ok(!validImages(Array(5).fill(png)));
  assert.ok(!validImages(["https://example.com/img.png"]));
  assert.ok(!validImages(["data:image/png;base64,"+"A".repeat(3_000_000)]));
});
for(const host of ["chatgpt.com","gemini.google.com"]){
  for(const mode of ["normal","ungrouped","missing","ambiguous","old","route_changed","bad_sender","old_source","missing_receiver","source_changed","late_ambiguous","joined","regrouped","left","moved_window","spa","stale_selection","api_failure","receiver_rejection"]){
    test("路由 "+host+" "+mode,async()=>{
      const targetHost=host==="chatgpt.com"?"gemini.google.com":"chatgpt.com";
      const group=["ungrouped","left"].includes(mode)?-1:7;
      const source={id:1,groupId:group,windowId:4,url:"https://"+host+"/",active:true};
      const target={id:2,groupId:group,windowId:4,url:"https://"+targetHost+"/",active:false};
      if(mode==="moved_window"){source.windowId=9;target.windowId=9;}
      if(mode==="spa")source.url+="new-conversation";
      let listener, sends=0, injected=0, ping=0, queried=0;
      const chrome={action:{onClicked:{addListener(){}}},runtime:{id:"test",onMessage:{addListener:f=>listener=f}},
        tabs:{get:async id=>({...id===1?source:target}),query:async opts=>{
          queried++; if(mode==="api_failure")throw Error("private URL https://example.org/secret"); assert.equal(opts.groupId,group);assert.equal(opts.windowId,source.windowId);
          assert.equal(opts.url,"https://"+targetHost+"/*");
          return mode==="missing"?[]:mode==="ambiguous"||(mode==="late_ambiguous"&&queried>1)?[target,{id:3}]:[target];
        },update:async()=>{source.active=false;target.active=true;},
        sendMessage:async(id,m)=>{
          if(m.type==="group-relay:ping"){
            ping++;
            if(mode==="missing_receiver"&&ping===1)throw Error("missing");
            if(mode==="route_changed")target.groupId=8;
            if(mode==="source_changed")source.groupId=8;
            return {ok:true,version:mode==="old"?"1.3.1":manifest.version};
          }
          if(mode==="receiver_rejection")return {ok:false,error:"目标已有草稿",code:"DRAFT_PRESENT",stage:"editor_check"};
          sends++;assert.equal(m.version,manifest.version);assert.equal(m.text,"完整测试文本");assert.equal(m.targetUrl,target.url);return{ok:true};
        }},scripting:{executeScript:async()=>{injected++;}}};
      const logs=[];
      const ctx=context({chrome,crypto:{randomUUID},importScripts(){},console:Object.fromEntries(["info","warn","error"].map(level=>[level,line=>logs.push({level,line})]))});
      vm.runInContext(read("background.js"),ctx);
      const msg={type:"group-relay:send",version:mode==="old_source"?"1.3.1":manifest.version,text:"完整测试文本",sourceUrl:mode==="stale_selection"?source.url+"old":source.url};
      const sender={id:mode==="bad_sender"?"other":"test",tab:{...source},frameId:0,url:source.url};
      if(mode==="joined")sender.tab.groupId=-1;
      if(mode==="regrouped")sender.tab.groupId=6;
      if(mode==="left")sender.tab.groupId=7;
      if(mode==="moved_window")sender.tab.windowId=4;
      if(mode==="spa"){sender.url="https://"+host+"/";sender.tab.url=sender.url;}
      if(mode==="bad_sender"){assert.equal(listener(msg,sender,()=>assert.fail("不应响应")),undefined);assert.equal(queried,0);return;}
      const r=await new Promise(resolve=>listener(msg,sender,resolve));
      const pass=["normal","missing_receiver","joined","regrouped","moved_window","spa"].includes(mode);
      assert.equal(r.ok,pass,JSON.stringify(r));assert.equal(sends,pass?1:0);
      assert.equal(injected,mode==="missing_receiver"?1:0);
      if(!pass){
        const codes={ungrouped:"UNGROUPED",left:"UNGROUPED",missing:"TARGET_MISSING",ambiguous:"TARGET_AMBIGUOUS",old:"VERSION_MISMATCH",old_source:"VERSION_MISMATCH",route_changed:"ROUTE_CHANGED",source_changed:"ROUTE_CHANGED",late_ambiguous:"TARGET_AMBIGUOUS",stale_selection:"SOURCE_CHANGED",api_failure:"INTERNAL_ERROR",receiver_rejection:"DRAFT_PRESENT"};
        assert.equal(r.code,codes[mode]);assert.ok(r.stage);
        assert.ok(logs.some(l=>l.line.includes('"code":"'+r.code+'"')));
        assert.deepEqual(logs.filter(l=>l.level!=="info").map(l=>l.level),mode==="api_failure"?["error"]:[]);
        assert.ok(!JSON.stringify([logs,r]).includes("secret"));
      }
    });
  }
}
for(const host of ["chatgpt.com","gemini.google.com"]){
  for(const mode of ["native","rendered","fallback","truncated","draft","disabled","old","delayed_text","delayed_button","page_changed","hidden",...(host.startsWith("gemini")?["paste"]:[])]){
    test("接收 "+host+" "+mode,async()=>{
      const raw="普通段落示例。**\n\n第二段正文示例\n\n| A | B |\n|---|---|\n\n  const a = 1; <x> &amp;";
      let listener,clicks=0,insertions=0,pastes=0,inputEvents=0,fallbackWrites=0,elapsed=0,clickedAt=-1;
      const loc={hostname:host,href:"https://"+host+"/synthetic"};
      const nodeText=value=>({nodeType:3,nodeValue:value});
      const node=(tag,text="")=>({nodeType:1,tagName:tag.toUpperCase(),nodeName:tag.toUpperCase(),childNodes:text?[nodeText(text)]:[],
        classList:{contains:()=>false},hasAttribute:()=>false,set textContent(s){this.childNodes=s?[nodeText(s)]:[]},append(n){this.childNodes.push(n)}});
      const e={isContentEditable:true,childNodes:[],innerText:"",getClientRects:()=>[{}],matches:()=>false,focus(){},
        replaceChildren(...nodes){fallbackWrites++;this.childNodes=nodes;this.innerText=nodes.map(p=>p.childNodes.map(n=>n.nodeValue||"").join("")).join("\n\n")},
        dispatchEvent(ev){if(ev.type==="paste"){pastes++;if(mode==="paste")fill(raw)}else if(ev.type==="input")inputEvents++}};
      function fill(s){e.childNodes=s.split("\n").map(t=>node("p",t));e.innerText=s.replace(/\n/g,"\n\n");}
      if(mode==="draft")fill("已有草稿");
      const button={get disabled(){return mode==="disabled" || (mode==="delayed_button" && elapsed<125);},getAttribute:()=>null,getClientRects:()=>[{}],click(){clicks++;clickedAt=elapsed;e.childNodes=[];e.innerText=""}};
      const document={querySelector:q=>q==="#prompt-textarea"?e:null,querySelectorAll(q){
        if(q.includes("contenteditable"))return[e];
        if(q.includes("send-button")||q.includes('button[aria-label="发送"]'))return[button];return[];
      },createRange:()=>({selectNodeContents(){}}),createElement:tag=>Object.assign(node(tag),{setAttribute(){},style:{},remove(){}}),body:{append(){}},
        execCommand(cmd,_unused,text){assert.equal(cmd,"insertText");assert.equal(text,raw);insertions++;
          if(["native","disabled","delayed_button","page_changed","hidden"].includes(mode))fill(raw.replace(/\n\n/g,"\n").replace(/  const/," const"));
          if(mode==="rendered"){e.childNodes=[node("div",raw.replace(/\n/g,""))];e.innerText=raw.replace(/\n/g,"\n\n");}
          if(mode==="truncated")fill(raw.slice(0,35));
          if(mode==="page_changed")loc.href+="?changed";
          if(mode==="hidden")document.hidden=true;
          return !["fallback","paste"].includes(mode);
        }};
      class InputEvent{constructor(type,opts){this.type=type;Object.assign(this,opts)}}
      class DataTransfer{setData(){}}
      const chrome={runtime:{id:"test",onMessage:{addListener:f=>listener=f}}};
      const window={getSelection:()=>({removeAllRanges(){},addRange(){}})};
      const ctx=context({document,window,location:loc,chrome,InputEvent,ClipboardEvent:InputEvent,DataTransfer,
        setTimeout:(fn,ms)=>{elapsed+=ms;if(mode==="delayed_text"&&elapsed>=75&&!e.innerText&&!clicks)fill(raw);queueMicrotask(fn)},Date:{now:()=>elapsed}});
      vm.runInNewContext(read("gpt_receiver.js"),ctx);
      const r=await new Promise(resolve=>listener({type:"group-relay:receive",version:mode==="old"?"1.3.1":manifest.version,text:raw},{id:"test"},resolve));
      const pass=["native","rendered","fallback","paste","delayed_text","delayed_button"].includes(mode);
      assert.equal(r.ok,pass,JSON.stringify(r));assert.equal(clicks,pass?1:0);
      if(!pass){assert.ok(r.code);assert.ok(r.stage);assert.notEqual(r.code,"INTERNAL_ERROR");}
      if(mode==="native"||mode==="rendered")assert.ok(clickedAt<30,"normal path must not have fixed 100ms+ waits");
      if(mode==="delayed_text"){assert.ok(clickedAt>=75);assert.equal(fallbackWrites,0);}
      if(mode==="delayed_button")assert.ok(clickedAt>=125);
      if(mode==="fallback"){assert.equal(fallbackWrites,1);assert.equal(inputEvents,1);}
      if(mode==="paste"){assert.equal(pastes,1);assert.equal(fallbackWrites,0);}
      if(mode==="truncated")assert.equal(fallbackWrites,0);
      if(["draft","old"].includes(mode))assert.equal(insertions,0);
    });
  }
}
for(const host of ["chatgpt.com","gemini.google.com"]){
  for(const kind of ["answer","user","code","generic","untrusted","sensitive"]){
    for(const mode of ["writeText","write","legacy"]){
      test("复制 "+host+" "+kind+" "+mode,async()=>{
        const handlers={},published=[],writes=[];
        class Button {constructor(){this.dataset={};this.title="";}getAttribute(k){return k==="aria-label"?(kind==="answer"?(host==="chatgpt.com"?"复制":"复制回答"):kind==="code"?"Copy code":kind==="generic"?"Action":"复制消息"):null;}
          closest(s){return /data-talvt|model-response/.test(s)?this:null;}
          matches(s){return kind==="sensitive" && s.includes("password");}}
        class Clipboard{writeText(t){writes.push(t);return Promise.resolve()}write(items){writes.push(items);return Promise.resolve()}}
        class Transfer{setData(k,v){writes.push(v)}}
        class Doc{execCommand(){new Transfer().setData("text/plain","# Header");return true}}
        const window={addEventListener:(k,f)=>handlers[k]=f,dispatchEvent:e=>published.push(e.detail.text)};
        class CustomEvent{constructor(name,opts){this.detail=opts.detail}}
        const ctx=context({window,location:{hostname:host},Clipboard,DataTransfer:Transfer,Document:Doc,HTMLButtonElement:Button,CustomEvent});
        vm.runInNewContext(read("copy_bridge.js"),ctx);
        const b=new Button();handlers.click({isTrusted:kind!=="untrusted",composedPath:()=>[b]});
        if(mode==="writeText")await new Clipboard().writeText("# Header");
        if(mode==="write")await new Clipboard().write([{types:["text/plain"],getType:async()=>({text:async()=>"# Header"})}]);
        if(mode==="legacy")new Doc().execCommand("copy");
        await new Promise(r=>setImmediate(r));
        assert.deepEqual(published,["untrusted","sensitive"].includes(kind)?[]:["# Header"]);assert.equal(writes.length,1);
      });
    }
  }
}

test("截图无授权或旧版本时拒绝，且不调用截图 API",async()=>{
  let listener,shots=0;
  const chrome={runtime:{id:"test",onMessage:{addListener:f=>listener=f}},
    action:{onClicked:{addListener(){}}},tabs:{captureVisibleTab:async()=>{shots++;}}};
  const ctx=context({chrome,crypto:{randomUUID},importScripts(){}});
  vm.runInContext(read("background.js"),ctx);
  const sender={id:"test",frameId:0,url:"https://chatgpt.com/c/synthetic",tab:{id:1,windowId:2,groupId:3,url:"https://chatgpt.com/c/synthetic"}};
  const region={x:0,y:0,width:100,height:100,vw:500,vh:500};
  for(const version of [manifest.version,"0.1.0"]){
    const r=await new Promise(resolve=>listener({type:"group-relay:capture",version,sourceUrl:sender.url,region},sender,resolve));
    assert.equal(r.ok,false);
  }
  assert.equal(shots,0);
});
test("截图过程中切换标签页时丢弃图像",async()=>{
  let listener,grant,activate,shots=0;
  const source={id:1,windowId:2,groupId:3,url:"https://chatgpt.com/c/synthetic",active:true};
  const chrome={runtime:{id:"test",onMessage:{addListener:f=>listener=f}},
    action:{onClicked:{addListener:f=>grant=f}},
    tabs:{onActivated:{addListener:f=>activate=f},get:async()=>source,sendMessage:async()=>{},
      captureVisibleTab:async()=>{shots++;activate();return "data:image/png;base64,AAAA";}},
    windows:{get:async()=>({focused:true})}};
  const ctx=context({chrome,crypto:{randomUUID},importScripts(){}});
  vm.runInContext(read("background.js"),ctx);
  await grant(source);
  const r=await new Promise(resolve=>listener({type:"group-relay:capture",version:manifest.version,sourceUrl:source.url,
    region:{x:0,y:0,width:100,height:100,vw:500,vh:500}},
    {id:"test",frameId:0,url:source.url,tab:source},resolve));
  assert.equal(shots,1);assert.equal(r.ok,false);assert.ok(!r.image);
});

for (const mode of ["selection","custom","prevented","synthetic","password","shortcut","background","failed"]) {
  test("普通复制事件 "+mode,async()=>{
    const listeners={},published=[];
    class Button {}
    class Transfer {
      setData(type,value){this.value=value;}
    }
    class Clipboard {
      writeText(){return mode==="failed"?Promise.reject(Error("blocked")):Promise.resolve();}
    }
    class Doc {execCommand(){return true;}}
    const field={matches:s=>mode==="password"&&s.includes("password")};
    const window={addEventListener:(k,f)=>listeners[k]=f,dispatchEvent:e=>published.push(e.detail.text),
      getSelection:()=>({toString:()=>"selected text"})};
    const ctx=context({window,document:{activeElement:field},location:{hostname:"chatgpt.com"},
      HTMLButtonElement:Button,Clipboard,DataTransfer:Transfer,Document:Doc,CustomEvent:class{constructor(n,o){this.detail=o.detail}},
      setTimeout});
    vm.runInContext(read("copy_bridge.js"),ctx);
    const transfer=new Transfer();
    const path=()=>[field];
    if (mode==="background") await new Clipboard().writeText("unrelated");
    else if (mode==="shortcut" || mode==="failed") {
      listeners.keydown({isTrusted:true,ctrlKey:true,key:"c",composedPath:path});
      await new Clipboard().writeText("keyboard copy").catch(()=>{});
    } else {
      const e={isTrusted:mode!=="synthetic",clipboardData:transfer,defaultPrevented:mode==="prevented"||mode==="custom",composedPath:path};
      listeners.copy(e);
      if(mode==="custom") transfer.setData("text/plain","native custom text");
    }
    await new Promise(r=>setTimeout(r,20));
    const expect={selection:["selected text"],custom:["native custom text"],shortcut:["keyboard copy"]}[mode]||[];
    assert.deepEqual(published,expect);
  });
}
