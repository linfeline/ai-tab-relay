/* 独立 Chromium 合成页面测试；需自行安装 Playwright，绝不访问真实账号。 */
const {chromium}=require('playwright');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-browser-'));
const ext=path.resolve(__dirname,'..');
let ctx;
const code='if (ready) {\n  console.log("A &amp; B");\n}\n';
const custom='native event text\n\nsecond line';
function html(host){
 const g=host==='gemini.google.com';
 return '<!doctype html><html><head><style>body{font:16px sans-serif;padding:20px}button{margin:12px;padding:8px}#prompt-textarea,.ql-editor{min-height:80px;border:1px solid #888;white-space:pre-wrap}p{margin:6px}</style></head><body>'+
 '<section data-talvt-turn-state="done"><div data-message-author-role="assistant"><model-response><p id="selection">selected plain text</p>'+
 '<div class="code-block"><pre>code sample</pre><button id="code" aria-label="Copy code">Copy code</button></div>'+
 '<button id="answer" aria-label="Copy response">Copy response</button></model-response></div></section>'+
 '<button id="unknown">Action</button><button id="rich" title="Copy rich">Rich copy</button><button id="custom" aria-label="Copy custom">Custom event</button>'+
 '<p id="native">native text selection</p><input id="pwd" type="password" value="synthetic-secret">'+
 '<div '+(g?'class="ql-editor" role="textbox"':'id="prompt-textarea" data-composer-markdown')+' contenteditable="true"></div>'+
 '<button id="send" data-testid="send-button" aria-label="Send">Send</button><div id="received"></div>'+
 '<script>'+
 'window.sent=[];const ed=document.querySelector("[contenteditable=true]");document.querySelector("#send").onclick=()=>{window.sent.push(ed.innerText);document.querySelector("#received").textContent=ed.innerText;ed.textContent="";};'+
 'document.querySelector("#code").onclick=()=>navigator.clipboard.writeText('+JSON.stringify(code)+');'+
 'document.querySelector("#answer").onclick=()=>navigator.clipboard.writeText("# Answer\\n\\nparagraph");'+
 'document.querySelector("#unknown").onclick=()=>navigator.clipboard.writeText("unknown copy control");'+
 'document.querySelector("#rich").onclick=()=>navigator.clipboard.write([new ClipboardItem({"text/plain":new Blob(["rich clipboard text"],{type:"text/plain"})})]);'+
 'document.querySelector("#custom").onclick=()=>{let r=document.createRange();r.selectNodeContents(document.querySelector("#native"));getSelection().removeAllRanges();getSelection().addRange(r);document.execCommand("copy");};'+
 'document.addEventListener("copy",e=>{if(document.activeElement.id==="custom"){e.clipboardData.setData("text/plain",'+JSON.stringify(custom)+');e.preventDefault();}});'+
 '</script></body></html>';
}
(async()=>{
try{
 ctx=await chromium.launchPersistentContext(dir,{channel:'chromium',headless:true,args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`,'--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND'],ignoreDefaultArgs:['--disable-extensions']});
 await ctx.route('**/*',r=>['chatgpt.com','gemini.google.com'].includes(new URL(r.request().url()).hostname)?r.fulfill({status:200,contentType:'text/html',body:html(new URL(r.request().url()).hostname)}):r.abort());
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:15000});
 const gpt=await ctx.newPage(),gem=await ctx.newPage();
 await gpt.goto('https://chatgpt.com/c/relay-synthetic');await gem.goto('https://gemini.google.com/app/relay-synthetic');
 await ctx.grantPermissions(['clipboard-write'],{origin:'https://chatgpt.com'});
 await ctx.grantPermissions(['clipboard-write'],{origin:'https://gemini.google.com'});
 const grouped=await worker.evaluate(async()=>{const tabs=(await chrome.tabs.query({})).filter(t=>t.url?.includes('relay-synthetic'));if(tabs.length!==2)throw Error('tab count');return chrome.tabs.group({tabIds:tabs.map(t=>t.id)});});
 console.log('Grouped synthetic tabs:',grouped>=0);
 const norm=s=>s.replace(/\s+/g,' ').trim();
 async function transfer(source,target,action,expected,label){
   await source.bringToFront();
   const copyStart=performance.now();
   await action(source);
   const cap=source.locator('#edge-group-relay-capsule');
   await cap.waitFor({state:'visible',timeout:5000});
   const copyMs=performance.now()-copyStart;
   const before=await target.evaluate(()=>window.sent.length);
   // Copy can replace a previous selection capsule; resolve a fresh stable box.
   await source.waitForTimeout(120);
   await cap.waitFor({state:'visible',timeout:5000});
   const r=await cap.boundingBox();
   assert.ok(r,'copy capsule disappeared');
   const sendStart=performance.now();
   await source.mouse.click(r.x+r.width/2,r.y+r.height/2);
   await target.waitForFunction(n=>window.sent.length===n+1,before,{timeout:8000});
   const sendMs=performance.now()-sendStart;
   const actual=await target.evaluate(()=>window.sent.at(-1));
   assert.equal(norm(actual),norm(expected),label);
   console.log('PASS:',label,'copy-to-visible='+Math.round(copyMs)+'ms','click-to-submit='+Math.round(sendMs)+'ms');
   await target.waitForTimeout(450);
 }
 for(const [source,target,side] of [[gpt,gem,'GPT->Gemini'],[gem,gpt,'Gemini->GPT']]){
   await transfer(source,target,p=>p.locator('#code').click(),code,side+' code copy');
   await transfer(source,target,p=>p.locator('#answer').click(),'# Answer\n\nparagraph',side+' answer copy');
   await transfer(source,target,p=>p.locator('#unknown').click(),'unknown copy control',side+' unknown control');
   await transfer(source,target,p=>p.locator('#rich').click(),'rich clipboard text',side+' ClipboardItem');
   await transfer(source,target,p=>p.locator('#custom').click(),custom,side+' legacy copy event');
   await transfer(source,target,async p=>{await p.locator('#native').click();await p.evaluate(()=>{let r=document.createRange();r.selectNodeContents(document.querySelector('#native'));getSelection().removeAllRanges();getSelection().addRange(r)});await p.keyboard.press('Control+c');},'native text selection',side+' Ctrl+C');
 }
 for(const [source,target,side] of [[gpt,gem,'GPT->Gemini'],[gem,gpt,'Gemini->GPT']]){
   await target.evaluate(()=>{
     const editor=document.querySelector('[contenteditable=true]');
     const button=document.querySelector('#send');
     button.disabled=true;
     editor.addEventListener('input',()=>{setTimeout(()=>{button.disabled=false;},120);},{once:true});
   });
   await transfer(source,target,p=>p.locator('#code').click(),code,side+' asynchronous button');
 }
 // 复用已打开页面，移动到另一组后必须只发送给新组目标。
 const gemB=await ctx.newPage();
 await gemB.goto('https://gemini.google.com/app/relay-synthetic-b');
 const groupB=await worker.evaluate(async()=>{
   const tabs=await chrome.tabs.query({});
   const b=tabs.find(t=>t.url==='https://gemini.google.com/app/relay-synthetic-b');
   const g=tabs.find(t=>t.url==='https://chatgpt.com/c/relay-synthetic');
   const group=await chrome.tabs.group({tabIds:[b.id]});
   await chrome.tabs.group({groupId:group,tabIds:[g.id]});return group;
 });
 const oldCount=await gem.evaluate(()=>window.sent.length);
 await transfer(gpt,gemB,p=>p.locator('#code').click(),code,'GPT A->B without reload');
 assert.equal(await gem.evaluate(()=>window.sent.length),oldCount);
 await worker.evaluate(async(groupId)=>{
   const g=(await chrome.tabs.query({})).find(t=>t.url==='https://chatgpt.com/c/relay-synthetic');
   await chrome.tabs.ungroup(g.id);
   await chrome.tabs.group({groupId,tabIds:[g.id]});
 },grouped);
 const bCount=await gemB.evaluate(()=>window.sent.length);
 await transfer(gpt,gem,p=>p.locator('#code').click(),code,'GPT B->ungrouped->A without reload');
 assert.equal(await gemB.evaluate(()=>window.sent.length),bCount);
 await gpt.evaluate(()=>history.pushState({},'', '/c/relay-synthetic-spa'));
 await transfer(gpt,gem,p=>p.locator('#code').click(),code,'GPT SPA conversation switch');
 // 正常业务拒绝必须提供错误码，且不得产生扩展 warning/error 日志。
 const diagnostics=[];
 gpt.on('console',msg=>{if(msg.text().startsWith('[AI Tab Relay]'))diagnostics.push({level:msg.type(),text:msg.text()});});
 const beforeReject=await gem.evaluate(()=>window.sent.length);
 await worker.evaluate(async()=>{
   const g=(await chrome.tabs.query({})).find(t=>t.url==='https://chatgpt.com/c/relay-synthetic-spa');
   await chrome.tabs.ungroup(g.id);
 });
 await gpt.bringToFront();await gpt.locator('#code').click();
 const rejectedCapsule=gpt.locator('#edge-group-relay-capsule');
 await rejectedCapsule.waitFor({state:'visible'});await gpt.waitForTimeout(120);
 const rejectedBox=await rejectedCapsule.boundingBox();assert.ok(rejectedBox);
 await gpt.mouse.click(rejectedBox.x+rejectedBox.width/2,rejectedBox.y+rejectedBox.height/2);
 await gpt.waitForFunction(()=>document.getElementById('edge-group-relay-notice')?.textContent.includes('UNGROUPED'));
 assert.equal(await gem.evaluate(()=>window.sent.length),beforeReject);
 assert.ok(diagnostics.some(d=>d.level==='info'&&d.text.includes('"code":"UNGROUPED"')));
 assert.ok(diagnostics.every(d=>!['warning','error'].includes(d.level)));
 console.log('PASS: ungrouped rejection with readable info-level diagnostic');
 await worker.evaluate(async(groupId)=>{
   const g=(await chrome.tabs.query({})).find(t=>t.url==='https://chatgpt.com/c/relay-synthetic-spa');
   await chrome.tabs.group({groupId,tabIds:[g.id]});
 },grouped);
 await gpt.bringToFront();await gpt.locator('#pwd').click();await gpt.keyboard.press('Control+a');await gpt.keyboard.press('Control+c');await gpt.waitForTimeout(250);
 assert.equal(await gpt.locator('#edge-group-relay-capsule').count(),0);
 console.log('PASS: sensitive password field ignored');
 console.log('All browser tests passed');
}finally{await ctx?.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
