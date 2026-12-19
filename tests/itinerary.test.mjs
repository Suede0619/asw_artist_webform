import test from 'node:test';
import assert from 'node:assert/strict';
import { itineraryRequest, planItinerary } from '../server/itinerary.mjs';

const now=new Date('2026-11-25T15:00:00Z');
const request = fields => itineraryRequest.parse({
  date:'2026-11-27',startTime:'10:00',hours:'6',interest:'art',transport:'walk',...fields,
});

test('published hours, seasonal schedules and a starting landmark constrain every Taos route',async()=>{
  const result=await planItinerary(request({ start:'fechin' }),{}, {now});
  assert.ok(result.stops.length>3 && result.stops.length<=8);
  assert.match(result.map,/origin=Taos\+Art\+Museum/);
  assert.match(result.map,/travelmode=walking/);
  for(const stop of result.stops){
    const early = ['r-c-gorman-navajo-gallery-taos','parsons-gallery-of-the-west'].includes(stop.id);
    assert.ok(stop.time>=(early ? '10:00' : '11:00') && stop.endTime<='16:00');
    if(stop.id==='fechin') assert.ok(stop.time>='12:00');
    assert.ok(stop.availability);
  }
  const monday=await planItinerary(request({date:'2026-11-30'}),{}, {now});
  assert.ok(monday.stops.every(stop=>!['harwood','fechin','couse-sharp'].includes(stop.id)));
  const holiday=await planItinerary(request({date:'2026-11-26'}),{}, {now});
  assert.deepEqual(holiday.stops,[]);
  assert.match(holiday.note,/No matching stops fit/);
  await assert.rejects(planItinerary(request({date:'2026-11-25',startTime:'08:00'}),{},
    {now:new Date('2026-11-25T17:00:00Z')}),{status:422});
});

test('Taos Plaza is an optional origin only, while named galleries on the plaza remain eligible',async()=>{
  assert.equal(request({}).start,'ledoux');
  const route=await planItinerary(request({start:'plaza',interests:['experiences','galleries'],
    priority:['historic-plaza','r-c-gorman-navajo-gallery-taos']}),{}, {now});
  assert.equal(route.origin,'Taos Plaza, Taos, NM');
  assert.ok(route.stops.some(stop=>stop.id==='r-c-gorman-navajo-gallery-taos'));
  assert.ok(!route.stops.some(stop=>stop.id==='historic-plaza' || stop.name==='Taos Plaza'));
});

test('a swap retains the other stops and the model can only choose an application-generated route',async()=>{
  const input=request({interest:'mixed'});
  const baseline=await planItinerary(input,{}, {now});
  const old=baseline.stops.at(-1).id;
  const retain=baseline.stops.slice(0,-1).map(stop=>stop.id);
  const edited=request({interest:'mixed',avoid:[old],retain});
  const result=await planItinerary(edited,{itineraryKey:'fixture', itineraryModel:'fixture'},{
    now,fetcher:async()=>Response.json({output:[{content:[{type:'output_text',text:'{"route":"0"}'}]}]}),
  });
  assert.equal(result.mode,'ai');
  assert.ok(result.stops.every(stop=>stop.id!==old));
  assert.ok(retain.every(id=>result.stops.some(stop=>stop.id===id)));
  const fallback=await planItinerary(input,{itineraryKey:'fixture', itineraryModel:'fixture'},{
    now,fetcher:async()=>Response.json({output:[{content:[{type:'output_text',text:'{"route":"invalid"}'}]}]}),
  });
  assert.equal(fallback.mode,'suggested');
  assert.deepEqual(fallback.stops,baseline.stops);
});

test('Santa Fe routes use local landmarks and published closing days',async()=>{
  const monday=await planItinerary(request({city:'santa-fe',date:'2026-11-30'}),{}, {now});
  assert.equal(monday.origin,'Santa Fe Plaza, Santa Fe, NM');
  assert.ok(monday.stops.length>1);
  assert.ok(monday.stops.every(stop=>stop.id.startsWith('sf-') && stop.id!=='sf-art-museum'));
  assert.match(monday.map,/Santa\+Fe/);
  const wednesday=await planItinerary(request({city:'santa-fe',date:'2026-12-02'}),{}, {now});
  assert.ok(wednesday.stops.some(stop=>stop.id==='sf-art-museum'));
  assert.ok(wednesday.stops.every(stop=>!['sf-okeeffe','sf-site'].includes(stop.id)));
  assert.throws(()=>request({city:'santa-fe',start:'ledoux'}));
  assert.throws(()=>request({city:'santa-fe',location:[36.407,-105.5734]}));
});

const day = '2026-12-19';
const event = {
  id:'14aa3eb1-7ff4-4d2d-a838-ef96f1d18038', city:'taos', kind:'event', scheduleStatus:'scheduled',
  title:'Matinee', venue:'Taos Center for the Arts', address:'145 Paseo del Pueblo Norte, Taos, NM 87571',
  startDate:day, endDate:day, startTime:'13:00', endTime:'14:40', source:'https://example.org/matinee',
  image:'/assets/schedule.webp', admission:'$12',
};
const minutes = clock => Number(clock.slice(0,2))*60 + Number(clock.slice(3));

test('the two reported lunch requests schedule lunch even on a history day, and an eighth hour adds a visit',async()=>{
  const build = (hours,preference)=>planItinerary(request({date:day,interest:'history',transport:'drive',hours,preference}),{}, {now});
  const shorter = await build(7,'i need to eat lunch');
  const longer = await build(8,'finish filling the 8 hours and make sure I get to eat lunch');
  for (const [route, hours] of [[shorter,7],[longer,8]]) {
    assert.equal(route.mode,'suggested');
    assert.ok(route.stops.length>3);
    assert.equal(new Set(route.stops.map(stop=>stop.id)).size,route.stops.length);
    const lunch = route.stops.filter(stop=>stop.kind==='food');
    assert.equal(lunch.length,1);
    assert.equal(lunch[0].href,'/taos/food/la-cueva');
    assert.ok(lunch[0].time>='11:00' && lunch[0].endTime<='15:00');
    assert.equal(lunch[0].duration,60);
    let time = 10*60;
    for (const stop of route.stops) {
      assert.equal(minutes(stop.time),time+stop.travelMinutes+stop.wait);
      assert.equal(minutes(stop.endTime),minutes(stop.time)+stop.duration);
      time = minutes(stop.endTime);
    }
    assert.ok(time<=600+hours*60);
    assert.ok(time>=600+hours*60-30);
    assert.match(route.note,/min free/);
    assert.ok(route.note.length<=400);
  }
  assert.ok(longer.stops.length>shorter.stops.length);
});

test('all six choices have independent effects and the old scalar remains optional',async()=>{
  const fields = {interest:undefined,date:day,hours:8};
  const plan = interests=>planItinerary(request({...fields,interests}),{}, {now,calendar:[event]});
  const choices = ['art','galleries','experiences','events','food','lodging'];
  assert.throws(()=>request({interests:['food','bogus']}));
  assert.throws(()=>request({interests:['art','art']}));
  assert.throws(()=>request({interests:[]}));
  for (const choice of choices) {
    const {stops}=await plan([choice]);
    assert.ok(stops.length,choice);
    assert.ok(stops.every(stop=>choice==='art' ? ['galleries','experiences'].includes(stop.kind) : stop.kind===choice));
    assert.ok(stops.every(stop=>stop.href.startsWith('/taos/')));
  }
  const all=await plan(choices);
  assert.ok(all.stops.some(stop=>stop.id===event.id));
  assert.ok(all.stops.some(stop=>stop.kind==='food'));
  assert.ok(all.stops.length<=8);
});

test('only published, reachable events run at their scheduled start and stay inside the visit',async()=>{
  const plan = (calendar,overrides={})=>planItinerary(
    request({date:day,interests:['events'],startTime:'12:30',hours:3,...overrides}),{}, {now,calendar});
  const performance = await plan([event]);
  const [stop] = performance.stops;
  assert.equal(stop.time,'13:00');
  assert.equal(stop.endTime,'14:40');
  assert.equal(stop.duration,100);
  assert.equal(stop.href,'/taos/whats-on/'+event.id);
  assert.match(performance.note,/arrival/);
  assert.equal((await plan([event],{startTime:'13:00'})).stops.length,0);
  assert.equal((await plan([event],{hours:2})).stops.length,0);
  for (const change of [{city:'santa-fe'}, {endDate:'2026-12-18'}, {startDate:'2026-12-20'},
    {scheduleStatus:'canceled'}, {address:'Unmapped address'}, {image:''}, {endTime:'12:55'}]) {
    assert.equal((await plan([{...event,...change}])).stops.length,0);
  }
  const opening = await plan([{...event,venue:'Wilder Nightingale',address:'119-A Kit Carson Road, Taos, NM'}]);
  assert.equal(opening.stops[0].time,'13:00');
  const evening = await plan([{...event,startTime:'19:00',endTime:'',endTimeUnlisted:true}],{startTime:'18:30'});
  assert.equal(evening.stops[0].duration,120);
  assert.match(evening.stops[0].availability,/estimated/);
});

test('a running exhibition observes its museum hours and does not double book the same collection',async()=>{
  const exhibition = {...event,kind:'exhibition',title:'Group show',venue:'Harwood Museum of Art',
    address:'238 Ledoux Street, Taos, NM 87571', startDate:'2026-11-01',endDate:'2027-01-12',startTime:'',endTime:''};
  const plan = fields=>planItinerary(request({date:day,interests:['events'],...fields}),{}, {now,calendar:[exhibition]});
  const result=await plan({interests:['events','experiences'],priority:[event.id]});
  assert.ok(result.stops.some(stop=>stop.id===event.id && stop.time>='11:00' && stop.duration===120));
  assert.ok(!result.stops.some(stop=>stop.id==='harwood'));
  assert.equal((await plan({date:'2026-12-21'})).stops.length,0);
});

test('unavailable and declined meals are explained or excluded and a nearby city uses its own venues',async()=>{
  const plan=fields=>planItinerary(request({date:day,interests:['art'],preference:'lunch',...fields}),{}, {now});
  const late=await plan({startTime:'15:00',hours:2});
  assert.ok(late.stops.length);
  assert.match(late.note,/no lunch stop fits/i);
  const skipped=await plan({interests:['galleries','food'],preference:'please skip lunch'});
  assert.ok(skipped.stops.every(stop=>stop.kind!=='food'));
  const sf=await plan({city:'santa-fe'});
  assert.equal(sf.stops.filter(stop=>stop.kind==='food' && stop.href.startsWith('/santa-fe/food/')).length,1);
  const closed=await plan({date:'2026-12-25',interests:['food']});
  assert.deepEqual(closed.stops,[]);
  assert.match(closed.note,/no lunch stop fits/i);
});

test('OpenAI receives bounded candidates, not GPS coordinates, and cannot invent a stop or skip an explicit lunch',async()=>{
  const input=request({date:day,location:[36.40432,-105.57439],interests:['art','galleries'],preference:'lunch and paintings'});
  const config={itineraryKey:'fixture',itineraryModel:'fixture'};
  let sent, options;
  const response=await planItinerary(input,config,{now,fetcher:async(url,params)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    sent=JSON.parse(params.body);
    options=JSON.parse(sent.input);
    return Response.json({output:[{content:[{type:'output_text',text:'{"route":"1"}'}]}]});
  }});
  assert.equal(response.mode,'ai');
  assert.equal(sent.store,false);
  assert.equal(sent.text.format.strict,true);
  assert.ok(options.candidates.length>1 && options.candidates.length<=8);
  assert.ok(options.candidates.every(route=>route.stops.some(stop=>stop.kind==='food')));
  assert.ok(!sent.input.includes('36.40432') && !sent.input.includes('-105.57439'));
  assert.equal(options.preference,input.preference);
  assert.deepEqual(response.stops.map(stop=>stop.name),options.candidates[1].stops.map(stop=>stop.name));
  for(const fetcher of [
    async()=>Response.json({output:[{content:[{type:'output_text',text:'{"route":"1","extra":true}'}]}]}),
    async()=>Response.json({status:'incomplete',output:[]}),
    async()=>new Response(null,{status:429}),
    async()=>{throw new Error('unavailable');},
  ]) {
    const result=await planItinerary(input,config,{now,fetcher});
    assert.equal(result.mode,'suggested');
    assert.ok(result.stops.some(stop=>stop.kind==='food'));
  }
});
