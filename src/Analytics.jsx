import React, { useEffect, useState } from 'react';
import { request } from './api.mjs';
import './analytics.css';

const number = n=>n==null ? '—' : n.toLocaleString('en-US');
const money = n=>n==null ? '—' : (n/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const percent = (a,b)=>b ? (100*(a||0)/b).toFixed(1)+'%' : '—';
const stamp = (value,full=false)=>new Date(typeof value==='string'?value+'T12:00:00Z':value)
  .toLocaleDateString('en-US',{timeZone:'America/Denver',month:'short',day:'numeric',...(full?{year:'numeric'}:{})});
const labels = {page_view:'Page views',visitors:'Browsers',sessions:'Sessions',detail:'Detail views',
  impression:'Listing views',swipe_view:'Discover views',save:'Saves',unsave:'Unsaves',pass:'Passes',
  restore:'Returns to deck',stop_add:'Stops added',stop_remove:'Stops removed',route_build:'Spark builds',
  route_save:'New routes saved',route_update:'Route edits',route_share:'Shares',route_reopen:'Routes opened',
  directions:'Directions',contact:'Contact clicks',outbound:'Website clicks',inquiry:'Inquiry submissions',
  checkout:'Checkout starts',filter:'Filter clicks',savingSessions:'Sessions with saves',planningSessions:'Sessions adding stops',
  saved:'Saved now',passed:'Passed now',routed:'Planners now',stops:'Stops now',inquiries:'Inquiries',orders:'Test orders',
  reported:'Sales reported',price:'List price',availability:'Availability'};
const groupNames = {'santa-fe':'Santa Fe',taos:'Taos',home:'Home',food:'Dining',events:'What’s On',
  'my-routes':'My Routes','plan-route':'Plan Route',direct:'Direct or unknown',route:'Route planning'};
const nameOf = key=>groupNames[key] || key[0].toUpperCase()+key.slice(1);
const measure = (data,key)=>data.seen ? data.activity[key]||0 : null;
const sum = (items,key)=>items.reduce((n,i)=>n+(i[key]||0),0);
const order = (a,b)=>b.value-a.value || a.label.localeCompare(b.label);
const countBy = (items,field,metric)=>{
  const groups=new Map();
  for (const item of items) groups.set(item[field],(groups.get(item[field])||0)+(metric ? item[metric]||0 : 1));
  return [...groups].map(([label,value])=>({label:nameOf(label),value})).sort(order);
};
function Block({title,note,children,wide=false}) {
  return <section className={'an-block'+(wide?' an-wide':'')}>
    <h3>{title}</h3>{note && <p className="an-note">{note}</p>}{children}
  </section>;
}
function Stats({items}) {
  return <dl className="an-stats">{items.map(([label,value,note])=>
    <div key={label}><dt>{label}</dt><dd>{number(value)}</dd>{note && <dd>{note}</dd>}</div>)}</dl>;
}
function Bars({items,empty='No activity recorded in this period.',accent=false}) {
  const max = Math.max(0,...items.map(i=>i.value));
  if (!max) return <p className="an-empty">{empty}</p>;
  return <ol className={'an-bars'+(accent?' an-accent':'')}>{items.map(({label,value,sub},i)=>
    <li key={i}><span>{label}{sub && <small>{sub}</small>}</span><strong>{number(value)}</strong>
      <svg width="100%" height="7" aria-hidden="true"><rect width={100*value/max+'%'} height="7"/></svg></li>)}</ol>;
}
function Radio({label,value,set,options}) {
  return <div role="group" aria-label={label} className="an-choice">
    {options.map(([key,title])=><button type="button" key={key} aria-pressed={value===key} onClick={()=>set(key)}>{title}</button>)}
  </div>;
}
function Pick({label,value,set,options}) {
  return <label>{label}<select value={value} onChange={e=>set(e.target.value)}>
    {options.map(([key,title])=><option value={key} key={key}>{title}</option>)}
  </select></label>;
}
function trendNote(data,key) {
  if (!data.prior || !data.seen) return null;
  const delta=(data.activity[key]||0)-(data.prior[key]||0);
  return (delta>0?'+':'')+number(delta)+' vs previous '+data.days+' days';
}
function Trend({data,choices}) {
  const [metric,setMetric]=useState(choices[0]);
  const [point,setPoint]=useState(null);
  const {daily,prior}=data;
  const count = d=>d?.[metric]||0;
  const peak=Math.max(1,...daily.flatMap(d=>[count(d),count(d.previous)]));
  const step=100/daily.length;
  const chosen=daily[point] || daily.at(-1);
  return <section className="an-block an-trend">
    <div className="an-row"><h3>Daily activity</h3>
      <Pick label="Metric" value={metric} set={setMetric} options={choices.map(k=>[k,labels[k]])}/>
    </div>
    {!data.seen?<p className="an-empty">No opted-in activity in this date range.</p>:<>
      <p className="an-note" aria-live="polite"><b>{stamp(chosen.day)} · {number(count(chosen))}</b>
        {prior && <> <span className="an-key"/> Previous period · {number(count(chosen.previous))}</>}</p>
      <div className="an-plot">
        <div><span>{number(peak)}</span><span>0</span></div>
        <svg role="img" aria-label={labels[metric]+' by day. Exact values in the daily table below.'} width="100%" height="182"
          onPointerLeave={()=>setPoint(null)}>
          {[0,25,50,75,100].map(n=><line x1="0" x2="100%" y1={n+'%'} y2={n+'%'} stroke="#d8d6cc" key={n}/>)}
          {daily.map((d,i)=>{
            const h=count(d)*100/peak;
            return <rect x={(i+.12)*step+'%'} y={100-h+'%'} width={.76*step+'%'} height={h+'%'}
              fill={d===chosen?'#8a4432':'#426353'} key={d.day}/>;
          })}
          {prior && daily.slice(1).map((d,i)=><line key={i} stroke="#bd763a" strokeWidth="2.5"
            x1={(i+.5)*step+'%'} x2={(i+1.5)*step+'%'} y1={100-count(daily[i].previous)*100/peak+'%'} y2={100-count(d.previous)*100/peak+'%'}/>)}
          {daily.map((d,i)=><rect key={d.day} x={i*step+'%'} width={step+'%'} height="100%" fill="transparent"
            onPointerEnter={()=>setPoint(i)} onClick={()=>setPoint(i)}/>)}
        </svg>
      </div>
      <div className="an-axis">{[daily[0],daily[Math.floor(daily.length/2)],daily.at(-1)].map(d=><span key={d.day}>{stamp(d.day)}</span>)}</div>
      <details><summary>Daily figures</summary><div className="an-scroll"><table><thead><tr><th>Day</th><th>{labels[metric]}</th>
        {prior && <th>Previous period</th>}</tr></thead><tbody>{daily.map(d=><tr key={d.day}><th>{stamp(d.day,true)}</th>
          <td>{number(count(d))}</td>{prior && <td>{number(count(d.previous))}</td>}</tr>)}</tbody></table></div></details>
    </>}
  </section>;
}
function Leaders({data,artist,open}) {
  const [key,set]=useState(data.synced?'saved':'save');
  const rows=data.objects.map(o=>({label:o.title,sub:artist?o.type:o.type+' · '+nameOf(o.city),value:o[key]??o.activity[key]??0}))
    .filter(r=>r.value>0).sort(order).slice(0,5);
  return <section className="an-block"><div className="an-row"><h3>{artist?'Most interest':'Top listings'}</h3>
    <Pick label="Rank by" value={key} set={set} options={[...(data.synced?['saved','routed']:[]),'save','stop_add','detail','pass','inquiries'].map(k=>[k,labels[k]])}/>
    </div><Bars items={rows} empty="No listings have recorded this action yet."/>
    <button type="button" className="an-link" onClick={open}>Compare all {artist?'works':'listings'} →</button>
  </section>;
}
const signalKeys=['detail','save','pass','stop_add','impression','swipe_view','unsave','restore','stop_remove','directions','contact','outbound','inquiry','checkout'];
function Summary({data,artist,open}) {
  const {objects,inventory,patrons,activity}=data;
  const profile=objects.find(o=>o.type==='Artist');
  const works=objects.filter(o=>o.type==='Artwork');
  const snapshot=artist ? [
    ['Available works',inventory.available,number(inventory.works)+' published'],
    ['Profile bookmarks',data.synced?profile?.saved:null,'Saved now'],
    ['Work bookmarks',data.synced?sum(works,'saved'):null,'Saved now'],
    ['Route stops',data.synced?sum(objects,'stops'):null,'Profile and works'],
  ]:[
    ['Public listings',objects.length,number(inventory.artists)+(inventory.artists===1?' artist · ':' artists · ')+number(inventory.works)+(inventory.works===1?' work':' works')],
    ['Synced accounts',patrons?.accounts,patrons?number(patrons.savers)+' with saves':''],
    ['Bookmarks',patrons?.saved,'On current listings'],
    ['Routes',patrons?patrons.manual+patrons.spark:null,patrons?number(patrons.planners)+' planners':''],
  ];
  const trend=artist?[...signalKeys,'sessions','visitors']:['visitors','sessions','page_view',...signalKeys,'filter','route_build','route_save','route_share'];
  const highlights=artist?['detail','save','pass','stop_add']:['visitors','page_view','save','stop_add'];
  return <>
    <h3 className="an-kicker">Current snapshot</h3><Stats items={snapshot}/>
    <h3 className="an-kicker">Last {data.days} days</h3>
    <Stats items={highlights.map(k=>[labels[k],measure(data,k),trendNote(data,k)])}/>
    <div className="an-grid an-priority">
      {data.seen ? <Trend data={data} choices={trend}/> :
        <Block title={artist?'Your portfolio':'Catalog mix'} note={artist?'Current publication status':'Number of listings by type today'}>
          <Bars items={artist?[{label:'Available',value:inventory.available},{label:'Sold',value:inventory.sold},{label:'Priced',value:inventory.priced}]
            :countBy(objects,'type')} empty="Your profile and work will appear here after publication."/>
        </Block>}
      <Leaders data={data} artist={artist} open={open}/>
    </div>
    <div className="an-grid">
      <Block title={artist?'Where to focus':'Visit planning'} note={artist?'Use these signals to review your public listing.':'Distinct sessions in the selected period'}>
        {artist?<Advice data={data} works={works}/>:<Bars accent items={[
          {label:'All sessions',value:activity.sessions},{label:'With a save',value:activity.savingSessions},
          {label:'With a route addition',value:activity.planningSessions}]}/>}
      </Block>
      <Block title="Purchase interest" note="Recorded requests and sales reports in this period">
        <Bars items={[{label:'New inquiries',value:data.inquiries.received},{label:'Still open',value:data.inquiries.open},
          {label:'Works reported sold',value:data.reported.sales}]} empty="No purchase inquiries or sale reports in this period."/>
      </Block>
    </div>
  </>;
}
function Advice({data,works}) {
  const best = key=>works.filter(w=>w.availability==='available' && w[key]).sort((a,b)=>b[key]-a[key])[0];
  const interest=best('saved'), inquiries=best('inquiries'), stops=best('stops');
  return <ul className="an-advice">
    {inquiries && <li><b>{inquiries.title}</b> drew {number(inquiries.inquiries)} purchase {inquiries.inquiries===1?'request':'requests'}. Check your replies and availability.</li>}
    {interest && <li><b>{interest.title}</b> leads your available work with {number(interest.saved)} current {interest.saved===1?'bookmark':'bookmarks'}. Check that the price and viewing options are up to date.</li>}
    {stops && <li><b>{stops.title}</b> appears in {number(stops.stops)} saved route {stops.stops===1?'stop':'stops'}. Confirm the viewing address and hours.</li>}
    {data.inventory.works>data.inventory.priced && <li>{data.inventory.works-data.inventory.priced} of your published works have no listed price. Review your pricing information.</li>}
    {!interest && !inquiries && !stops && <li>{works.length?'Compare detail views and saves for each work as interest comes in.':'Once published, your profile and each work will have separate results.'}</li>}
  </ul>;
}

function Activity({data,artist}) {
  const {activity:a,groups}=data;
  const [metric,set]=useState('sessions');
  const grouped = field=>groups[field].map(item=>({label:nameOf(item.label),value:item[metric]||0})).filter(item=>item.value).sort(order);
  const loc = (rows,country)=>rows.map(row=>({label:country && typeof Intl.DisplayNames!=='undefined' ?
    new Intl.DisplayNames('en',{type:'region'}).of(row.label):row.label,value:row.count}));
  return <>
    <Stats items={[['Sessions',measure(data,'sessions')],['Browsers',measure(data,'visitors')],
      ['Repeat browsers',data.seen?data.repeat:null,'Two or more sessions'],[artist?'Detail views':'Pages per session',artist?measure(data,'detail'):a.sessions?((a.page_view||0)/a.sessions).toFixed(1):null]]}/>
    <Trend data={data} choices={[...(artist?['detail']:['page_view']),'sessions','visitors','save','pass','stop_add','swipe_view']}/>
    <div className="an-row"><h3>Audience breakdown</h3>
      <Pick label="Compare by" value={metric} set={set} options={['sessions','visitors','save','pass','stop_add',...(artist?[]:['page_view','filter'])].map(k=>[k,labels[k]])}/></div>
    <div className="an-grid">
      {[[artist?'Where you were seen':'Pages','page'],['Traffic sources','channel'],['Screen size','device'],
        ...(artist?[]:[['Destinations browsed','city']])].map(([title,field])=>
        <Block title={title} key={field} note={field==='device'?'Approximate device from window width':field==='channel'?'From the first available referrer in a session':'A session may appear in several rows.'}>
          <Bars items={grouped(field)} accent={field==='channel'}/></Block>)}
      {!artist && [['Country','countries'],['US state','regions']].map(([title,key])=>
        <Block title={title} key={key} note="Browsers sharing this location voluntarily. Minimum of five per location.">
          <Bars items={loc(data[key],key==='countries')} empty="No locations meet the reporting threshold yet."/></Block>)}
    </div>
    {!artist && <p className="an-note">These figures come from ArtSouthwest. Google Analytics has a separate opt-in for public pages, so totals can differ.</p>}
    <Block title="Busiest times" note={(artist?'Detail views':'Page views')+' by weekday and hour in Mountain Time. Darker cells mean more views.'}>
      <Heat data={data.heat}/>
    </Block>
  </>;
}
function Heat({data}) {
  const [hover,pick]=useState('');
  const max=Math.max(...data.flat());
  if (!max) return <p className="an-empty">No views in this period.</p>;
  return <div className="an-scroll"><div className="an-heat">
    <span/>{Array.from({length:24},(_,i)=><span key={i}>{i%3?'':(i%12||12)+(i<12?'a':'p')}</span>)}
    {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day,i)=><React.Fragment key={day}><b>{day}</b>{data[i].map((n,h)=>{
      const label=day+' · '+(h%12||12)+(h<12?' a.m.':' p.m.')+' · '+number(n)+(n===1?' view':' views');
      return <svg key={h} height="26" width="100%" aria-label={label} role="img" onPointerEnter={()=>pick(label)} onClick={()=>pick(label)}>
        <title>{label}</title><rect width="100%" height="26" fill="#334b40" opacity={n ? .18+.82*n/max : 0}/></svg>;
    })}</React.Fragment>)}
  </div><p className="an-note">{hover||'Point to a cell or tap it to see its count.'}</p></div>;
}

function Engagement({data,artist}) {
  const {activity:a,groups,objects}=data;
  const [metric,set]=useState('save');
  const [by,setBy]=useState(artist?'title':'type');
  const ranked=by==='source'?groups.source.map(i=>({label:nameOf(i.label),value:i[metric]||0})).sort(order):
    by==='title'?objects.map(o=>({label:o.title,value:o.activity[metric]||0})).sort(order).slice(0,10):
      countBy(objects.map(o=>({...o,[metric]:o.activity[metric]})),by,metric);
  return <>
    <Stats items={[['Save rate',percent(a.savingSessions,a.sessions),'Sessions with a save'],
      ['Planning rate',percent(a.planningSessions,a.sessions),'Sessions adding a stop'],
      ['Save share',percent(a.save,(a.save||0)+(a.pass||0)),'Saves ÷ saves and passes'],
      ['Returns to deck',measure(data,'restore'),'Decisions cleared in Discover']]}/>
    <div className="an-grid">
      <Block title="Reach and decisions" note="Views count appearances. A listing can receive several actions.">
        <Bars items={['impression','swipe_view','detail','save','unsave','pass','restore'].map(k=>({label:labels[k],value:a[k]||0}))}/>
      </Block>
      <Block title="Planning and contact" note="Directions and contact clicks show intent. They cannot establish that a visit or conversation happened.">
        <Bars accent items={['stop_add','stop_remove','directions','contact','outbound','inquiry','checkout'].map(k=>({label:labels[k],value:a[k]||0}))}/>
      </Block>
      <Block title="Compare actions" note="Select a measure and a grouping. Listings show the ten highest counts.">
        <div className="an-controls">
          <Pick label="Action" value={metric} set={set} options={signalKeys.map(k=>[k,labels[k]])}/>
          <Pick label="Group by" value={by} set={setBy} options={[['type','Listing type'],['title','Listing'],['source','Section'],...(artist?[]:[['city','City']])]}/>
        </div>
        <Bars items={ranked.filter(i=>i.value)}/>
      </Block>
      <Block title="Where stops come from" note="Stops on newly saved Spark itineraries and additions to existing routes count here.">
        <Bars items={groups.origin.map(g=>({label:g.label==='spark'?'Spark routes':'Manual routes',value:g.stop_add||0}))}/>
        <p className="an-note">A saved stop is a plan. A Pass can be reversed in Discover.</p>
      </Block>
    </div>
    <Trend data={data} choices={signalKeys}/>
  </>;
}

function csv(name,rows) {
  const quote=v=>{
    const str=String(v??'');
    return '"'+(/^\s*[=+\-@]/.test(str)?"'":'')+str.replaceAll('"','""')+'"';
  };
  const url=URL.createObjectURL(new Blob(['\uFEFF'+rows.map(row=>row.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');
  a.href=url;
  a.download='artsouthwest-'+name+'.csv';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const nowKeys=['saved','passed','routed','stops'];
function Listings({data,artist}) {
  const [search,setSearch]=useState('');
  const [type,setType]=useState('');
  const [city,setCity]=useState('');
  const [mode,setMode]=useState(data.synced?'current':'period');
  const [sort,setSort]=useState([data.synced?'saved':'save',-1]);
  const [focus,setFocus]=useState(null);
  const [limit,setLimit]=useState(25);
  const [key,dir]=sort;
  const sets={current:nowKeys,period:['detail','save','pass','stop_add'],views:['impression','swipe_view','sessions','visitors'],
    intent:['contact','directions','outbound','inquiries'],sales:['availability','price','inquiries','reported',...(data.sandbox.enabled?['orders']:[])]};
  const columns=sets[mode];
  const all=[...new Set([...(data.synced?nowKeys:[]),...Object.values(sets).flat().filter(k=>!nowKeys.includes(k)),...signalKeys])];
  const get=(o,k)=>k in o?o[k]:data.seen?o.activity[k]||0:null;
  const display=(o,k)=>k==='price'?money(o.price):k==='availability'?o.availability||'—':number(get(o,k));
  const rows=data.objects.filter(o=>(!type || o.type===type) && (!city || o.city===city) &&
    [o.title,o.artist,o.path].join(' ').toLowerCase().includes(search.toLowerCase().trim())).sort((a,b)=>{
    const l=get(a,key),r=get(b,key);
    if (l==null || r==null) return Number(l==null)-Number(r==null) || a.title.localeCompare(b.title);
    return dir*(typeof l==='string'?l.localeCompare(r):l-r) || a.title.localeCompare(b.title);
  });
  const group=(field,label)=>[['',label],...[...new Set(data.objects.map(o=>o[field]))].sort().map(x=>[x,nameOf(x)])];
  const current=rows.find(r=>r.path===focus);
  const groups=[...(data.synced?[['current','Current']]:[]),['period','Actions'],['views','Reach'],['intent','Interest'],['sales','Sales']];
  return <Block title={artist?'Your profile and published works':'Listing performance'} note="Select any title for its breakdown and daily trend. Use the column headings to sort. CSV includes all matching rows and measures.">
    <div className="an-controls">
      <label>Find a listing<input type="search" placeholder="Title or artist" value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <Pick label="Type" value={type} set={setType} options={group('type','All types')}/>
      {!artist && <Pick label="City" value={city} set={setCity} options={group('city','Both cities')}/>}
      <button type="button" className="button secondary" disabled={!rows.length} onClick={()=>csv('listings-'+data.start+'-'+data.today,[
        ['Title','Artist','Type','City','Listing',...all.map(k=>labels[k])],
        ...rows.map(o=>[o.title,o.artist,o.type,nameOf(o.city),o.path,...all.map(k=>k==='price'?o.price==null?'':o.price/100:get(o,k))]),
      ])}>Export CSV</button>
    </div>
    <div className="an-row"><Radio label="Listing measures" options={groups} value={mode} set={v=>{setMode(v);setSort([sets[v][0],-1]);}}/>
      <span>{number(rows.length)} {rows.length===1?'listing':'listings'}</span></div>
    <p className="an-note">{mode==='current'?'Current synced accounts per decision or plan. Stops count each scheduled appearance.':
      mode==='sales'?'Availability and USD list prices are current. Sales and inquiries use the selected period. A reported sale can remove a work from publication.':
      'Activity in the selected period. A dash indicates unavailable data.'}</p>
    {current && <div className="an-drill">
      <div className="an-row"><h3>{current.title}</h3><button type="button" className="an-link" onClick={()=>setFocus(null)}>Close breakdown</button></div>
      <p className="an-note">{current.type} · {nameOf(current.city)}{current.artist?' · '+current.artist:''}</p>
      <Stats items={all.filter(k=>!['price','availability','reported','orders','inquiries','checkout','inquiry'].includes(k)||current.type==='Artwork')
        .map(k=>[labels[k],display(current,k)])}/>
      {current.activity.sessions>0 && <Trend key={current.path} choices={signalKeys}
        data={{seen:true,daily:data.daily.map(({day})=>({day,...current.days[day]}))}}/>}
      <p className="an-note">Session save rate {percent(current.activity.savingSessions,current.activity.sessions)} · Session planning rate {percent(current.activity.planningSessions,current.activity.sessions)}</p>
    </div>}
    {!rows.length?<p className="an-empty">{data.objects.length?'No matching listings. Clear the search or change a filter.':'No published listings yet.'}</p>:
      <><div className="an-scroll" role="region" aria-label="Listing comparison" tabIndex="0">
        <table><thead><tr>{['title',...columns].map(k=><th key={k} aria-sort={key===k?dir===1?'ascending':'descending':undefined}>
          <button type="button" onClick={()=>setSort([k,key===k?-dir:k==='title'?1:-1])}>{labels[k]||'Listing'} {key===k?(dir===1?'↑':'↓'):''}</button></th>)}</tr></thead>
          <tbody>{rows.slice(0,limit).map(o=><tr key={o.path}><th>
            <button type="button" className="an-link" aria-expanded={focus===o.path} onClick={e=>{
              setFocus(focus===o.path?null:o.path);
              if (focus!==o.path) {
                const block=e.currentTarget.closest('.an-block');
                requestAnimationFrame(()=>block.querySelector('.an-drill')?.scrollIntoView({block:'nearest'}));
              }
            }}>{o.title}</button><small>{o.type} · {artist?o.availability||nameOf(o.city):nameOf(o.city)}{!artist&&o.artist?' · '+o.artist:''}</small>
          </th>{columns.map(k=><td key={k}>{display(o,k)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {rows.length>limit && <button className="button secondary" type="button" onClick={()=>setLimit(limit+50)}>Show more listings</button>}</>}
  </Block>;
}

function Routes({data}) {
  const {patrons:p,activity:a,groups}=data;
  return <>
    <h3 className="an-kicker">Current synced accounts</h3>
    {p?<Stats items={[['Planners',p.planners],['Manual routes',p.manual],['Spark routes',p.spark],['Catalog stops',p.stops]]}/>:<p>Route syncing is off.</p>}
    <h3 className="an-kicker">Last {data.days} days</h3>
    <Stats items={[['Spark builds',measure(data,'route_build')],['Spark save rate',percent(data.sparkSaveSessions,data.buildSessions),'Sessions with a build and a save'],
      ['New routes',measure(data,'route_save')],['Directions',measure(data,'directions')]]}/>
    <div className="an-grid">
      {['manual','spark'].map(origin=>{
        const row=groups.origin.find(g=>g.label===origin);
        return <Block key={origin} title={origin==='spark'?'Spark routes':'Manual routes'}>
          <Bars accent={origin==='spark'} items={['route_save','route_update','stop_add','stop_remove','route_reopen','route_share'].map(k=>({label:labels[k],value:row?.[k]||0}))}/>
        </Block>;
      })}
      <Block title="Stops by type" note="Additions to routes during this period">
        <Bars items={countBy(data.objects.map(o=>({...o,adds:o.activity.stop_add})),'type','adds')}/>
      </Block>
      <Block title="Stops by destination" note="Current appearances in synced plans">
        <Bars items={countBy(data.objects,'city','stops')} empty="No synced stops for current listings."/>
      </Block>
    </div>
    <Trend data={data} choices={['route_save','route_build','stop_add','stop_remove','route_reopen','route_share','directions']}/>
  </>;
}

function People({data}) {
  const {applications:f,inventory:i,patrons:p,editorial:e}=data;
  return <>
    <h3 className="an-kicker">Artist intake · last {data.days} days</h3>
    <Stats items={[['Invitation sessions',f.landings],['Drafts started',f.started],['First submissions',f.firstSubmitted],['Artists published',f.publishedInPeriod,'Includes republication']]}/>
    <div className="an-grid">
      <Block title="Submissions now" note="Current status of each application">
        <Bars items={['draft','submitted','changes_requested','published','withdrawn','approved'].filter(k=>k in f)
          .map(k=>({label:nameOf(k.replaceAll('_',' ')),value:f[k]}))}/>
      </Block>
      <Block title="Published inventory" note={number(i.artists)+' profiles · '+number(i.works)+' works'}>
        <Bars accent items={[{label:'Available',value:i.available},{label:'Sold and still listed',value:i.sold},{label:'With a price',value:i.priced}]}/>
      </Block>
      {p && <Block title="Collectors and travelers" note="Current accounts that have synced planning information">
        <Bars items={[{label:'Synced accounts',value:p.accounts},{label:'With bookmarks',value:p.savers},{label:'With routes',value:p.planners}]}/>
        <p className="an-note">{number(p.saved)} saves and {number(p.passed)} passes on current listings.</p>
      </Block>}
      {p && <Block title="My Collection" note="Current records across accounts">
        <Bars items={[{label:'Collection works',value:p.collection},{label:'Shared works',value:p.shared},{label:'Offers',value:p.offers}]} accent/>
      </Block>}
      {e && <Block title="Calendar" note="Current editorial status">
        <Bars items={['approved','pending','declined','withdrawn'].map(k=>({label:nameOf(k),value:e[k]}))}/>
      </Block>}
      {e && <Block title="Publishing" note="All issues and sponsorship records">
        <Bars accent items={[{label:'Newsletter issues',value:e.issues},{label:'Issues sent',value:e.sent},{label:'Sponsor records',value:e.sponsors}]}/>
      </Block>}
    </div>
  </>;
}

function Sales({data}) {
  const {inquiries:q,sandbox:s,reported:r,sales}=data;
  const ranked=data.objects.filter(o=>o.inquiries).map(o=>({label:o.title,value:o.inquiries,sub:o.artist})).sort(order);
  return <>
    <Stats items={[['Purchase inquiries',q.received,number(q.open)+' still open'],['Reported sales',r.sales,'Distinct works'],
      ['Reported gross',money(r.gross),number(r.valued)+' with amounts'],['Recorded commission',money(r.commission),'On valued reports']]}/>
    <div className="an-grid">
      <Block title="Inquiry status" note="Requests received in this period, grouped by their status today">
        <Bars items={[{label:'Open or acknowledged',value:q.open},{label:'Closed',value:q.closed}]} empty="No purchase requests in this period."/>
      </Block>
      <Block title="Most requested works" note="Inquiries linked to currently published artwork">
        <Bars accent items={ranked.slice(0,5)} empty="No inquiries matched a currently published work."/>
      </Block>
    </div>
    <Block title="Reported sales" note="Each work counts once, on its first sale report. An asking price cannot establish the amount paid. Missing amounts appear as dashes.">
      <Stats items={[['Recorded gross',money(r.gross)],['Average known sale',money(r.valued?Math.round(r.gross/r.valued):null)],
        ['After commission',money(r.gross!=null && r.commission!=null?r.gross-r.commission:null)],['Commission paid',money(r.paidCommission)]]}/>
    </Block>
    {s.enabled && <Block title="Test checkout" note="Simulated orders only, grouped by checkout start date. Exclude all of these amounts from revenue.">
      <Stats items={[['Paid tests',s.paid],['Reserved',s.reserved],['Expired',s.expired],['Test gross',money(s.gross)],
        ['Simulated commission',money(s.commission)],['Tax',money(s.tax)],['Processing fees',money(s.processingFee)],
        ['Artist credit',money(s.artistCredit),'Includes tax'],['Confirmed transfers',s.transferred]]}/>
    </Block>}
    <Block title="Sales activity" note="Up to 100 most recent records. A sale report can remove a work from the public catalog.">
      {!sales.length?<p className="an-empty">No sales recorded for this period.</p>:<div className="an-scroll" tabIndex="0" role="region" aria-label="Sales activity">
        <table><thead><tr><th>Work</th><th>Date</th><th>Source</th><th>Gross</th><th>Commission</th></tr></thead>
          <tbody>{sales.map((sale,i)=><tr key={i}><th>{sale.title||'Previously listed work'}<small>{sale.artist}</small></th>
            <td>{stamp(sale.at,true)}</td><td>{sale.channel==='sandbox'?'Test checkout':'Artist report'}</td>
            <td>{money(sale.gross)}</td><td>{money(sale.commission)}</td></tr>)}</tbody></table>
      </div>}
    </Block>
  </>;
}
function Guide({artist}) {
  return <details className="an-help"><summary>How to read these figures</summary>
    <p>The date range includes today in Mountain Time. Comparisons use the previous equal period when activity exists. Today is still in progress. A partial period can look unusually quiet.</p>
    <p>Current figures come from synced accounts and published listings. A person can bookmark several items. Guest choices stored only on a device are missing from these totals.</p>
    <p>Activity starts when a visitor opts in. A browser identifier rotates after 30 days. Sessions end after 30 idle minutes in a tab. One person can count more than once. Dashes mark unavailable figures. Activity totals cover the measured sample only.</p>
    <p>A listing view counts a card seen while browsing. Discover views count swipe cards separately. Detail views count opened listings. Each change of decision counts once, including a save after a pass. A route can include the same stop on different days.</p>
    <p>{artist?'This report covers your currently published profile and works. Details for withdrawn listings disappear. Reports of sales and inquiries can remain.':'Audience locations come only from visitors who share them. The cities people browse are a separate measure. Spark save rate uses sessions that both built and saved a Spark route divided by sessions with a build.'}</p>
  </details>;
}
export function Analytics({applicationId,refreshKey=0}) {
  const artist=Boolean(applicationId);
  const tabs=[['summary','Overview'],['audience','Audience'],['activity','Engagement'],['listings',artist?'Profile & works':'Listings'],
    ...(!artist?[['routes','Routes'],['people','People & publishing']]:[]),['sales','Sales & inquiries']];
  const [tab,select]=useState('summary');
  const [days,period]=useState('30');
  const [reload,retry]=useState(0);
  const [result,show]=useState(null);
  const [error,fail]=useState(null);
  useEffect(()=>{
    let active=true;
    show(null);
    fail(null);
    request((artist?'/application':'/review')+'/analytics?days='+days,'GET',undefined,applicationId)
      .then(data=>{if (active) show(data);}).catch(e=>{if (active) fail(e);});
    return ()=>{active=false;};
  },[applicationId,artist,refreshKey,reload,days]);
  return <section className="analytics" aria-label={artist?'Artist analytics':'Site analytics'}>
    <div className="an-row an-heading">
      <div><h2>{artist?result?.objects.find(o=>o.type==='Artist')?.title||'Portfolio activity':'Site analytics'}</h2>
        {result && <p className="an-note">{stamp(result.start,true)} – {stamp(result.today,true)} · Mountain Time · Updated {new Date(result.asOf).toLocaleTimeString('en-US',{timeZone:'America/Denver',hour:'numeric',minute:'2-digit'})}</p>}</div>
      <div className="an-controls"><Radio label="Report period" value={days} set={period}
        options={['7','30','90'].map(n=>[n,n+' days'])}/>
        {artist && <button type="button" className="button secondary" onClick={()=>retry(n=>n+1)}>Refresh</button>}
      </div>
    </div>
    <nav className="an-tabs" aria-label="Analytics sections">
      {tabs.map(([key,label])=><button type="button" key={key} aria-current={tab===key?'page':undefined} onClick={()=>select(key)}>{label}</button>)}
    </nav>
    {error?<div role="alert"><p>{error.message}</p><button type="button" className="button" onClick={()=>retry(n=>n+1)}>Try again</button></div>:
      !result?<p role="status">Loading analytics…</p>:<>
        <div className="an-scope">
          <p>{result.seen?'Activity includes visitors who opted in. Current counts use records as of today.':
            'No opted-in activity recorded for this period. Current records and sales are shown where available.'}</p>
          <Guide artist={artist}/>
        </div>
        {tab==='summary' && <Summary data={result} artist={artist} open={()=>{select('listings');document.querySelector('.an-tabs')?.scrollIntoView({block:'start'});}}/>}
        {tab==='audience' && <Activity data={result} artist={artist}/>}
        {tab==='activity' && <Engagement data={result} artist={artist}/>}
        {tab==='listings' && <Listings data={result} artist={artist}/>}
        {tab==='routes' && !artist && <Routes data={result}/>}
        {tab==='people' && !artist && <People data={result}/>}
        {tab==='sales' && <Sales data={result}/>}
      </>}
  </section>;
}
