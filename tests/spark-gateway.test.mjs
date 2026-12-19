import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadConfig } from '../server/config.mjs';
import { itineraryRequest, planItinerary } from '../server/itinerary.mjs';

const origin='https://br-test-branch.ai.c-9.us-east-2.aws.neon.tech';
const gateway={NEON_AI_GATEWAY_TOKEN:'nt_fixture', NEON_AI_GATEWAY_BASE_URL:origin+'/'};
const now=new Date('2027-01-01T20:00:00Z');
const request=(fields={})=>itineraryRequest.parse({
  date:'2027-01-09',startTime:'10:00',hours:8,transport:'drive',
  interests:['art','experiences'],preference:'Please include lunch',...fields,
});

function fixture(t) {
  const directory=mkdtempSync(join(tmpdir(),'spark-config-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  return env=>loadConfig({DATA_DIR:directory,MAIL_DISABLED:'1',...env});
}

test('Spark sends only candidate details to the configured Neon branch and accepts only an existing route',async t=>{
  const load=fixture(t);
  const config=load({...gateway, ITINERARY_OPENAI_API_KEY:'unused-direct-key'});
  let sent, candidates;
  const plan=await planItinerary(request({location:[36.40432,-105.57439]}),config,{now,fetcher:async(url,params)=>{
    sent={url,...params};
    candidates=JSON.parse(JSON.parse(params.body).input).candidates;
    return Response.json({status:'completed',output:[{content:[{type:'output_text',text:'{"route":"1"}'}]}]});
  }});
  assert.equal(sent.url,origin+'/openai/v1/responses');
  assert.equal(sent.headers.Authorization,'Bearer nt_fixture');
  assert.equal(sent.redirect,'error');
  const body=JSON.parse(sent.body);
  assert.equal(body.model,'gpt-6-luna');
  assert.equal(body.store,false);
  assert.equal(body.text.format.strict,true);
  assert.doesNotMatch(sent.body,/36\.40432|-105\.57439|nt_fixture|unused-direct-key/);
  assert.equal(plan.mode,'ai');
  assert.deepEqual(plan.stops.map(s=>s.name),candidates[1].stops.map(s=>s.name));
  assert.doesNotMatch(JSON.stringify(plan),/nt_fixture|neon\.tech/);
});

test('incomplete or misplaced Neon settings cannot send to another provider',async t=>{
  const load=fixture(t);
  const direct={ITINERARY_OPENAI_API_KEY:'direct-fixture'};
  assert.equal(load(direct).itineraryKey,'direct-fixture');
  for(const env of [
    {ITINERARY_OPENAI_API_KEY:'nt_fixture'},
    {...direct,NEON_AI_GATEWAY_TOKEN:'nt_fixture'},
    {...direct,NEON_AI_GATEWAY_BASE_URL:origin},
    {...gateway,NEON_AI_GATEWAY_TOKEN:'direct-fixture'},
    ...['http://'+origin.slice(8),origin+'.example.org',origin+'@example.org',origin+'/path',
      'https://example.org'].map(url=>({...direct,...gateway,NEON_AI_GATEWAY_BASE_URL:url})),
  ]) assert.equal(load(env).itineraryKey,'');
});

test('skip AI on a single route or spent budget and preserve a usable route on provider failure',async t=>{
  const config=fixture(t)(gateway);
  const input=request({city:'santa-fe'});
  const local=await planItinerary(input,{},{now});
  let calls=0, reservations=0;
  const reserveRanking=()=>{reservations++; return false;};
  const fetcher=async()=>{calls++; return new Response(null,{status:429});};
  const single=await planItinerary(request({startTime:'11:30',hours:2,interests:['food']}),config,{now,fetcher,reserveRanking});
  assert.equal(single.mode,'suggested');
  assert.equal(single.stops.length,1);
  assert.equal(reservations,0);
  assert.deepEqual(await planItinerary(input,config,{now,fetcher,reserveRanking}),local);
  assert.equal(reservations,1);
  assert.equal(calls,0);
  assert.deepEqual(await planItinerary(input,config,{now,fetcher}),local);
  assert.equal(calls,1);
  const bad=async()=>Response.json({output:[{content:[{type:'output_text',text:'{"route":"99"}'}]}]});
  assert.deepEqual(await planItinerary(input,config,{now,fetcher:bad}),local);
});
