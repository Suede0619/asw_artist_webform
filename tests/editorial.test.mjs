import assert from 'node:assert/strict';
import { randomUUID, createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { createApp } from '../server/app.mjs';
import { loadConfig } from '../server/config.mjs';
import { renderIssue, createNewsletter } from '../server/editorial-newsletter.mjs';
import { mailchimpClient, stripePayments } from '../server/editorial-integrations.mjs';
import programs from '../server/editorial/event-images.json' with {type:'json'};
import { discoverCalendar, sourceEvents } from '../server/editorial-sources.mjs';
import { denverTime, offsetDate, isIssueDate } from '../shared/editorial.mjs';

const local = () => denverTime().slice(0,10);
const nextIssue = () => Array.from({length:8},(_,i)=>offsetDate(local(),i+1)).find(isIssueDate);
const image = await sharp({create:{width:1200,height:750,channels:3,background:'#8a543d'}}).jpeg().toBuffer();
const values = overrides => ({
  city:'taos', kind:'opening', title:'An edited opening',venue:'Example Gallery',address:'1 Plaza, Taos, NM',admission:'Free',
  startDate:offsetDate(local(),1),endDate:offsetDate(local(),1),startTime:'16:00',endTime:'18:00',
  source:'https://events.example.com/opening',summary:'The gallery opens an exhibition of work in clay.',
  contact:'editor@example.com',imageAlt:'Work in clay',imageRights:true,...overrides,
});
async function fixture(t) {
  const folder=await mkdtemp(join(tmpdir(),'asw-editorial-'));
  const config=loadConfig({
    DATA_DIR:folder,REVIEWER_PASSWORD:'staff testing only',MAIL_DISABLED:'1',EDITORIAL_ENABLED:'1',
    EDITORIAL_SPONSOR_PRICE_CENTS:'15000',
  });
  const state=createApp(config, { serveUi:false });
  const server=state.app.listen(0,'127.0.0.1');
  await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
  t.after(async()=>{
    await new Promise(done=>server.close(done));
    state.db.close();
    await rm(folder,{recursive:true,force:true});
  });
  const origin='http://127.0.0.1:'+server.address().port;
  const get=(path,cookie)=>fetch(origin+path,{headers:cookie?{cookie}:{}});
  const change=(path,body,cookie)=>fetch(origin+path,{method:'POST',headers:{
    'x-intake-request':'1','content-type':'application/json',...(cookie?{cookie}:{}),
  },body:JSON.stringify(body)});
  async function approve(id,body,cookie) {
    const r=await change('/api/review/editorial/records/'+id,{revision:1,action:'approve',clearance:true,...body},cookie);
    assert.equal(r.status,200,await r.clone().text());
    return r.json();
  }
  return { ...state,get,change,approve,origin,config };
}
async function submit(f,category,fields,key=randomUUID()) {
  const form=new FormData();
  for(const [name,value] of Object.entries(fields)) form.append(name,value===true?'on':String(value));
  form.append('image',new Blob([image],{type:'image/jpeg'}),'fixture.jpg');
  const r=await fetch(f.origin+'/api/editorial/submissions/'+category,{
    method:'POST',headers:{'x-intake-request':'1','idempotency-key':key},body:form,
  });
  assert.equal(r.status,201,await r.clone().text());
  return r.json();
}
async function signIn(f) {
  const r=await f.change('/api/review/login',{password:'staff testing only'});
  assert.equal(r.status,200);
  return r.headers.get('set-cookie').split(';')[0];
}

test('production labels stay in the calendar record and off public images',async t=>{
  const f=await fixture(t);
  const cookie=await signIn(f);
  const imageCredit='AI-generated image · Example Studio';
  const item=await submit(f,'calendar',values({imageCredit,imageAlt:'AI illustration'}));
  await f.approve(item.id,{},cookie);
  const [shown]=(await f.editorial.calendar()).all;
  assert.equal(shown.imageCredit,undefined);
  assert.equal(shown.imageAlt,shown.title);
  const row=await f.db.prepare('SELECT approved FROM editorial_records WHERE id=?').get(item.id);
  assert.equal(JSON.parse(row.approved).imageCredit,imageCredit);
});

test('a public submission is private until approval and leaves the rolling window after it ends',async t=>{
  const f=await fixture(t);
  const key=randomUUID();
  const first=await submit(f,'calendar',values(),key);
  const again=await submit(f,'calendar',values(),key);
  assert.equal(first.id,again.id);
  assert.equal((await f.get('/api/review/editorial')).status,401);
  const cookie=await signIn(f);
  const queue=await (await f.get('/api/review/editorial',cookie)).json();
  assert.equal(queue.records.length,1);
  const photo=queue.records[0].image_id;
  assert.equal((await f.get('/api/editorial/media/'+photo)).status,404);
  const credit = await f.db.prepare('SELECT credit,status FROM photo_credits WHERE image=?').get('/api/editorial/media/'+photo);
  assert.equal(credit.status,'source');
  assert.match(credit.credit,/Event submission/);
  assert.equal((await f.get('/api/review/editorial/media/'+photo,cookie)).status,200);
  assert.equal((await (await f.get('/api/editorial/calendar')).json()).entries.length,0);
  const approved=await f.approve(first.id,{summary:'An opening for ceramic work.'},cookie);
  const feed=await (await f.get('/api/editorial/calendar')).json();
  assert.equal(feed.entries[0].summary,'An opening for ceramic work.');
  assert.equal(feed.entries[0].contact,undefined);
  assert.equal((await f.get('/api/editorial/media/'+photo)).status,200);
  const later=await f.editorial.calendar({now:new Date(offsetDate(local(),2)+'T18:00:00Z')});
  assert.equal(later.week.length,0);
  assert.equal(later.all[0].ended,true);
  const reply=await f.change('/api/review/editorial/records/'+first.id,{revision:approved.revision,action:'withdraw'},cookie);
  assert.equal(reply.status,200);
  assert.equal((await f.get('/api/editorial/media/'+photo)).status,404);
});

test('calendar photo credits change only when the corresponding image is approved',async t=>{
  const f=await fixture(t);
  const cookie=await signIn(f);
  const item=await submit(f,'calendar',values({imageCredit:'First photographer'}));
  const entries=async()=> (await (await f.get('/api/editorial/calendar')).json()).entries;
  assert.deepEqual(await entries(),[]);
  const first=await f.approve(item.id,{},cookie);
  const [published]=await entries();
  assert.equal(published.imageCredit,'First photographer');
  assert.equal(published.imageRights,undefined);
  assert.equal(published.contact,undefined);
  const path='/api/review/editorial/records/'+item.id;
  const edit=await f.change(path,{revision:first.revision,action:'revise'},cookie);
  const next=await f.editorial.attach(item.id,(await edit.json()).revision,image,'Updated view','Second photographer',
    {source:'https://example.com/private-photo'});
  assert.deepEqual(await entries(),[published]);
  assert.equal((await f.get('/api/editorial/media/'+next.image_id)).status,404);
  const updated=await f.approve(item.id,{revision:next.revision},cookie);
  const [replacement]=await entries();
  assert.equal(replacement.imageCredit,'Second photographer');
  assert.equal(replacement.image,'/api/editorial/media/'+next.image_id);
  assert.equal(replacement.imageSource,undefined);
  assert.equal((await f.get(published.image)).status,404);
  assert.equal((await f.change(path,{revision:updated.revision,action:'withdraw'},cookie)).status,200);
  assert.deepEqual(await entries(),[]);
  assert.equal((await f.get(replacement.image)).status,404);
});

test('discovery ranks official rows, deduplicates them, and sends source changes for approval',async t=>{
  const f=await fixture(t);
  const url='https://events.example.com/list';
  const day=offsetDate(local(),2);
  const item={ '@type':'ExhibitionEvent',name:'A show',description:'A new ceramics show.',location:{name:'Example Gallery'},
    startDate:day,endDate:offsetDate(day,3),url:'https://events.example.com/show' };
  const settings={sources:[{url,city:'taos'}],modelKey:'fake',model:'fake'};
  const fetcher=async request=>request.includes('api.openai.com') ?
    Response.json({output:[{content:[{type:'output_text',text:JSON.stringify({ranked:[{id:'0',copy:'The gallery presents work in clay.'}]})}]}]}) : Response.json([item,item]);
  assert.equal(sourceEvents(JSON.stringify([{...item,url:'https://unapproved.example.com/show'}]),settings.sources[0]).length,0);
  const unpadded={ ...item,'@type':'Event',startDate:'2026-12-4T16:00-7:00',endDate:'2026-12-4T18:00-7:00' };
  assert.equal(sourceEvents(JSON.stringify(unpadded),settings.sources[0])[0].info.startTime,'16:00');
  const first=await discoverCalendar(f.editorial,settings,new Date(),fetcher);
  assert.equal(first.mode,'ai');
  assert.equal(first.changed,1);
  const initial=(await f.editorial.reviewQueue())[0];
  assert.equal(initial.draft.summary,'The gallery presents work in clay.');
  assert.equal((await discoverCalendar(f.editorial,settings,new Date(),fetcher)).changed,0);
  item.endDate=offsetDate(day,4);
  assert.equal((await discoverCalendar(f.editorial,settings,new Date(),fetcher)).changed,1);
  assert.equal((await f.editorial.get(initial.id)).revision,2);
});

test('a contributor must supply a photo before a submission can enter review',async t=>{
  const f=await fixture(t);
  const form=new FormData();
  const fields=values({organizer:'Example Organizer',imageCredit:'Unattached credit'});
  for(const [name,value] of Object.entries(fields)) {
    if (!['imageAlt','imageRights'].includes(name)) form.append(name,value);
  }
  const result=await fetch(f.origin+'/api/editorial/submissions/calendar',{
    method:'POST',headers:{'x-intake-request':'1','idempotency-key':randomUUID()},body:form,
  });
  assert.equal(result.status,422,await result.clone().text());
  assert.equal((await f.editorial.reviewQueue()).length,0);
});

test('event source adapters preserve organizer dates without inventing an ending time',()=>{
  const now=new Date('2026-12-06T14:00:00Z');
  const taos=sourceEvents('<article class="tca-card"><h3 class="tca-card__title"><a href="https://tcataos.org/events/new-show/">Gallery opening</a></h3><time class="tca-times__date" datetime="2026-12-11">Friday</time><ul><li class="tca-slot__time">6:30 PM</li></ul></article>',
    {url:'https://tcataos.org/events/',city:'taos',venue:'Taos Center for the Arts',adapter:'taos-center'},now);
  const santaFe=sourceEvents('<a href="https://www.okeeffemuseum.org/events/new-show/" class="FlexibleGridListing-grid-item-link"><h3>Art program</h3><p class="FlexibleGridListing-grid-item-location">A community venue</p><p>Saturday, December 12 10:30 AM</p></a>',
    {url:'https://www.okeeffemuseum.org/events/',city:'santa-fe',venue:'Georgia O’Keeffe Museum',adapter:'okeeffe-events'},now);
  assert.deepEqual([...taos,...santaFe].map(({info})=>[info.city,info.startDate,info.startTime,info.endTime,info.endTimeUnlisted]),[
    ['taos','2026-12-11','18:30','',true],['santa-fe','2026-12-12','10:30','',true],
  ]);
});

test('Mailchimp upserts the same email with confirmation and keeps an existing status under recipient control',async()=>{
  const requests=[];
  const mailchimp=mailchimpClient({key:'fake-us5',audience:'weekly'},async (url,options)=>{
    requests.push({url,method:options.method,body:JSON.parse(options.body)});
    return Response.json({});
  });
  await mailchimp.subscribe(' Art@Example.com ');
  await mailchimp.subscribe('art@example.com');
  assert.deepEqual(requests[0],requests[1]);
  assert.match(requests[0].url,/^https:\/\/us5\.api\.mailchimp\.com\/3\.0\/lists\/weekly\/members\/[a-f0-9]{32}$/);
  assert.deepEqual(requests[0].body,{email_address:'art@example.com',status_if_new:'pending'});
  assert.equal(requests[0].method,'PUT');
});

test('weekly approved snapshots use escaped email HTML and return for review if an event changes',async t=>{
  const f=await fixture(t);
  const cookie=await signIn(f);
  const thursday=nextIssue();
  const calendar=await submit(f,'calendar',values({startDate:thursday,endDate:thursday,title:'Clay & <Light>'}));
  const record=await f.approve(calendar.id,{},cookie);
  const settings={origin:'https://artsouthwest.example',address:'Example mailing address',mailchimp:{send:false},sources:[]};
  const weekly=createNewsletter(f.editorial,settings,async()=>[
    {slug:'example-maker',name:'Example Maker',city:'Arroyo Seco, NM',bio:'Clay vessels made in Arroyo Seco.',portrait:{id:'photo',credit:'Example Studio'}},
  ]);
  const a=await weekly.prepare(thursday);
  const issue=JSON.parse(a.contents);
  assert.equal('imageCredit' in issue.artist,false);
  assert.equal(issue.artist.imageAlt,'Example Maker');
  const archived=structuredClone(issue);
  archived.artist.imageCredit='Former portrait credit';
  archived.events[0].imageCredit='Artwork credit';
  await f.editorial.db.prepare('UPDATE editorial_issues SET contents=? WHERE issue_date=?').run(JSON.stringify(archived),thursday);
  const previous=await weekly.get(thursday);
  assert.equal('imageCredit' in previous.contents.artist,false);
  assert.equal(previous.contents.events[0].imageCredit,'Artwork credit');
  await f.editorial.db.prepare('UPDATE editorial_issues SET contents=? WHERE issue_date=?').run(a.contents,thursday);
  const html=renderIssue(JSON.parse(a.contents),settings);
  assert.match(html.html,/Clay &amp; &lt;Light&gt;/);
  assert.match(html.html,/\*\|UNSUB\|\*/);
  assert.match(html.plain,/utm_campaign=weekly-/);
  assert.match(html.html,/\/taos\/artists\/example-maker/);
  assert.equal((await weekly.approve(thursday,a.digest,'verified')).state,'approved');
  assert.equal((await f.change('/api/review/editorial/records/'+calendar.id,{revision:record.revision,action:'withdraw'},cookie)).status,200);
  const b=await weekly.prepare(thursday);
  assert.equal(b.state,'draft');
  assert.notEqual(b.digest,a.digest);
  await assert.rejects(weekly.approve(thursday,a.digest,''),{status:409});
});

test('the weekly job submits approved Mailchimp content once and reconciles a lost send response',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-03T17:00:00Z')});
  const f=await fixture(t);
  const cookie=await signIn(f);
  const thursday=local();
  const event=await submit(f,'calendar',values());
  await f.approve(event.id,{},cookie);
  const settings={origin:'https://artsouthwest.example',address:'Example mailing address',sources:[],
    mailchimp:{send:true,key:'fake-us5',audience:'audience',replyTo:'editor@example.com'}};
  let sendCalls=0;
  let campaign;
  const fakeMail=async (url,request)=>{
    const path=new URL(url).pathname;
    if (path==='/3.0/campaigns' && request.method==='GET') return Response.json({campaigns:[]});
    if (path==='/3.0/campaigns' && request.method==='POST') {
      assert.equal(JSON.parse(request.body).recipients.list_id,'audience');
      campaign={id:'example',status:'save'};
      return Response.json(campaign);
    }
    if (path==='/3.0/campaigns/example/content') {
      const body=JSON.parse(request.body);
      assert.match(body.html,/\*\|UNSUB\|\*/);
      assert.match(body.plain_text,/An edited opening/);
      return new Response(null,{status:204});
    }
    if (path==='/3.0/campaigns/example/send-checklist') return Response.json({is_ready:true});
    if (path==='/3.0/campaigns/example/actions/send') {
      sendCalls++;
      campaign.status='sending';
      return Response.json({}, {status:503});
    }
    if (path==='/3.0/campaigns/example') return Response.json(campaign);
    if (path==='/3.0/reports/example') return Response.json({ emails_sent:50,bounces:{soft_bounces:2},
      opens:{unique_opens:12},clicks:{unique_subscriber_clicks:8},unsubscribed:1 });
    throw new Error('Unexpected Mailchimp request '+path);
  };
  const weekly=createNewsletter(f.editorial,settings,async()=>[],fakeMail);
  const draft=await weekly.prepare(thursday);
  await weekly.jobs();
  assert.equal(sendCalls,0);
  await weekly.approve(thursday,draft.digest,'');
  t.mock.timers.setTime(Date.now()+6*60000);
  await weekly.jobs();
  assert.equal(sendCalls,1);
  assert.equal((await weekly.get(thursday)).state,'approved');
  assert.ok((await weekly.get(thursday)).dispatch_started_at);
  t.mock.timers.setTime(Date.now()+6*60000);
  await weekly.jobs();
  assert.equal(sendCalls,1);
  assert.equal((await weekly.get(thursday)).state,'approved');
  const after=await f.editorial.get(event.id);
  await f.change('/api/review/editorial/records/'+event.id,{revision:after.revision,action:'withdraw'},cookie);
  assert.equal((await weekly.prepare(thursday)).digest,draft.digest);
  campaign.status='sent';
  t.mock.timers.setTime(Date.now()+86400000);
  await weekly.jobs();
  assert.equal(sendCalls,1);
  assert.equal((await weekly.get(thursday)).state,'sent');
  assert.deepEqual(await weekly.report(thursday),{sent:50,bounces:2,opens:12,clicks:8,unsubscribes:1});
});

test('curator schedule corrections preserve the current entry until the writer approves the revision',async t=>{
  const f=await fixture(t);
  const cookie=await signIn(f);
  const item=await submit(f,'calendar',values());
  const first=await f.approve(item.id,{},cookie);
  const edit=await f.change('/api/review/editorial/records/'+item.id,{revision:first.revision,action:'revise'},cookie);
  assert.equal(edit.status,200);
  const revision=await edit.json();
  assert.equal(revision.state,'pending');
  assert.equal((await f.editorial.calendar()).week.length,1);
  await f.approve(item.id,{revision:revision.revision,schedule:{
    startDate:first.approved.startDate,endDate:first.approved.endDate,startTime:'16:00',endTime:'18:00',scheduleStatus:'canceled',
  }},cookie);
  const updated=await f.editorial.calendar();
  assert.equal(updated.week.length,0);
  assert.equal(updated.all[0].scheduleStatus,'canceled');
});

test('signed Stripe events can reserve and pay one approved ad without recording a duplicate',async t=>{
  const f=await fixture(t);
  const cookie=await signIn(f);
  const proposal=await submit(f,'sponsor',{organization:'Example Studio',contact:'ads@example.com',issueDate:nextIssue(),
    title:'Sponsored studio visit',summary:'Private previews at the studio.',destination:'https://example.org/',
    imageAlt:'Studio facade',imageRights:true,imageCredit:'Studio photographer'});
  const record=await f.approve(proposal.id,{},cookie);
  assert.equal((await f.get('/api/editorial/media/'+record.image_id)).status,404);
  const weekly=createNewsletter(f.editorial,{origin:'https://artsouthwest.example',sources:[],mailchimp:{send:false}},async()=>[]);
  const sponsor=async()=>JSON.parse((await weekly.prepare(record.draft.issueDate)).contents).sponsor;
  assert.equal(await sponsor(),null);
  const signingSecret='fake-whsec';
  const state=stripePayments(f.editorial,{key:'fake-test-key',webhook:signingSecret},'https://artsouthwest.example',
    async()=>Response.json({id:'cs_test_example',status:'open',url:'https://checkout.stripe.com/test'}));
  await assert.rejects(state.status(proposal.id,'bad'),{status:404});
  assert.equal(await state.checkout(proposal.id,proposal.token),'https://checkout.stripe.com/test');
  const event=Buffer.from(JSON.stringify({type:'checkout.session.completed',data:{object:{
    id:'cs_test_example',amount_total:15000,currency:'usd',payment_status:'paid',
    metadata:{record_id:proposal.id,issue_date:record.draft.issueDate,revision:String(record.revision)},
  }}}));
  const timestamp=Math.floor(Date.now()/1000);
  const signature='t='+timestamp+',v1='+createHmac('sha256',signingSecret).update(timestamp+'.').update(event).digest('hex');
  await assert.rejects(state.receive(event,'t='+timestamp+',v1=invalid'),{status:400});
  await state.receive(event,signature);
  await state.receive(event,signature);
  assert.equal((await state.status(proposal.id,proposal.token)).state,'paid');
  assert.equal((await f.get('/api/editorial/media/'+record.image_id)).status,200);
  const paid=await sponsor();
  assert.equal(paid.imageCredit,'Studio photographer');
  assert.equal(paid.contact,undefined);
  assert.equal(paid.imageRights,undefined);
  await weekly.jobs(new Date(offsetDate(record.draft.issueDate,1)+'T16:00:00Z'));
  assert.equal((await state.status(proposal.id,proposal.token)).state,'refund_review');
});

test('an expired reservation reconciles with Stripe after a lost webhook',async t=>{
  const f=await fixture(t);
  const cookie=await signIn(f);
  const proposal=await submit(f,'sponsor',{organization:'Example Studio',contact:'ads@example.com',issueDate:nextIssue(),
    title:'Sponsored studio visit',summary:'Private previews at the studio.',destination:'https://example.org/',
    imageAlt:'Studio facade',imageRights:true});
  const record=await f.approve(proposal.id,{},cookie);
  const session={id:'cs_test_expiry',status:'open',url:'https://checkout.stripe.com/test',
    metadata:{record_id:proposal.id,issue_date:record.draft.issueDate,revision:String(record.revision)}};
  const state=stripePayments(f.editorial,{key:'test',webhook:'test'},'https://artsouthwest.example',
    async()=>Response.json(session));
  await state.checkout(proposal.id,proposal.token);
  session.status='expired';
  await state.reconcile(new Date(Date.now()+86400001));
  assert.equal((await state.status(proposal.id,proposal.token)).state,'released');
});

const officialSettings=()=>({sources:[{
  url:'https://harwoodmuseum.org/event-type/harwood-events/',city:'taos',
  venue:'Harwood Museum of Art',timeZone:'America/Denver',
}]});
const eventOn=(slug,date,overrides={})=>({
  '@type':'Event',name:'Gallery tour '+slug,description:'This event is free. Organizer details.',
  url:'https://harwoodmuseum.org/events/'+slug+'/',startDate:date+'T16:00-7:00',endDate:date+'T18:00-7:00',...overrides,
});

test('source checks retry temporary outages once and distinguish empty sources from access errors',async t=>{
  const f=await fixture(t);
  const settings=officialSettings();
  const url=settings.sources[0].url;
  let attempts=0;
  const run=fetcher=>discoverCalendar(f.editorial,settings,new Date(),fetcher);
  const retry=await run(async(_url,options)=>{
    assert.equal(options.redirect,'error');
    return ++attempts===1?new Response(null,{status:503}):Response.json([]);
  });
  assert.equal(attempts,2);
  assert.equal(retry.sourceIssues[url],'No calendar entries recognized');
  const denied=await run(async()=>{ attempts++; return new Response('private error',{status:403}); });
  assert.equal(attempts,3);
  assert.equal(denied.sourceIssues[url],'Calendar returned HTTP 403');
  assert.doesNotMatch(JSON.stringify(denied),/private error/);
});

test('official calendar occurrences stay visible without venue photos, with stable IDs and staff decisions',async t=>{
  const f=await fixture(t);
  const settings=officialSettings();
  const day=offsetDate(local(),24);
  const item=eventOn('july-tour',day);
  const fetcher=async ()=>Response.json([item,item,{...item,url:'https://harwoodmuseum.org/outside/other/'}]);
  const run=()=>discoverCalendar(f.editorial,settings,new Date(),fetcher);
  const first=await run();
  assert.equal(first.published,1);
  assert.equal((await run()).changed,0);
  const {week,upcoming}=await f.editorial.calendar();
  assert.equal(week.length,0);
  assert.equal(upcoming.length,1);
  const row=upcoming[0];
  assert.match(row.address,/Ledoux/);
  assert.equal(row.image,'');
  assert.equal(row.imageAlt,'');
  assert.ok(!row.imageCredit && !row.imageSource && !row.venueGroup);
  assert.equal((await f.editorial.get(row.id)).draft.imageRights,false);
  assert.equal(row.admission,'Free');
  assert.equal(row.startTime,'16:00');
  assert.equal(row.endTime,'18:00');
  assert.ok(!row.summary.includes('Organizer details'));
  const byDate=async target=>(await (await f.get('/api/editorial/calendar?day='+target+'&until='+target)).json()).entries;
  assert.equal((await byDate(day))[0].id,row.id);
  assert.equal((await byDate(local())).length,0);
  item.startDate=day+'T14:00-07:00';
  assert.equal((await run()).changed,1);
  assert.equal((await byDate(day))[0].id,row.id);
  assert.equal((await byDate(day))[0].startTime,'14:00');
  item.eventStatus='https://schema.org/EventCancelled';
  await run();
  assert.equal((await byDate(day)).length,0);
  assert.equal((await f.editorial.calendar()).all[0].scheduleStatus,'canceled');
  const cookie=await signIn(f);
  const record=await f.editorial.get(row.id);
  const remove=await f.change('/api/review/editorial/records/'+record.id,{revision:record.revision,action:'withdraw'},cookie);
  assert.equal(remove.status,200);
  item.eventStatus='https://schema.org/EventScheduled';
  assert.equal((await run()).changed,0);
  assert.equal((await f.editorial.calendar()).all.length,0);
  assert.equal((await f.change('/api/review/editorial/refresh',{})).status,401);
});

test('legacy approved-source drafts without pictures remain eligible, expired dates stay archived and form uploads remain private',async t=>{
  const f=await fixture(t);
  const settings=officialSettings();
  const day=offsetDate(local(),2);
  const old=eventOn('old',offsetDate(local(),-5));
  const next=eventOn('next',day);
  const declined=eventOn('declined',day);
  const cookie=await signIn(f);
  const draft=await submit(f,'calendar',values({source:next.url,organizer:'Form organizer',imageCredit:'Form photographer'}));
  const rows=sourceEvents(JSON.stringify([old,next,declined]),settings.sources[0]);
  for (const row of rows) await f.editorial.upsertCandidate(row.key,row.info);
  const rejected=(await f.editorial.reviewQueue()).find(row=>row.source_key===rows[2].key);
  assert.equal((await f.change('/api/review/editorial/records/'+rejected.id,{action:'decline',revision:1},cookie)).status,200);
  const run=()=>discoverCalendar(f.editorial,settings,new Date(),async()=>Response.json([next,declined]));
  assert.equal((await run()).published,2);
  assert.equal((await run()).changed,0);
  const {upcoming,all}=await f.editorial.calendar();
  assert.equal(upcoming.length,1);
  assert.equal(all.length,2);
  assert.equal(all.find(row=>row.ended).image,'');
  assert.equal((await f.editorial.get(draft.id)).state,'pending');
  assert.equal((await f.editorial.get(rejected.id)).state,'declined');
  assert.ok(!JSON.stringify(all).includes('Form photographer'));
});

test('old feed photos resolve by program across the calendar, desk and roundup without replacing uploads',async t=>{
  const f=await fixture(t);
  const date=nextIssue();
  const item=eventOn('lujan-gomez',date);
  const photo=programs[item.url];
  const settings=officialSettings();
  await discoverCalendar(f.editorial,settings,new Date(),async()=>Response.json([item,eventOn('unmapped',date)]));
  const {upcoming}=await f.editorial.calendar();
  const event=upcoming.find(row=>row.source===item.url);
  assert.equal(event.image,photo.image);
  const legacy={image:'/assets/venue.webp',imageAlt:'Facade',imageCredit:'Venue',venueGroup:'Museum'};
  for (const row of upcoming) {
    const {draft,approved}=await f.editorial.get(row.id);
    await f.db.prepare('UPDATE editorial_records SET draft=?,approved=? WHERE id=?')
      .run(JSON.stringify({...draft,...legacy}),JSON.stringify({...approved,...legacy}),row.id);
  }
  const {upcoming:fixed}=await f.editorial.calendar();
  assert.equal(fixed.length,2);
  assert.ok(!JSON.stringify(fixed).includes('Facade'));
  assert.equal(fixed.find(row=>row.id===event.id).imageCredit,photo.imageCredit);
  assert.equal((await f.editorial.get(event.id)).draft.image,photo.image);
  const weekly=createNewsletter(f.editorial,{origin:'https://example.test'},async()=>[]);
  const issue=JSON.parse((await weekly.prepare(date)).contents);
  assert.equal(issue.events.length,2);
  const html=renderIssue(issue,{origin:'https://example.test'}).html;
  assert.ok(html.includes(photo.image) && !html.includes('venue.webp'));
  const empty=fixed.find(row=>!row.image);
  const revise=async id=>f.editorial.decide(id,{revision:(await f.editorial.get(id)).revision,action:'revise'});
  const pending=await revise(empty.id);
  const cookie=await signIn(f);
  const edited=await f.approve(empty.id,{revision:pending.revision},cookie);
  assert.equal(edited.approved.image,'');
  const replace=await revise(event.id);
  const upload=await f.editorial.attach(event.id,replace.revision,image,'Actual show','Studio photographer');
  assert.equal((await f.editorial.calendar()).upcoming.find(row=>row.id===event.id).image,photo.image);
  await f.approve(event.id,{revision:upload.revision},cookie);
  assert.equal((await f.editorial.calendar()).upcoming.find(row=>row.id===event.id).image,'/api/editorial/media/'+upload.image_id);
});

test('a healthy feed must omit an event for at least one day before removing it, and can restore the same ID',async t=>{
  const f=await fixture(t);
  const settings=officialSettings();
  const date=offsetDate(local(),30);
  const a=eventOn('a',date),b=eventOn('b',date);
  const run=(n,events)=>discoverCalendar(f.editorial,settings,new Date(offsetDate(local(),n)+'T12:00:00Z'),async()=>Response.json(events));
  await run(0,[a,b]);
  const original=(await f.editorial.calendar()).upcoming.find(row=>row.source===a.url);
  assert.equal((await run(1,[])).removed,0);
  assert.equal((await run(2,[b])).removed,0);
  assert.equal((await run(3,[b])).removed,1);
  assert.equal((await f.editorial.calendar()).upcoming.length,1);
  assert.equal((await run(4,[a,b])).published,1);
  assert.equal((await f.editorial.calendar()).upcoming.find(row=>row.source===a.url).id,original.id);
});

test('calendar runs independent of newsletter jobs are leased across workers on Mountain Time',async t=>{
  const f=await fixture(t);
  const settings=officialSettings();
  let requests=0;
  const start=new Date('2027-07-04T10:55:00Z'); // 04:55 in New Mexico
  const tasks=createNewsletter(f.editorial,settings,async()=>[],async()=>{
    requests++;
    return Response.json([eventOn('july','2027-07-10')]);
  });
  await Promise.all([tasks.calendarJobs(start),tasks.calendarJobs(start)]);
  assert.equal(requests,1);
  await tasks.calendarJobs(new Date('2027-07-04T11:01:00Z'));
  assert.equal(requests,2);
  assert.deepEqual((await f.editorial.db.prepare('SELECT name FROM editorial_jobs ORDER BY name').all()).map(r=>r.name),
    ['calendar:2027-07-03','calendar:2027-07-04']);
  assert.equal((await f.editorial.db.prepare('SELECT * FROM editorial_issues').all()).length,0);
});

test('public exhibitions require confirmed image permission, visiting hours, admission and an address',async t=>{
  const f=await fixture(t);
  const fields=values({kind:'exhibition',startTime:'',endTime:'',hours:'Thursday through Saturday, 10 am–5 pm'});
  for (const missing of ['address','admission','hours','imageAlt','imageRights']) {
    const testFields={...fields};
    delete testFields[missing];
    await assert.rejects(()=>f.editorial.submit('calendar',testFields,image,randomUUID()),error=>error.name==='ZodError');
  }
  const id=(await submit(f,'calendar',fields)).id;
  assert.equal((await f.editorial.calendar()).upcoming.length,0);
  await f.approve(id,{},await signIn(f));
  assert.equal((await f.editorial.calendar()).upcoming[0].hours,fields.hours);
});

test('TCA day cards preserve multiple performances and match each end time against the venue details',async t=>{
  const f=await fixture(t);
  const input={url:'https://tcataos.org/events/',city:'taos',venue:'Taos Center for the Arts',adapter:'taos-center'};
  const url=input.url+'theater-show/';
  const day=offsetDate(local(),1);
  const list='<article class="tca-card" data-day="'+day+'"><h3 class="tca-card__title"><a href="'+url+'">Theater show</a></h3>'+
    '<span class="tca-slot__time">2pm</span><span class="tca-slot__time">7pm</span></article>';
  const details=['14','19'].map(hour=>({'@type':'TheaterEvent',url,startDate:day+'T'+hour+':00',endDate:day+'T'+(Number(hour)+1)+':30'}));
  let requests=0;
  const fetcher=async request=>{
    requests++;
    return new Response(request===input.url?list:'<main>Price: $12</main><script type="application/ld+json">'+JSON.stringify(details)+'</script>');
  };
  await discoverCalendar(f.editorial,{sources:[input]},new Date(),fetcher);
  assert.equal(requests,2);
  const times=(await f.editorial.calendar()).upcoming.map(row=>[row.startTime,row.endTime,row.admission]).sort();
  assert.deepEqual(times,[['14:00','15:30','$12'],['19:00','20:30','$12']]);
});

test('the editorial desk can correct public information without changing private contact and image rights',async t=>{
  const f=await fixture(t);
  const item=await submit(f,'calendar',values());
  const cookie=await signIn(f);
  const schedule={
    city:'santa-fe',kind:'event',title:'A winter show',venue:'Example Studio',
    source:'https://programs.example.test/show',imageAlt:'Close view of clay',imageCredit:'Studio photographer',
    address:'1 Plaza, Santa Fe, NM',admission:'$5',startDate:offsetDate(local(),3),endDate:offsetDate(local(),3),
    startTime:'15:00',endTime:'17:00',scheduleStatus:'scheduled',
  };
  const post=overrides=>f.change('/api/review/editorial/records/'+item.id,{
    revision:1,action:'approve',clearance:true,schedule:{...schedule,...overrides},
  },cookie);
  for (const invalid of [{source:'javascript:void(0)'},{admission:''},{address:''},{title:''},{imageAlt:''}]) {
    assert.equal((await post(invalid)).status,422);
  }
  assert.equal((await f.editorial.calendar()).upcoming.length,0);
  const approved=await post({contact:'other@example.test',imageRights:false,imageSource:'https://example.test/other'});
  assert.equal(approved.status,200,await approved.clone().text());
  const {draft}=await approved.json();
  assert.equal(draft.contact,values().contact);
  assert.equal(draft.imageRights,true);
  const [visible]=(await f.editorial.calendar()).upcoming;
  for (const [field,value] of Object.entries(schedule)) assert.equal(visible[field],value);
  assert.equal(visible.imageSource,undefined);
  assert.equal(visible.contact,undefined);
});

test('the editorial desk can reach the archive after the first 300 records',async t=>{
  const f=await fixture(t);
  const add=f.editorial.db.prepare(`INSERT INTO editorial_records
    (id,source_key,category,state,revision,draft,created_at,updated_at)
    VALUES (?,?,'calendar','approved',1,?,0,1)`);
  for (let index=0;index<301;index++) await add.run(randomUUID(),'fake-'+index,JSON.stringify({title:'Archive '+index}));
  const cookie=await signIn(f);
  const first=await (await f.get('/api/review/editorial',cookie)).json();
  const last=await (await f.get('/api/review/editorial?page=2',cookie)).json();
  assert.equal(first.today,first.now.slice(0,10));
  assert.equal(first.page,1);
  assert.equal(first.records.length,300);
  assert.equal(first.hasMore,true);
  assert.equal(last.records.length,1);
  assert.equal(last.hasMore,false);
  assert.equal(new Set([...first.records,...last.records].map(record=>record.id)).size,301);
});
