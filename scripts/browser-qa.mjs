import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {readFile,mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
const root=fileURLToPath(new URL('../',import.meta.url))
const require=createRequire(import.meta.url)
const {chromium}=require(process.env.PLAYWRIGHT_PATH || 'playwright')
const csp="default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data:; frame-src 'none'; child-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
const server=createServer(async(req,res)=>{
 try{
  if(!['/','/before'].includes(req.url)){res.writeHead(404).end();return}
  const before=req.url==='/before'
  const path=name=>before?`${root}/.build/${{html:'index-before-account-ui.html',js:'app-before-account-ui.js',css:'style-before-account-ui.css'}[name]}`:`${root}/web/${{html:'index.html',js:'app.js',css:'app.css'}[name]}`
  const [html,js,css]=await Promise.all(['html','js','css'].map(ext=>readFile(path(ext),'utf8')))
  // Match CPS's classic, inlined resource delivery and restrictive page CSP.
  res.setHeader('Content-Type','text/html');res.setHeader('Content-Security-Policy',csp)
  const temml=before?'':await readFile(`${root}/web/vendor/temml.min.js`,'utf8')
  res.end(html.replace('<link rel="stylesheet" href="app.css">',()=>'<style>'+css+'</style>').replace('<script defer src="vendor/temml.min.js"></script>',()=>'<script>'+temml+'</script>').replace('<script defer src="app.js"></script>',()=>'<script>'+js+'</script>'))
 }catch{res.writeHead(500).end()}
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BINARY})
const page=await browser.newPage({viewport:{width:1440,height:1100}})
page.setDefaultTimeout(15000)
const errors=[],external=[]
page.on('pageerror',e=>errors.push(e.message))
page.on('request',r=>{if(!r.url().startsWith('http://127.0.0.1:') && !r.url().startsWith('data:'))external.push(r.url())})
await page.addInitScript(()=>{
 const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 300"><rect width="500" height="300" fill="#d9f1ec"/><circle cx="420" cy="50" r="28" fill="#ffe196"/><path d="M0 235 Q140 100 290 230 T500 210 V300 H0Z" fill="#9ac5ab"/><g fill="none" stroke="#29585d" stroke-width="5"><circle cx="145" cy="230" r="45"/><circle cx="330" cy="230" r="45"/><path d="M145 230 L208 150 L245 230 L145 230 L305 165 L330 230 M245 230 L226 160"/></g><path d="M190 135 Q225 180 280 145 L290 90 Q285 50 260 75 L240 125Z" fill="white" stroke="#29585d" stroke-width="4"/><path d="M280 85 L360 96 L282 115Z" fill="#f6b64c" stroke="#29585d" stroke-width="3"/><circle cx="275" cy="80" r="4" fill="#29585d"/><text x="25" y="35" font-size="15">演示绘图 · 非真实模型结果</text><script>parent.hacked=true</script><image href="https://example.invalid/tracker"/><animate attributeName="opacity" values="1;.8;1" dur="2s" repeatCount="indefinite"/></svg>'
 const accounts=[
  {id:'account-us-east',name:'openai OAuth',email:'us-east@example.invalid',plan:'pro',enabled:true},
  {id:'account-us-west',name:'openai OAuth',email:'us-west@example.invalid',plan:'plus',enabled:true},
  {id:'account-no-email',name:'openai OAuth',email:null,plan:'pro',enabled:true},
  {id:'account-disabled',name:'美国备用',email:'disabled@example.invalid',plan:'pro',enabled:false},
  {id:'account-pending',name:'待继续账号',email:'pending@example.invalid',plan:'plus',enabled:true}
 ]
 for(const [i,a] of accounts.entries())a.group_ids=i===0?['us-east','lab']:i===1?['us-west']:i===2?[]:['lab']
 const time=Date.UTC(2026,9,21,6,0,0)
 const make=(id,account_id,kind,extra={})=>({id,slot:Number(id.slice(1)),created_at:time-Number(id.slice(1))*60_000,account_id,account_name:'openai OAuth',kind,model:'test-model',effort:'low',variant:'original',status:'completed',jobs:[{}],attempts:[{status:'completed',correct:true,answer:'最少取出21颗（演示回答）',duration_ms:100,usage:{input_tokens:14000,output_tokens:20},request_id:'fixture-'+id}],report:{correct:1,valid:1,total:1},...extra})
 const initial=[make('r0','account-us-east','candy',{attempts:[{status:'completed',correct:true,answer:'**答案：21**，公式 \\(\\frac{1}{2}\\) <img src=x onerror=alert(1)>',duration_ms:100,usage:{input_tokens:14000,output_tokens:20}}]}),make('r1','account-us-west','candy',{attempts:[{status:'completed',correct:false,answer:'错误答案',duration_ms:100}],report:{correct:0,valid:1,total:1}}),make('r2','account-us-east','pelican',{report:{html:svg}}),make('r3','account-us-west','pelican',{report:{html:'<html><head><style>svg{background:#eff8ee}</style></head><body>'+svg+'</body></html>'}}),make('r4','account-disabled','candy'),make('r5','account-removed','candy',{account_name:'美国旧账号',account_email:'removed@example.invalid'}),make('r6','account-us-east','candy'),make('r7','account-us-east','pelican',{report:{html:'<svg><broken></svg>'}})]
 if(!localStorage.getItem('runs'))localStorage.setItem('runs',JSON.stringify(initial))
 const summarize=run=>{
  const summary=structuredClone(run)
  delete summary.jobs
  summary.has_drawing=!!summary.report?.html
  if(summary.report)delete summary.report.html
  for(const attempt of summary.attempts){if(attempt.answer)attempt.preview=Array.from(attempt.answer).slice(0,160).join('');delete attempt.answer}
  return summary
 }
 window.fixture={calls:[],failRun:false,failAccounts:false,holdStart:false,holdStep:false,failStep:false,holdAllSteps:false,releaseSteps:[],activeSteps:0,maxActiveSteps:0}
 if(location.hash==='#slow')Object.assign(fixture,{holdAccounts:true,holdModels:true,holdHistory:true})
 window.codexProxyPlugin={version:2,request:async q=>{
  const data=q.body?JSON.parse(q.body):null,path=q.path.slice(4)
  window.fixture.calls.push({path,data})
  let runs=JSON.parse(localStorage.getItem('runs')),out,status=200
  if(path==='bootstrap' && location.pathname==='/before')out={accounts,keys:[{id:'k',name:'演示 Key'}]}
  if(path==='accounts'){
   if(fixture.holdAccounts)await new Promise(resolve=>{fixture.releaseAccounts=resolve})
   if(fixture.failAccounts)throw Error('模拟账号加载失败')
   out={accounts}
  }
  if(path==='keys'){
   if(fixture.failKeys)throw Error('模拟 Key 加载失败')
   out={keys:fixture.noKeys?[]:[{id:'k',name:'演示 Key'},{id:'single',name:'单账号 Key'}].filter(k=>!fixture.revokeKey || k.id!=='k')}
  }
  if(path==='models'){
   if(fixture.holdModels && data.key_id==='k')await new Promise(resolve=>{fixture.releaseModels=resolve})
   if(fixture.failModels)throw Error('模拟模型加载失败')
   out={models:['test-model','gpt-6.3-astra'],allowed_accounts:accounts.filter(a=>a.enabled && (data.key_id==='k' || a.id==='account-us-east')).map(a=>a.id)}
  }
  if(path==='download')out={ready:true,filename:'donald-'+data.id+'.html'}
  if(path==='history'){
   if(fixture.failHistory)throw Error('模拟历史失败')
   if(fixture.holdHistory){
    if(data.cursor===0)out={runs:runs.slice(0,4).map(summarize),next:24}
    else{
     if(data.cursor!==24)throw Error('历史游标错误')
     await new Promise(resolve=>{fixture.releaseHistory=resolve})
     out={runs:runs.slice(4).map(summarize),next:null}
    }
   } else out={runs:location.pathname==='/before'?runs:runs.map(summarize),limit:1200,next:null}
  }
  if(path==='run'){
   if(window.fixture.failRun){window.fixture.failRun=false;throw Error('模拟原文加载失败')}
   out={run:runs.find(r=>r.id===data.id && r.slot===data.slot)}
  }
  if(path==='start'){
   if(window.fixture.holdStart)await new Promise(resolve=>{window.fixture.releaseStart=()=>{window.fixture.holdStart=false;resolve()}})
   const a=accounts.find(a=>a.id===data.account_id)
   if(!a?.enabled){status=400;out={error:{message:'账号不可测试'}}}
   else{const run={...data,id:crypto.randomUUID(),slot:runs.length,created_at:Date.now(),account_name:a.name,account_email:a.email,account_plan:a.plan,jobs:Array(data.kind==='fingerprint'?3:data.kind==='candy'?data.runs:1).fill({}),attempts:[],status:'ready'};runs.unshift(run);out={run}}
  }
  if(path==='draw'||path==='draw-status'){
   if(q.method!=='POST')throw Error('绘图接口须使用 POST')
   if(path==='draw-status' && fixture.failDrawStatus)throw Error('模拟绘图查询中断')
   if(path==='draw' && fixture.drawAckMs)await new Promise(resolve=>setTimeout(resolve,fixture.drawAckMs))
   out={results:data.runs.map(({id,slot})=>{
    const run=runs.find(r=>r.id===id && r.slot===slot)
    if(path==='draw'){
     if(run.status!=='ready'||run.account_id===fixture.rejectDraw)return {id,error:'模拟后台拒绝'}
     run.status='running'
     fixture.drawAccepted=performance.now()
     return {id,status:'running'}
    }
    if(run.account_id===fixture.slowDraw){delete fixture.slowDraw;return {id,status:'running'}}
    if(fixture.drawDelayMs && performance.now()-fixture.drawAccepted<fixture.drawDelayMs)return {id,status:'running'}
    run.status='completed'
    run.report=run.kind==='donald'?{html:svg,strokes:1,over_limit:false}:{html:svg}
    run.attempts=[{status:'completed',answer:svg,request_id:'fixture-draw',duration_ms:160000}]
    return {id,status:'completed',summary:summarize(run)}
   }).reverse()}
  }
  if(path==='steps'){
   const results=await Promise.all(data.runs.map(async identity=>{
    try{
      const response=await window.codexProxyPlugin.request({path:'api/step',body:JSON.stringify(identity)})
      const {run}=JSON.parse(new TextDecoder().decode(response.body))
      return {id:identity.id,status:run.status,summary:summarize(run)}
    }catch(e){return {id:identity.id,error:e.message}}
   }))
   out={results};runs=JSON.parse(localStorage.getItem('runs'))
  }
  if(path==='step'){
   fixture.activeSteps++;fixture.maxActiveSteps=Math.max(fixture.maxActiveSteps,fixture.activeSteps)
   if(window.fixture.holdAllSteps)await new Promise(resolve=>window.fixture.releaseSteps.push(resolve))
   if(window.fixture.holdStep){window.fixture.holdStep=false;await new Promise(resolve=>{window.fixture.releaseStep=resolve})}
   await new Promise(resolve=>setTimeout(resolve,150))
   fixture.activeSteps--
   if(window.fixture.failStep){window.fixture.failStep=false;throw Error('模拟请求中断')}
   runs=JSON.parse(localStorage.getItem('runs'))
   const run=runs.find(r=>r.id===data.id);run.attempts.push({status:'completed',answer:'答案是 21',correct:true,duration_ms:100,usage:{input_tokens:14000,output_tokens:20},request_id:'fixture-request'})
   run.status=run.attempts.length===run.jobs.length?'completed':'ready'
   if(run.status==='completed')run.report=run.kind==='candy'?{correct:run.attempts.length,valid:run.attempts.length,total:run.attempts.length}:run.kind==='fingerprint'?{attribution:{prediction_name:'参考模型',probability:.7,used_outputs:3,results:[{display_name:'参考模型',family_name:'A',probability:.7},{display_name:'候选 2',family_name:'A',probability:.1},{display_name:'候选 3',family_name:'B',probability:.2}]}}:{html:svg}
   if(run.kind==='audio' || run.kind==='top_p'){
    run.report=run.kind==='audio'?{signal:'clear',observation:'AUDIO · 已识别音频'}:{signal:'hit',observation:'top_p = 0.98',top_p:.98,source:'response.completed'}
    run.attempts=[{status:'completed',answer:run.kind==='audio'?'AUDIO':'ok',duration_ms:70}]
   }
   if(run.kind==='donald'){
    const html='<!doctype html><html><body><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" stroke="black"><path d="M1 1L2 2"/></svg></body></html>'
    run.report={html,strokes:1,over_limit:false}
    run.attempts=[{status:'completed',answer:html,duration_ms:100}]
   }
   out={run}
  }
  if(path==='stop'){const run=runs.find(r=>r.id===data.id);run.status='stopped';out={run}}
  if(['start','step','stop','draw','draw-status'].includes(path))localStorage.setItem('runs',JSON.stringify(runs))
  return {status,contentType:'application/json',body:new TextEncoder().encode(JSON.stringify(out)).buffer}
 }}
})
const ready=()=>page.getByText('选择账号后开始测试',{exact:true}).waitFor()
const done=()=>page.getByText('测试已完成',{exact:true}).waitFor()
const account=id=>page.locator('article[data-account="'+id+'"]')
const shots=root+'/.build/screenshots'
try{
 await mkdir(shots,{recursive:true})
 if(process.env.CAPTURE_BEFORE){
  await page.goto(`http://127.0.0.1:${server.address().port}/before`)
  await page.getByText('选择账号后开始测试。',{exact:true}).waitFor()
  await page.locator('#kind').selectOption('pelican')
  await page.screenshot({path:shots+'/before-pelican.png',fullPage:true})
 }
 // Keep account metadata, the first Key's model lookup and a history page blocked independently.
 await page.goto(`http://127.0.0.1:${server.address().port}/#slow`)
 await page.waitForFunction(()=>fixture.releaseAccounts && fixture.releaseModels)
 assert.equal(await page.locator('#key').isEnabled(),true)
 assert.equal(await page.locator('#key').inputValue(),'k')
 assert.equal(await page.locator('#start').isDisabled(),true)
 await page.locator('#key').selectOption('single')
 await page.locator('#model').selectOption('gpt-6.3-astra')
 await page.evaluate(()=>fixture.releaseAccounts())
 await page.waitForFunction(()=>fixture.releaseHistory)
 await page.evaluate(()=>fixture.releaseModels())
 assert.equal(await page.locator('#model').inputValue(),'gpt-6.3-astra','Late models must not replace the new selection')
 assert.equal(await account('account-us-west').locator('.test-account').isDisabled(),true,'Late grants must not enable the old Key scope')
 assert.equal(await page.locator('[data-filter=untested]').isDisabled(),true)
 assert.equal(await page.evaluate(()=>fixture.calls.some(c=>['bootstrap','start','steps','step'].includes(c.path))),false)
 await account('account-us-east').locator('.test-account').click()
 await done()
 assert.equal(await page.evaluate(()=>fixture.calls.find(c=>c.path==='start').data.key_id),'single')
 await page.evaluate(()=>fixture.releaseHistory())
 await page.waitForFunction(()=>document.getElementById('history-status').textContent==='')
 assert.match(await page.locator('#history-count').textContent(),/已保存 9 /,'Slow history must preserve the new summary')
 assert.match(await account('account-us-east').locator('.compact-meta').textContent(),/gpt-6.3-astra/)
 await page.evaluate(()=>Object.assign(fixture,{holdAccounts:false,holdModels:false,holdHistory:false,failHistory:true}))
 await page.locator('#refresh').click()
 await page.getByText(/模拟历史失败/).waitFor()
 assert.equal(await page.locator('#key').isEnabled(),true)
 assert.equal(await account('account-us-east').locator('.test-account').isEnabled(),true)
 await page.evaluate(()=>Object.assign(fixture,{failKeys:true,failHistory:false}))
 await page.locator('#refresh').click()
 await page.getByText(/模拟 Key 加载失败/).waitFor()
 assert.equal(await account('account-us-east').locator('.test-account').isDisabled(),true)
 await page.evaluate(()=>{fixture.failKeys=false})
 await page.locator('#refresh').click();await ready()
 assert.equal(await page.locator('#key').inputValue(),'single')
 assert.equal(await account('account-us-west').locator('.test-account').isDisabled(),true)
 await page.evaluate(()=>{fixture.failModels=true})
 await page.locator('#key').selectOption('k')
 await page.getByText(/模拟模型加载失败/).waitFor()
 assert.equal(await account('account-us-east').locator('.test-account').isDisabled(),true)
 await page.evaluate(()=>{fixture.failModels=false})
 await page.locator('#key').selectOption('single')
 assert.equal(await account('account-us-east').locator('.test-account').isEnabled(),true)
 await page.evaluate(()=>{fixture.noKeys=true;fixture.calls=[]})
 await page.locator('#refresh').click()
 await page.locator('#progress').filter({hasText:'没有已启用的 Client Key'}).waitFor()
 assert.equal(await page.locator('#key').isDisabled(),true)
 assert.equal(await account('account-us-east').locator('.test-account').isDisabled(),true)
 assert.equal(await page.evaluate(()=>fixture.calls.some(c=>c.path==='models')),false)
 await page.evaluate(()=>localStorage.removeItem('runs'))
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.reload();await ready()
 await page.screenshot({path:shots+'/overview-020.png',fullPage:true})
 assert.deepEqual(await page.locator('#overview b').allTextContents(),['6','3','1','2'])
 await page.locator('[data-filter=review]').click()
 assert.equal(await account('account-us-west').count(),1)
 assert.equal(await page.locator('article.account').count(),1)
 await page.locator('[data-filter=all]').click()
 await page.locator('#group-filter').selectOption('id:lab')
 await page.locator('#plan-filter').selectOption('plus')
 assert.equal(await page.locator('article.account').count(),1)
 assert.equal(await account('account-pending').count(),1)
 await page.locator('#reset').click()
 await account('account-us-west').locator('.select-account').check()
 await page.locator('#key').selectOption('single')
 await page.locator('#state-filter').selectOption('denied')
 assert.equal(await account('account-us-east').count(),0)
 assert.equal(await account('account-us-west').locator('.test-account').isDisabled(),true)
 assert.equal(await page.locator('#start').isDisabled(),true)
 await page.locator('#key').selectOption('k')
 await page.locator('#reset').click()
 assert.equal(await account('account-us-east').locator('strong').textContent(),'us-east@example.invalid')
 assert.equal(await account('account-us-west').locator('strong').textContent(),'us-west@example.invalid')
 assert.match(await account('account-no-email').textContent(),/ID: account-no-email/)
 assert.equal(await account('account-disabled').locator('input').isDisabled(),true)
 assert.equal(await account('account-removed').locator('.test-account').isDisabled(),true)
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='run').length),0,'Initial summary must not fetch full answers')
 assert.match(await account('account-us-east').locator('.rate-value').textContent(),/100% · 2\/2/)
 assert.match(await account('account-us-west').locator('.rate-value').textContent(),/0% · 0\/1/)
 await account('account-us-east').locator('.result-mark').first().click()
 await page.locator('#record-preview[open]').waitFor()
 assert.equal(await page.locator('#record-content strong').textContent(),'答案：21')
 assert.equal(await page.locator('#record-content math').count(),1)
 assert.equal(await page.locator('#record-content img').count(),0)
 await page.locator('#close-record').click()
 await page.locator('#account-filter').selectOption('wrong')
 assert.equal(await page.locator('article.account').count(),1)
 assert.equal(await account('account-us-west').count(),1)
 await page.locator('#account-filter').selectOption('untested')
 assert.equal(await account('account-no-email').count(),1)
 await page.locator('#account-filter').selectOption('all')
 await page.locator('#account-sort').selectOption('rate')
 assert.equal(await page.locator('article.account').first().getAttribute('data-account'),'account-us-west')
 await page.locator('#account-sort').selectOption('default')
 await page.locator('#effort').selectOption('high')
 assert.match(await account('account-us-east').locator('.rate-value').textContent(),/暂无评分/)
 assert.equal(await account('account-us-east').locator('.mark-other').count(),2)
 await page.locator('#effort').selectOption('low')
 await account('account-us-east').locator('.account-history > summary').click()
 await account('account-us-east').locator('.run > summary').first().click()
 await account('account-us-east').locator('.answer-text').first().waitFor()
 assert.equal(await account('account-us-east').locator('.run').count(),2)
 assert.ok(!(await account('account-us-east').textContent()).includes('旧回答 account-us-west'))
 await page.screenshot({path:shots+'/accounts-history.png',fullPage:true})
 assert.equal(await account('account-us-east').locator('.recent .status-success').textContent(),'✓ 答对')
 assert.equal(await account('account-us-west').locator('.recent .status-danger').textContent(),'✕ 答错')
 assert.equal(await account('account-us-east').locator('.sample-heading .status-success').first().textContent(),'✓ 答对')
 await page.screenshot({path:shots+'/candy-success.png'})
 await page.emulateMedia({colorScheme:'dark'})
 await page.screenshot({path:shots+'/candy-success-dark.png'})
 await page.emulateMedia({colorScheme:'light'})
 // 混合结果不能全部标绿，失败消息里有 21 也不能被页面重新判为答对
 await page.evaluate(()=>{
  const data=JSON.parse(localStorage.getItem('runs'))
  data.push({...data[0],id:'r90',slot:90,account_id:'account-no-email',report:{correct:1,valid:2,total:3}})
  data.push({...data[0],id:'r91',slot:91,account_id:'account-pending',report:{correct:0,valid:0,total:1},attempts:[{status:'failed',error:'错误码 21',answer:'21颗',duration_ms:10}]})
  localStorage.setItem('runs',JSON.stringify(data))
 })
 await page.locator('#refresh').click();await ready()
 assert.equal(await account('account-no-email').locator('.recent .status-warning').textContent(),'◐ 部分答对')
 assert.equal(await account('account-pending').locator('.recent .status-danger').textContent(),'! 请求失败')
 assert.equal(await account('account-pending').locator('.recent .status-success').count(),0)
 assert.match(await account('account-pending').locator('.rate-value').textContent(),/暂无评分/)
 await page.locator('#account-filter').selectOption('failed')
 assert.equal(await account('account-pending').count(),1)
 await page.locator('#account-filter').selectOption('all')

 // Search includes names, email and IDs; the header checkbox selects only visible enabled accounts.
 await page.locator('#account-search').fill('us-');await page.locator('#all').check()
 assert.equal(await page.locator('.select-account:checked').count(),2)
 await page.locator('#account-search').fill('');assert.match(await page.locator('#selected-count').textContent(),/2/)
 await page.locator('#runs').fill('2');await page.evaluate(()=>{fixture.holdStep=true});await page.locator('#start').click()
 await page.waitForFunction(()=>typeof fixture.releaseStep==='function')
 assert.equal(await page.locator('#progress-spinner').isVisible(),true)
 assert.match(await page.locator('#progress').textContent(),/us-east.*第 1\/2 题/)
 assert.match(await page.locator('#progress-detail').textContent(),/账号 1\/2/)
 assert.equal(await page.locator('#start').getAttribute('aria-busy'),'true')
 assert.equal(await account('account-us-east').locator('.test-account').getAttribute('aria-busy'),'true')
 assert.equal(await account('account-us-west').locator('.test-account').getAttribute('aria-busy'),'true')
 assert.equal(await page.locator('#kind').isDisabled(),true)
 assert.equal(await page.locator('#account-search').isEnabled(),true)
 assert.equal(await account('account-us-east').locator('.run[open]').count(),1,'Running tests must leave expanded history readable')
 await page.waitForFunction(()=>document.getElementById('progress-detail').textContent.includes('已等待 1 秒'))
 assert.equal(await page.locator('#progress-spinner').evaluate(el=>getComputedStyle(el).animationName),'eval-spin')
 await page.screenshot({path:shots+'/evaluation-running.png'})
 await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'})
 assert.equal(await page.locator('#progress-spinner').evaluate(el=>getComputedStyle(el).animationName),'none')
 assert.equal(await account('account-us-east').locator('.account-activity').isVisible(),true)
 await page.screenshot({path:shots+'/evaluation-running-dark.png'})
 await page.setViewportSize({width:390,height:844})
 await page.locator('.account-panel').evaluate(el=>el.scrollIntoView({block:'start'}))
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
 await page.screenshot({path:shots+'/evaluation-running-mobile.png'})
 await page.setViewportSize({width:1440,height:1100});await page.emulateMedia({colorScheme:'light',reducedMotion:'no-preference'})
 await page.locator('#account-search').fill('us-east')
 assert.equal(await account('account-us-east').locator('.account-activity').isVisible(),true,'Account redraw must retain running state')
 await page.locator('#account-search').fill('')
 await page.evaluate(()=>fixture.releaseStep());await done()
 assert.equal(await page.locator('#progress-spinner').isHidden(),true)
 assert.equal(await page.locator('#start').getAttribute('aria-busy'),'false')
 assert.equal(await page.locator('.account.is-running').count(),0)
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='step').length),4)
 assert.match(await account('account-us-east').locator('.recent').textContent(),/正确 2\/2/)
 await page.reload();await ready()
 assert.match(await account('account-us-east').locator('.recent').textContent(),/正确 2\/2/)
 // Single-account test does not depend on checkboxes; pause/resume preserves the same run.
 await page.locator('#runs').fill('2');await page.evaluate(()=>{fixture.holdStep=true;delete fixture.releaseStep})
 await account('account-us-east').locator('.test-account').click()
 await page.waitForFunction(()=>typeof fixture.releaseStep==='function')
 await page.locator('#pause').click()
 assert.match(await page.locator('#progress').textContent(),/本题完成后暂停/)
 assert.equal(await page.locator('#pause').isDisabled(),true)
 assert.equal(await page.locator('#progress-spinner').isVisible(),true,'Pause must wait for the in-flight request')
 await page.evaluate(()=>fixture.releaseStep())
 await page.getByText('已暂停，可在历史记录中继续',{exact:true}).waitFor()
 await account('account-us-east').locator('.account-history > summary').click()
 await account('account-us-east').locator('.run > summary').first().click()
 await account('account-us-east').getByRole('button',{name:'继续测试'}).click();await done()
 await page.locator('#kind').selectOption('fingerprint');await account('account-us-west').locator('.test-account').click();await done()
 assert.match(await account('account-us-west').locator('.recent').textContent(),/70.0%/)
 await account('account-us-west').getByRole('button',{name:'报告',exact:true}).click()
 await page.locator('.ranking').first().waitFor()
 assert.match(await page.locator('.ranking').last().textContent(),/80.0%/)
 await page.screenshot({path:shots+'/fingerprint-020.png'})
 await page.keyboard.press('Escape')
 await page.locator('#kind').selectOption('pelican')
 await page.waitForFunction(()=>Array.from(document.querySelectorAll('.account-row .thumbnail img')).filter(i=>i.complete && i.naturalWidth>0).length===2)
 await page.screenshot({path:shots+'/pelican-thumbnails.png',fullPage:true})
 const thumb=account('account-us-west').locator('.account-row > .thumbnail')
 await thumb.click();await page.locator('#preview[open]').waitFor()
 await page.waitForFunction(()=>document.getElementById('drawing').naturalWidth>0)
 assert.match(await page.locator('#preview-title').textContent(),/us-west/)
 assert.equal(await page.evaluate(()=>document.activeElement.id),'close-preview')
 await page.screenshot({path:shots+'/pelican-preview.png'})
 await page.keyboard.press('Escape');assert.equal(await page.locator('#preview').getAttribute('open'),null)
 assert.equal(await thumb.evaluate(el=>el===document.activeElement),true)
 await page.waitForFunction(()=>!document.getElementById('drawing').hasAttribute('src'))
 assert.equal(await page.evaluate(()=>window.hacked),undefined)
 assert.deepEqual(external,[])
 // Invalid drawings are isolated and remain readable as source.
 if(!await account('account-us-east').locator('.account-history').evaluate(el=>el.open))await account('account-us-east').locator('.account-history > summary').click()
 await account('account-us-east').getByText('无法预览，展开原文',{exact:true}).waitFor()
 await page.locator('#history-scope').selectOption('all')
 assert.match(await account('account-us-east').locator('.account-history > summary').textContent(),/全部测试/)
 assert.ok(await account('account-us-east').locator('.run').count()>=5)
 // A detail fetch failure is retryable and does not hide the account's history.
 await page.evaluate(()=>{fixture.failRun=true})
 await account('account-disabled').locator('.account-history > summary').click()
 await account('account-disabled').locator('.run > summary').click()
 await account('account-disabled').getByText('模拟原文加载失败',{exact:true}).waitFor()
 await account('account-disabled').getByRole('button',{name:'重新加载'}).click()
 await account('account-disabled').locator('.answer-text').first().waitFor()
 await page.locator('#account-search').fill('不存在的账号')
 await page.getByText('没有匹配的账号或历史记录',{exact:true}).waitFor()
 await page.locator('#account-search').fill('')
 await page.evaluate(()=>{fixture.failAccounts=true});await page.locator('#refresh').click()
 await page.getByText('加载失败，请重试',{exact:true}).waitFor()
 assert.ok(await page.locator('article.account').count()>0)
 assert.equal(await account('account-us-east').locator('.test-account').isDisabled(),true)
 await page.evaluate(()=>{fixture.failAccounts=false});await page.locator('#refresh').click();await ready()
 await page.locator('#history-scope').selectOption('current')
 while(await page.locator('.account-history[open]').count())await page.locator('.account-history[open] > summary').first().click()
 await page.emulateMedia({colorScheme:'dark'})
 await page.screenshot({path:shots+'/dark.png',fullPage:true})
 await page.setViewportSize({width:390,height:844})
 await page.reload();await ready();await page.locator('#kind').selectOption('pelican')
 await page.locator('.account-panel').evaluate(el=>el.scrollIntoView({block:'start'}))
 await page.waitForFunction(()=>document.querySelector('.account-row .thumbnail img')?.naturalWidth>0)
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
 await page.locator('.account-panel').evaluate(el=>el.scrollIntoView({block:'start'}))
 await page.screenshot({path:shots+'/mobile.png'})
 await account('account-us-east').locator('.account-row > .thumbnail').click();await page.locator('#preview[open]').waitFor()
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
 await page.screenshot({path:shots+'/mobile-preview.png'})
 await page.keyboard.press('Escape')
 await page.emulateMedia({reducedMotion:'reduce'})
 await account('account-us-east').locator('.account-row > .thumbnail').click();await page.locator('#preview[open]').waitFor()
 assert.equal(await page.locator('#drawing').evaluate(el=>decodeURIComponent(el.src).includes('<animate')),false)
 await page.keyboard.press('Escape')
 await page.locator('#kind').selectOption('candy')
 // Pausing during preparation still exposes the saved run without sending a model request.
 const beforePreparingSteps=await page.evaluate(()=>fixture.calls.filter(c=>c.path==='step').length)
 await page.evaluate(()=>{fixture.holdStart=true})
 await account('account-us-east').locator('.test-account').click()
 await page.waitForFunction(()=>typeof fixture.releaseStart==='function')
 await page.locator('#pause').click()
 assert.match(await page.locator('#progress').textContent(),/准备完成后暂停/)
 await page.evaluate(()=>fixture.releaseStart())
 await page.getByText('已暂停，可在历史记录中继续',{exact:true}).waitFor()
 assert.match(await account('account-us-east').locator('.recent').textContent(),/待继续/)
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='step').length),beforePreparingSteps)
 assert.equal(await page.locator('#progress-spinner').isHidden(),true)
 await page.evaluate(()=>{fixture.failStep=true})
 await account('account-us-east').locator('.test-account').click()
 await page.getByText('执行已中止，请刷新历史核对请求状态',{exact:true}).waitFor()
 assert.equal(await page.locator('#progress-spinner').isHidden(),true)
 assert.equal(await page.locator('.account.is-running').count(),0)
 assert.equal(await page.locator('#start').isDisabled(),true,'No account is selected')
 assert.equal(await account('account-us-east').locator('.test-account').isEnabled(),true)
 await page.evaluate(()=>{
  const saved=JSON.parse(localStorage.getItem('runs'));saved[0].status='running';localStorage.setItem('runs',JSON.stringify(saved))
 })
 await page.reload();await ready()
 assert.match(await account('account-us-east').locator('.recent').textContent(),/请求未确认 \/ 请核对日志/)
 assert.equal(await page.locator('#progress-spinner').isHidden(),true)
 assert.equal(await page.locator('.account.is-running').count(),0)
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='step').length),0,'Refresh must not retry an uncertain request')
 // Desktop overview remains compact and preserves a usable history toggle with 20 result marks.
 await page.evaluate(()=>{
  const saved=JSON.parse(localStorage.getItem('runs')),run=saved.find(r=>r.id==='r0')
  run.attempts=Array.from({length:20},()=>({...run.attempts[0]}));run.report={correct:20,valid:20,total:20};localStorage.setItem('runs',JSON.stringify(saved))
 })
 await page.setViewportSize({width:1440,height:1100});await page.reload();await ready()
 assert.equal(await account('account-us-east').locator('.result-mark').count(),20)
 assert.ok((await account('account-us-east').locator('.account-row').boundingBox()).height<=86,'Desktop account row should be compact')
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
 await page.screenshot({path:shots+'/compact-overview.png'})
 await account('account-us-east').locator('.account-history > summary').click()
 assert.equal(await account('account-us-east').locator('.account-history').evaluate(el=>el.open),true)
 await page.setViewportSize({width:900,height:1000})
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
 assert.equal(await account('account-us-east').locator('.result-mark').count(),20)
 // Hold all selected accounts concurrently and pause after their current questions.
 await page.reload();await ready()
 await page.locator('#runs').fill('1')
 for(const id of ['account-us-east','account-us-west','account-pending'])await account(id).locator('.select-account').check()
 await page.evaluate(()=>{fixture.holdAllSteps=true})
 await page.locator('#start').click()
 await page.waitForFunction(()=>fixture.releaseSteps.length===3)
 assert.equal(await page.locator('.account.is-running').count(),3)
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='start').length),3)
 assert.match(await page.locator('#progress').textContent(),/并行 3 个账号/)
 await page.locator('#pause').click()
 await page.evaluate(()=>{fixture.holdAllSteps=false;fixture.releaseSteps.forEach(fn=>fn())})
 await page.getByText('已暂停，可在历史记录中继续',{exact:true}).waitFor()
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='start').length),3,'All selected accounts must start')
 assert.equal(await page.locator('.account.is-running').count(),0)
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='step').length),3)
 await page.reload();await ready()
 await page.locator('#runs').fill('1')
 for(const id of ['account-us-east','account-us-west','account-pending'])await account(id).locator('.select-account').check()
 await page.locator('#start').click();await done()
 assert.equal(await page.evaluate(()=>fixture.maxActiveSteps),3)
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='step').length),3)
 for(const id of ['account-us-east','account-us-west','account-pending'])assert.match(await account(id).locator('.recent').textContent(),/正确 1\/1/)
 // A failed request keeps the page locked until all other in-flight requests settle.
 await page.reload();await ready()
 await page.locator('#runs').fill('1')
 for(const id of ['account-us-east','account-us-west','account-pending'])await account(id).locator('.select-account').check()
 await page.evaluate(()=>{fixture.holdAllSteps=true})
 await page.locator('#start').click();await page.waitForFunction(()=>fixture.releaseSteps.length===3)
 await page.evaluate(()=>{fixture.failStep=true;fixture.releaseSteps[0]()})
 await page.waitForFunction(()=>fixture.activeSteps===2)
 assert.equal(await page.locator('#start').isDisabled(),true)
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='start').length),3)
 await page.evaluate(()=>{fixture.holdAllSteps=false;fixture.releaseSteps[1]();fixture.releaseSteps[2]()})
 await page.getByText('执行已中止，请刷新历史核对请求状态',{exact:true}).waitFor()
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='start').length),3)
 assert.equal(await page.locator('#start').isEnabled(),true)
 // Check the drawing task and file export through text and events only.
 await page.reload();await ready()
 await page.locator('#runs').fill('4')
 await page.locator('#kind').selectOption('pelican')
 await page.locator('#variant').selectOption('all-in-one')
 await page.locator('#kind').selectOption('donald')
 assert.equal(await page.locator('#variant-label').isHidden(),true)
 assert.equal(await page.locator('#runs-label').isHidden(),true)
 assert.match(await page.locator('#hint').textContent(),/10 笔.*禁用工具/)
 const east=account('account-us-east')
 await east.locator('.test-account').click();await done()
 assert.match(await east.locator('.recent').textContent(),/1 \/ 10 笔/)
 const query=await page.evaluate(()=>fixture.calls.find(c=>c.path==='start').data)
 assert.deepEqual([query.kind,query.variant,query.runs],['donald','original',1])
 const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('runs'))[0])
 await page.reload();await ready()
 await page.locator('#kind').selectOption('donald')
 await east.locator('.account-row > .thumbnail').click()
 assert.match(await page.locator('#preview-title').textContent(),/唐老鸭/)
 assert.equal(await page.locator('#save-html').isVisible(),true)
 await page.evaluate(()=>{
  codexProxyPlugin.callbackTicket=async params=>{
   fixture.ticket=params
   return {state:'fixture-download-state',callbackUrl:'https://host.invalid/donald.html?state=fixture-download-state'}
  }
  codexProxyPlugin.openExternal=async url=>{fixture.opened=url}
 })
 await page.locator('#save-html').click()
 await page.waitForFunction(()=>!!fixture.opened)
 assert.deepEqual(await page.evaluate(()=>fixture.ticket),{path:'donald.html',ttlSeconds:120})
 assert.deepEqual(await page.evaluate(()=>fixture.calls.find(c=>c.path==='download').data),{id:saved.id,slot:saved.slot,state:'fixture-download-state'})
 assert.equal(await page.evaluate(()=>fixture.opened),'https://host.invalid/donald.html?state=fixture-download-state')
 await page.evaluate(()=>{delete codexProxyPlugin.callbackTicket})
 await page.locator('#save-html').click()
 assert.equal(await page.locator('#export-text').inputValue(),saved.report.html)
 await page.locator('#close-preview').click()
 await page.locator('#kind').selectOption('pelican')
 await east.locator('.account-row > .thumbnail').click()
 assert.equal(await page.locator('#export').isHidden(),true)
 assert.match(await page.locator('#preview-title').textContent(),/鹈鹕/)
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='step').length),0)
 await page.locator('#close-preview').click()
 // Exercise new probes, selection scope, bounded batches and paginated global history.
 await page.setViewportSize({width:1140,height:900});await page.emulateMedia({colorScheme:'light'})
 await page.reload();await ready()
 await page.locator('#kind').selectOption('audio')
 await east.locator('.test-account').click();await done()
 assert.match(await east.locator('.recent').textContent(),/未命中.*AUDIO/)
 await page.locator('#kind').selectOption('top_p')
 await east.locator('.test-account').click();await done()
 assert.match(await east.locator('.recent').textContent(),/命中信号.*0.98/)
 assert.deepEqual(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='start').map(c=>[c.data.kind,c.data.runs,c.data.effort])),[['audio',1,'none'],['top_p',1,'low']])
 await page.locator('#show-history').click()
 await page.locator('#history-scope').selectOption('top_p')
 assert.equal(await page.locator('#account-filter [value=hit]').evaluate(el=>el.hidden),false)
 await page.locator('#account-filter').selectOption('hit')
 assert.equal(await page.locator('.history-row').count(),1)
 await page.locator('.history-row').first().getByRole('button',{name:'报告'}).click()
 await page.getByText(/0.98.*response.completed/).waitFor()
 await page.keyboard.press('Escape')
 await page.locator('#show-accounts').click()
 await page.locator('#kind').selectOption('candy')
 await page.locator('#all').check()
 await page.locator('#parallel').fill('2')
 await page.locator('#account-search').fill('us-east')
 assert.match(await page.locator('#selected-count').textContent(),/已选 1 个.*隐藏/)
 await page.locator('#start').click();await done()
 assert.deepEqual(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='start' && c.data.kind==='candy').map(c=>c.data.account_id)),['account-us-east'])
 await page.locator('#account-search').fill('')
 await page.locator('#start').click();await done()
 assert.equal(await page.evaluate(()=>fixture.maxActiveSteps),2)
 assert.deepEqual(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='steps').slice(-2).map(c=>c.data.runs.length)),[2,2])
 await page.locator('#show-history').click()
 await page.locator('#pagination').waitFor()
 assert.equal(await page.locator('.history-row').count(),25)
 await page.locator('#next').click()
 assert.match(await page.locator('#page-number').textContent(),/2 \//)
 await page.locator('#prev').click()
 await page.screenshot({path:shots+'/history-020.png'})
 await page.locator('#show-accounts').click()
 await page.locator('#clear').click()
 await page.evaluate(()=>{document.documentElement.dataset.theme='dark'})
 for(const [width,height] of [[1141,850],[900,420],[768,1024],[375,812],[320,700]]){
   await page.setViewportSize({width,height})
   assert.deepEqual(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,String(width))
   assert.ok(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Inner frame overflow '+width)
   if(width===375)await page.screenshot({path:shots+'/mobile-020.png'})
 }
 await page.reload();await ready()
 await east.locator('.select-account').check()
 await page.evaluate(()=>{fixture.revokeKey=true})
 await page.locator('#refresh').click();await ready()
 assert.equal(await page.locator('#key').inputValue(),'')
 assert.equal(await page.locator('.select-account:checked').count(),0)
 assert.equal(await page.locator('#start').isDisabled(),true)
 await page.locator('#key').selectOption('single')
 await page.locator('#show-history').click()
 await page.locator('#account-filter').selectOption('pending')
 await page.locator('.history-row .run summary').filter({hasText:'待继续'}).first().click()
 await page.locator('.resume').first().waitFor()
 assert.equal(await page.locator('.resume').first().isDisabled(),true)
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='step').length),0)
 await page.evaluate(async()=>{
   const pending=runs.find(r=>r.status==='ready')
   const before=fixture.calls.filter(c=>c.path==='run' && c.data.id===pending.id).length
   await fullRun(pending)
   await fullRun(pending)
   if(fixture.calls.filter(c=>c.path==='run' && c.data.id===pending.id).length!==before+2)throw Error('A pending report was cached')
 })
 // Old drawing failures must show the request error in list, report and history.
 await page.setViewportSize({width:1440,height:1100})
 await page.evaluate(()=>{
  const saved=JSON.parse(localStorage.getItem('runs')),base={...saved[0],created_at:Date.now(),key_id:'k',status:'completed',kind:'pelican',effort:'high',jobs:[{}],report:{error:'绘图回答缺少 HTML/SVG 或超过 256 KiB'}}
  const failed={status:'failed',error:'模型请求超时',duration_ms:120000,request_id:'fixture-timeout',answer:''}
  saved.unshift({...base,id:'r900',slot:900,account_id:'account-us-east',attempts:[failed]},
   {...base,id:'r901',slot:901,account_id:'account-us-west',attempts:[{status:'completed',answer:'没有绘图代码'}]},
   {...base,id:'r902',slot:902,account_id:'account-us-east',kind:'donald',attempts:[failed],report:{error:'模型请求超时'}},
   {...base,id:'r903',slot:903,account_id:'account-no-email',kind:'donald',effort:'xhigh',status:'ready',attempts:[],report:null})
  localStorage.setItem('runs',JSON.stringify(saved))
 })
 await page.reload();await ready()
 await page.locator('#kind').selectOption('pelican')
 assert.match(await page.locator('#hint').textContent(),/600 秒/)
 assert.match(await east.locator('.recent-result').textContent(),/请求失败.*模型请求超时/)
 assert.equal(await account('account-us-west').locator('.recent-result').textContent(),'绘图回答缺少 HTML/SVG')
 await east.getByRole('button',{name:'报告',exact:true}).click()
 await page.locator('#record-content .sample').first().waitFor()
 assert.match(await page.locator('#record-content .result').textContent(),/请求失败.*模型请求超时/)
 assert.match(await page.locator('#record-content').textContent(),/fixture-timeout/)
 assert.doesNotMatch(await page.locator('#record-content').textContent(),/256 KiB/)
 await page.locator('#close-record').click()
 await east.locator('.account-history > summary').click()
 await east.locator('[data-run="r900"] .result').waitFor()
 assert.match(await east.locator('[data-run="r900"] .result').textContent(),/请求失败.*模型请求超时/)
 await page.locator('#kind').selectOption('donald')
 assert.match(await east.locator('.recent-result').textContent(),/请求失败.*模型请求超时/)
 // Resume uses the saved xhigh effort, even when the current form shows low.
 const pausedDrawing=account('account-no-email')
 await pausedDrawing.locator('.account-history > summary').click()
 await pausedDrawing.locator('[data-run="r903"] > summary').click()
 await pausedDrawing.locator('.resume').click();await done()
 assert.match(await pausedDrawing.locator('.recent-result').textContent(),/1 \/ 10 笔/)
 assert.deepEqual(await page.evaluate(()=>fixture.calls.filter(c=>['draw','draw-status','step','steps'].includes(c.path)).map(c=>[c.path,c.data.runs])),[['draw',[{id:'r903',slot:903}]],['draw-status',[{id:'r903',slot:903}]]])
 await page.locator('#kind').selectOption('pelican')
 await page.locator('#effort').selectOption('medium')
 await east.locator('.test-account').click();await done()
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='steps').length),1)
 // Pause does not cancel the accepted batch. Completed IDs are removed from later polls.
 await page.reload();await ready()
 await page.locator('#kind').selectOption('pelican')
 await page.locator('#effort').selectOption('high')
 await page.locator('#parallel').fill('2')
 for(const id of ['account-us-east','account-us-west','account-pending'])await account(id).locator('.select-account').check()
 await page.evaluate(()=>{fixture.slowDraw='account-us-west'})
 await page.locator('#start').click()
 await page.waitForFunction(()=>document.getElementById('progress-detail').textContent.includes('等待后台绘图'))
 await page.locator('#pause').click()
 assert.equal(await page.locator('#start').isDisabled(),true)
 await page.getByText('已暂停，可在历史记录中继续',{exact:true}).waitFor()
 assert.deepEqual(await page.evaluate(()=>fixture.calls.filter(c=>['draw','draw-status','step','steps'].includes(c.path)).map(c=>[c.path,c.data.runs.length])),[['draw',2],['draw-status',2],['draw-status',1]])
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='start').length),2)
 for(const id of ['account-us-east','account-us-west'])assert.match(await account(id).locator('.recent-result').textContent(),/绘图已生成/)
 // A partial rejection still waits for the accepted drawing and stops later groups.
 await page.evaluate(()=>{fixture.calls=[];fixture.rejectDraw='account-us-west'})
 await page.locator('#start').click()
 await page.getByText('执行已中止，请刷新历史核对请求状态',{exact:true}).waitFor()
 assert.match(await page.locator('#error').textContent(),/模拟后台拒绝/)
 assert.deepEqual(await page.evaluate(()=>fixture.calls.filter(c=>['draw','draw-status','step','steps'].includes(c.path)).map(c=>[c.path,c.data.runs.length])),[['draw',2],['draw-status',1]])
 assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.path==='start').length),2)
 assert.match(await east.locator('.recent-result').textContent(),/绘图已生成/)
 await page.evaluate(()=>{fixture.calls=[];fixture.failDrawStatus=true})
 await east.locator('.test-account').click()
 await page.getByText('模拟绘图查询中断',{exact:true}).waitFor()
 await page.waitForFunction(()=>!document.getElementById('refresh').disabled)
 assert.deepEqual(await page.evaluate(()=>fixture.calls.filter(c=>['draw','draw-status','step','steps'].includes(c.path)).map(c=>c.path)),['draw','draw-status'])
 assert.match(await east.locator('.recent-result').textContent(),/请求未确认/)
 const maxBridge=await page.evaluate(async()=>{
  let active=0,max=0
  window.codexProxyPlugin.request=async()=>{active++;max=Math.max(active,max);await new Promise(resolve=>setTimeout(resolve,10));active--;return {status:200,contentType:'application/json',body:new TextEncoder().encode('{}').buffer}}
  await Promise.all(Array.from({length:20},()=>api('history',{cursor:0})))
  return max
 })
 assert.equal(maxBridge,7,'The plugin must leave room under CPS bridge concurrency limit')
 // Simulate long model runs without waiting ten real minutes. Count only submissions and status polls.
 await page.clock.install({time:new Date('2030-01-01T00:00:00Z')})
 await page.reload();await ready()
 await page.clock.pauseAt(new Date('2030-01-01T00:01:00Z'))
 const timedDraw=async(kind,effort,drawDelayMs,drawAckMs=0)=>{
  await page.locator('#kind').selectOption(kind)
  await page.locator('#effort').selectOption(effort)
  await page.evaluate(timing=>{Object.assign(fixture,{calls:[]},timing)},{drawDelayMs,drawAckMs})
  await east.locator('.test-account').click()
  assert.equal(await page.locator('#start').getAttribute('aria-busy'),'true')
 }
 const drawCounts=()=>page.evaluate(()=>['start','draw','draw-status','step','steps'].map(path=>fixture.calls.filter(c=>c.path===path).length))
 await timedDraw('pelican','high',596_000)
 await page.clock.runFor(392_000)
 assert.deepEqual(await drawCounts(),[1,1,98,0,0])
 assert.match(await page.locator('#progress-detail').textContent(),/等待后台绘图/)
 await page.clock.runFor(204_000)
 await done()
 assert.deepEqual(await drawCounts(),[1,1,149,0,0])
 assert.match(await east.locator('.recent-result').textContent(),/绘图已生成/)
 // The 30s completion window starts after the 600s model budget, independent of the submission handshake.
 await timedDraw('donald','xhigh',628_000,45_000)
 await page.clock.runFor(45_000)
 assert.deepEqual(await drawCounts(),[1,1,0,0,0])
 await page.clock.runFor(604_000)
 assert.deepEqual(await drawCounts(),[1,1,151,0,0])
 assert.equal(await page.locator('#start').getAttribute('aria-busy'),'true')
 await page.clock.runFor(24_000)
 await done()
 assert.deepEqual(await drawCounts(),[1,1,157,0,0])
 assert.match(await east.locator('.recent-result').textContent(),/1 \/ 10 笔/)
 // A late result must not cause extra polling, a second submission, or a synchronous fallback.
 await timedDraw('pelican','high',632_000)
 await page.clock.runFor(629_999)
 assert.equal(await page.locator('#start').getAttribute('aria-busy'),'true')
 await page.clock.runFor(1)
 assert.match(await page.locator('#error').textContent(),/等待绘图结果超时/)
 assert.equal(await page.locator('#start').getAttribute('aria-busy'),'false')
 assert.match(await east.locator('.recent-result').textContent(),/请求未确认/)
 await page.clock.runFor(60_000)
 assert.deepEqual(await drawCounts(),[1,1,157,0,0])
 await timedDraw('pelican','xhigh',0,51_000)
 await page.clock.runFor(50_000)
 assert.match(await page.locator('#error').textContent(),/未确认后台是否接收绘图/)
 await page.clock.runFor(10_000)
 assert.deepEqual(await drawCounts(),[1,1,0,0,0])
 assert.deepEqual(errors,[])
 console.log('Browser QA passed: early Key selection, stale grants, background history, metadata failures, six test types, key scope, group and plan filters, visible selection, bounded batches, report and history pagination, legacy records, pause/resume, 600s drawing and 630s polling deadlines, SVG isolation, keyboard, mobile, dark theme, request safety, reduced motion')
}finally{await browser.close();server.close()}
