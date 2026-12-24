import { useEffect, useRef, useState } from 'react';
import { denverTime, expired, httpsUrl } from '../shared/editorial.mjs';
import './editorial.css';
import { request } from './api.mjs';
import { Check, ErrorBox, Field } from './ui.jsx';

const editionPath = date => '/review/editorial/issues/' + date;
const recordPath = id => '/review/editorial/records/' + id;
const states = { pending:'Awaiting review', approved:'Approved', declined:'Declined', withdrawn:'Withdrawn',
  draft:'Draft', sent:'Sent', expired:'Expired', reserved:'Awaiting payment', paid:'Paid',
  released:'Reservation expired', refund_review:'Refund review', refunded:'Refunded' };

const cities={taos:'Taos','santa-fe':'Santa Fe'};
const kinds={event:'Event',exhibition:'Exhibition',opening:'Opening'};
const schedules={scheduled:'Scheduled',rescheduled:'Rescheduled',postponed:'Postponed',canceled:'Canceled'};
const stateOptions={pending:'Awaiting review',approved:'Approved',declined:'Declined',withdrawn:'Withdrawn'};
const originLabel=draft=>draft.feed?'Trusted calendar':draft.ai?'Imported draft':'Public submission';
const dateLabel=day=>day ? new Date(day+'T12:00:00').toLocaleDateString('en-US',{dateStyle:'medium'}) : '';
const timeLabel=time=>time ? new Date('2000-01-01T'+time).toLocaleTimeString('en-US',{timeStyle:'short'}) : '';
const dateRange=row=>[dateLabel(row.startDate),row.endDate!==row.startDate&&dateLabel(row.endDate)].filter(Boolean).join(' – ');
const hours=row=>row.hours||[row.startTime,row.endTime].filter(Boolean).map(timeLabel).join(' – ');
const catalogUrl=(origin,path)=>origin ? new URL(path,origin).href : '';
function mediaUrl(item,origin) {
  if(item.image_id) return '/api/review/editorial/media/'+item.image_id;
  const {feed,image}=item.draft;
  return feed&&/^\/assets\/(?:events\/)?[a-z0-9-]+\.webp$/.test(image)?catalogUrl(origin,image):'';
}
function Select({label,options,...props}) {
  return <label className="editorial-review-field">{label}
    <select {...props}>{Object.entries(options).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>
  </label>;
}

function Entry({ item, records, refresh, catalogOrigin }) {
  const view=item.draft;
  const calendar=item.category==='calendar';
  const pending=item.state==='pending';
  const image=mediaUrl(item,catalogOrigin);
  const [working,setWorking] = useState(false);
  const [error,setError] = useState(null);
  const [confirm,setConfirm] = useState('');
  const [clearance,setClearance] = useState(false);
  const [note,setNote] = useState('');
  const [summary,setSummary] = useState(view.summary);
  const [relatedId,setRelatedId] = useState(view.relatedId || '');
  const [artistSlug,setArtistSlug] = useState(view.artistSlug || '');
  const [photo,setPhoto] = useState(null);
  const [alt,setAlt] = useState('');
  const [credit,setCredit] = useState('');
  const [imageRights,setImageRights] = useState(false);
  const [schedule,setSchedule] = useState(()=>({
    title:view.title,kind:view.kind,city:view.city,source:view.source,venue:view.venue,
    startDate:view.startDate,endDate:view.endDate,startTime:view.startTime||'',endTime:view.endTime||'',
    scheduleStatus:view.scheduleStatus||'scheduled',address:view.address||'',hours:view.hours||'',
    admission:view.admission||'',imageAlt:view.imageAlt||'',imageCredit:view.imageCredit||'',
  }));
  const [visiting,setVisiting]=useState(view.kind==='exhibition'&&!view.startTime);
  const useHours=schedule.kind==='exhibition'&&visiting;
  const entry={...schedule,hours:useHours?schedule.hours:'',startTime:useHours?'':schedule.startTime,endTime:useHours?'':schedule.endTime};
  const exhibitionOptions=records.filter(row=>row.id!==item.id&&row.approved?.kind==='exhibition'&&row.approved.city===entry.city);
  const source=httpsUrl(calendar?entry.source:view.destination);
  const textOnly=calendar&&view.feed&&!view.image&&!item.image_id;
  const canApprove=(textOnly||image&&entry.imageAlt.trim())&&clearance&&summary.trim()&&(!calendar||source&&entry.city&&entry.title.trim()&&
    entry.venue.trim()&&entry.address.trim()&&entry.admission.trim()&&entry.startDate&&
    entry.endDate>=entry.startDate&&(useHours?entry.hours.trim():entry.startTime&&(entry.endTime||view.endTimeUnlisted)));

  function field(key) {
    return {value:schedule[key],onChange:event=>{
      const value=event.target.value;
      if(key==='city'||key==='kind') setRelatedId('');
      if(key==='kind') setVisiting(value==='exhibition');
      setSchedule(current=>({...current,[key]:value}));
    }};
  }
  async function run(operation) {
    setWorking(true);
    setError(null);
    try {
      await operation();
      setConfirm('');
      await refresh();
    } catch (failure) { setError(failure); }
    finally { setWorking(false); }
  }
  function decide(action) {
    return run(()=>request(recordPath(item.id),'POST',{
      revision:item.revision,action,clearance,relatedId:entry.kind==='opening'?relatedId:'',artistSlug,note,summary,
      schedule:action==='approve'&&calendar ? (textOnly ? {...entry,imageAlt:undefined,imageCredit:undefined} : entry) : undefined,
    }));
  }
  function upload(event) {
    event.preventDefault();
    const form=event.currentTarget;
    return run(async()=>{
      const query=new URLSearchParams({revision:item.revision,alt,credit,rights:imageRights?'yes':'no'});
      const response=await fetch('/api'+recordPath(item.id)+'/photo?'+query,{
        method:'POST',headers:{'X-Intake-Request':'1','Content-Type':'application/octet-stream'},body:photo,
      });
      if (!response.ok) throw new Error((await response.json()).message);
      setSchedule(current=>({...current,imageAlt:alt,imageCredit:credit}));
      setClearance(false);
      setImageRights(false);
      setPhoto(null);
      setAlt('');
      setCredit('');
      form.reset();
    });
  }
  const origin=originLabel(view);
  return <article className="review-block editorial-review">
    <header>
      <p>{states[item.state]}{calendar?' · '+origin:''}{item.approved&&pending?' · An earlier version is live':''}</p>
      <h3>{entry.title}</h3>
      <div className="actions">
        {source&&<a className="button secondary" href={source} target="_blank" rel="noreferrer">{calendar?'Official event page':'Advertiser site'}</a>}
        {image&&<a className="button secondary" href={image} target="_blank" rel="noreferrer">View full image</a>}
        {view.imageSource&&httpsUrl(view.imageSource)&&<a className="button secondary" href={view.imageSource} target="_blank" rel="noreferrer">Image source</a>}
        {calendar&&item.approved&&catalogOrigin&&<a className="button secondary" target="_blank" rel="noreferrer"
          href={catalogUrl(catalogOrigin,'/'+item.approved.city+'/whats-on/'+item.id)}>Public listing</a>}
      </div>
    </header>
    <section className="ed-preview" aria-label={calendar?'Event preview':'Sponsor preview'}>
      {image&&<figure>
        <img className="editorial-preview-image" src={image} alt={entry.imageAlt||'Proposed editorial image'}/>
      </figure>}
      <div>
        {calendar&&<p className="ed-preview-kind">{kinds[entry.kind]} · {cities[entry.city]}
          {entry.scheduleStatus!=='scheduled'?' · '+schedules[entry.scheduleStatus]:''}</p>}
        <p>{summary}</p>
        {calendar&&<>
          <p>{dateRange(entry)}<br/>{hours(entry)} · Mountain Time</p>
          <p>{entry.venue}<br/>{entry.address}</p>
          <p>{entry.admission}</p>
        </>}
      </div>
    </section>
    <dl className="editorial-facts">
      {view.issueDate&&<div><dt>Issue</dt><dd>{dateLabel(view.issueDate)}</dd></div>}
      {view.organization&&<div><dt>Advertiser</dt><dd>{view.organization}</dd></div>}
      {item.payment_state&&<div><dt>Payment</dt><dd>{states[item.payment_state]} · {
        new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(item.payment_amount/100)}</dd></div>}
      {view.relatedTitle&&<div><dt>Related exhibition</dt><dd>{view.relatedTitle}</dd></div>}
      {view.organizer&&<div><dt>Organizer</dt><dd>{view.organizer}</dd></div>}
      {view.contact&&<div><dt>Private contact</dt><dd>{view.contact}</dd></div>}
      <div><dt>Photo permission</dt><dd>{!image?'No photo attached':item.image_id?
        (view.imageRights?'Declared':'Needs clearance'):'Image from event source'}</dd></div>
      {entry.imageAlt&&<div><dt>Image description</dt><dd>{entry.imageAlt}</dd></div>}
      {entry.imageCredit&&<div><dt>Image credit</dt><dd>{entry.imageCredit}</dd></div>}
      {item.review_note&&<div><dt>Last review note</dt><dd>{item.review_note}</dd></div>}
      <div><dt>Reference</dt><dd>{item.id.slice(0,8).toUpperCase()}</dd></div>
    </dl>
    {pending&&<>
      <label className="editorial-review-field">Public description
        <textarea value={summary} onChange={event=>setSummary(event.target.value)} maxLength={calendar?900:250} rows={4}/>
      </label>
      {calendar&&<details className="details-block">
        <summary>Edit event details</summary>
        <div className="stack">
          <Field id="ed-title" label="Title" maxLength={130} {...field('title')}/>
          <div className="field-grid">
            <Select label="Listing type" options={kinds} {...field('kind')}/>
            <Select label="City" options={cities} {...field('city')}/>
            <Field id="ed-venue" label="Venue" maxLength={140} {...field('venue')}/>
            <Field id="ed-address" label="Street address" maxLength={220} {...field('address')}/>
            <Field id="ed-start-date" label="Start date" type="date" {...field('startDate')}/>
            <Field id="ed-end-date" label="End date" type="date" min={entry.startDate} {...field('endDate')}/>
          </div>
          {entry.kind==='exhibition'&&<label><input type="checkbox" checked={visiting} onChange={event=>setVisiting(event.target.checked)}/> Use exhibition hours</label>}
          {useHours ? <Field id="ed-hours" label="Visiting hours" maxLength={160} {...field('hours')}/> :
            <div className="field-grid">
              <Field id="ed-start-time" label="Start time in New Mexico" type="time" {...field('startTime')}/>
              <Field id="ed-end-time" label="End time in New Mexico" type="time" {...field('endTime')}/>
            </div>}
          <div className="field-grid">
            <Field id="ed-admission" label="Admission" maxLength={150} {...field('admission')}/>
            <Select label="Schedule status" options={schedules} {...field('scheduleStatus')}/>
          </div>
          <Field id="ed-source" label="Official event URL" type="url" maxLength={480} {...field('source')}
            error={!source?'Use an HTTPS link.':''}/>
          {image&&<>
            <Field id="ed-alt" label="Image description" maxLength={180} {...field('imageAlt')}/>
            <Field id="ed-credit" label="Image credit" maxLength={180} {...field('imageCredit')}/>
          </>}
          {entry.kind==='opening'&&<Select label="Published exhibition" options={{'':'No linked exhibition',
            ...Object.fromEntries(exhibitionOptions.map(row=>[row.id,row.approved.title]))}} value={relatedId}
            onChange={event=>setRelatedId(event.target.value)}/>}
          <Field id="ed-artist" label="Published artist profile slug (optional)" maxLength={110} value={artistSlug}
            onChange={event=>setArtistSlug(event.target.value)}/>
        </div>
      </details>}
      {textOnly&&<p>This listing can run without a photo. Attach one only if it shows this program.</p>}
      <details className="details-block" open={!image&&!textOnly||undefined}>
        <summary>{image?'Replace the image':'Attach an image'}</summary>
        <form onSubmit={upload} className="editorial-photo-form">
          <Field id="ed-photo" label="Cleared photo" type="file" accept="image/jpeg,image/png,image/webp" required
            hint="JPEG, PNG or WebP. At least 1,080 pixels on the longest side. Up to 12 MB and 52 megapixels."
            onChange={event=>setPhoto(event.target.files[0])}/>
          <Field id="ed-new-alt" label="Photo description" value={alt} maxLength={180} required onChange={event=>setAlt(event.target.value)}/>
          <Field id="ed-new-credit" label="Photo credit" value={credit} maxLength={180} onChange={event=>setCredit(event.target.value)}/>
          <label><input type="checkbox" required checked={imageRights} onChange={event=>setImageRights(event.target.checked)}/> I confirmed publication permission.</label>
          <button type="submit" className="button secondary left" disabled={working}>Attach photo</button>
        </form>
      </details>
      <Field id="ed-review-note" label="Review note" value={note} maxLength={500} onChange={event=>setNote(event.target.value)}/>
      <label><input type="checkbox" checked={clearance} onChange={event=>setClearance(event.target.checked)}/> I checked the information and publication permission.</label>
      {clearance&&!canApprove&&<p className="problem">Check the image, description, location, link, dates, times and admission before approval.</p>}
    </>}
    <ErrorBox error={error}/>
    {error?.fields&&<ul>{Object.entries(error.fields).map(([key,message])=><li key={key}>{message}</li>)}</ul>}
    {confirm ? <div className="ed-confirm">
      <p>{confirm==='withdraw'?'Withdraw this listing? It will disappear from the public site.':
        item.approved?'Decline this revision? The published version stays online.':'Decline this submission? It will stay off the public site.'}</p>
      <div className="actions">
        <button type="button" className="button secondary remove" disabled={working} onClick={()=>decide(confirm)}>
          {confirm==='withdraw'?'Confirm withdrawal':'Confirm decline'}</button>
        <button type="button" className="button secondary" disabled={working} onClick={()=>setConfirm('')}>Cancel</button>
      </div>
    </div> : <div className="actions">
      {pending&&<>
        <button type="button" className="button" disabled={working||!canApprove} onClick={()=>decide('approve')}>
          {calendar?'Approve and publish':'Approve creative'}</button>
        <button type="button" className="button secondary" disabled={working} onClick={()=>setConfirm('decline')}>Decline</button>
      </>}
      {calendar&&item.state==='approved'&&<button className="button secondary" type="button" disabled={working} onClick={()=>decide('revise')}>Edit listing</button>}
      {item.approved&&<button className="button secondary remove" type="button" disabled={working} onClick={()=>setConfirm('withdraw')}>Withdraw</button>}
    </div>}
  </article>;
}

function Newsletter({ dashboard, refresh }) {
  const [date,setDate] = useState(dashboard.nextIssue);
  const [issue,setIssue] = useState(null);
  const [error,setError] = useState(null);
  const [busy,setBusy] = useState(false);
  const [report,setReport] = useState(null);
  const [approve,setApprove] = useState(false);
  async function run(operation) {
    setBusy(true);
    setError(null);
    try { await operation(); } catch (failure) { setError(failure); }
    finally { setBusy(false); }
  }
  function preview(date) {
    setDate(date);
    setReport(null);
    setApprove(false);
    return run(async()=>setIssue(await request(editionPath(date)+'/preview','POST')));
  }
  const metrics=report && [['Sent',report.sent],['Clicks',report.clicks],['Opens',report.opens],['Bounces',report.bounces],['Unsubscribes',report.unsubscribes]];
  return <div className="desk-list">
    <ErrorBox error={error} />
    <p>{dashboard.newsletterSending?'Approved issues are eligible for the Thursday send.':'The newsletter is in preview mode.'}</p>
    <button className="button secondary" type="button" disabled={busy} onClick={()=>preview(dashboard.nextIssue)}>Preview next issue</button>
    {dashboard.issues.map(row=><div className="desk-row" key={row.issue_date}>
      <p>{row.issue_date} · {row.dispatch_started_at&&row.state==='approved'?'Checking delivery':states[row.state]}{row.last_error?' · '+row.last_error:''}</p>
      <div className="actions">
        <button className="button secondary" type="button" disabled={busy} onClick={()=>preview(row.issue_date)}>Open</button>
        {row.state==='sent' && <button className="button secondary" type="button" disabled={busy}
          onClick={()=>run(async()=>setReport(await request(editionPath(row.issue_date)+'/report')))}>View report</button>}
      </div>
    </div>)}
    {metrics && <dl className="metrics">{metrics.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v??'Unavailable'}</dd></div>)}</dl>}
    {issue && <section className="review-block">
      <h3>{issue.preview.subject}</h3><p>{issue.dispatch_started_at&&issue.state==='approved'?'Checking delivery':states[issue.state]}</p>
      <iframe title="Email preview" sandbox="" srcDoc={issue.preview.html} className="newsletter-preview"/>
      <details><summary>Plain text version</summary><pre className="weekly-plain">{issue.preview.plain}</pre></details>
      {issue.state==='draft' && <>
        <Check id="editorial-issue-approval" label="I approve this edition and its links." checked={approve} change={setApprove}/>
        <button className="button" type="button" disabled={!approve||busy} onClick={()=>run(async()=>{
          await request(editionPath(date)+'/approve','POST',{digest:issue.digest,reviewNote:''});
          setIssue(await request(editionPath(date)+'/preview','POST'));
          setApprove(false);
          await refresh();
        })}>Approve issue</button>
      </>}
    </section>}
  </div>;
}

function SourceCheck({dashboard, refresh}) {
  const [checking,setChecking]=useState(false);
  const [report,setReport]=useState(null);
  const [error,setError]=useState(null);
  const job=dashboard.jobs?.find(item=>item.name.startsWith('calendar:')&&item.completed_at);
  let last;
  if(job) {
    try { last=JSON.parse(job.result||'{}'); }
    catch { last={error:'The last report could not be read.'}; }
  }
  const result=report||last;
  const lastCheck=job?.name==='calendar:manual'?
    'Last staff check · '+denverTime(new Date(Number(job.completed_at))).replace('T',' ')+' MT':
    'Last scheduled check · '+job?.name.slice(9);
  async function check() {
    setChecking(true);
    setError(null);
    try {
      setReport(await request('/review/editorial/refresh','POST'));
      await refresh();
    } catch(failure) { setError(failure); }
    finally { setChecking(false); }
  }
  return <div className="ed-sources">
    <div>
      <p>Public submissions need approval. Complete listings from trusted calendars appear automatically.</p>
      {result&&<div role="status" className="field-hint">
        {report?'Source check complete':lastCheck}
        {result.error?' · '+result.error:' · '+(result.scanned||0)+' checked · '+(result.published||0)+' published · '+(result.removed||0)+' removed'}
        {result.sourcesNeedingAttention?.length>0&&<details>
          <summary>{result.sourcesNeedingAttention.length===1?'1 source needs attention':result.sourcesNeedingAttention.length+' sources need attention'}</summary>
          <p>We keep existing listings through their scheduled dates when a calendar is unavailable.</p>
          <ul>{result.sourcesNeedingAttention.map((url,index)=><li key={index}>
            {result.sourceIssues?.[url]&&<>{result.sourceIssues[url]} · </>}{httpsUrl(url)?
            <a href={url} target="_blank" rel="noreferrer">{url}</a>:String(url)}</li>)}</ul>
        </details>}
      </div>}
      <ErrorBox error={error}/>
    </div>
    <button type="button" className="button secondary" disabled={checking} onClick={check}>
      {checking?'Checking calendar sources…':'Check calendar sources'}</button>
  </div>;
}

const emptyFilters={city:'',status:'',dates:'',source:'',query:''};
function ReviewQueue({dashboard,view,refresh}) {
  const [filters,setFilters]=useState(emptyFilters);
  const [open,setOpen]=useState('');
  const calendar=view==='calendar';
  const {catalogOrigin,records}=dashboard;
  const review=useRef(null);
  const queue=useRef(null);
  const all=records.filter(row=>row.category===view);
  const city=filters.city||'taos';
  const now=dashboard.now||denverTime();
  const matching=all.filter(({state,draft,id})=>{
    if(filters.city&&draft.city!==filters.city) return false;
    if(filters.status&&state!==filters.status) return false;
    if(filters.dates&&expired(draft,now)!==(filters.dates==='archive')) return false;
    if(filters.source&&originLabel(draft)!==filters.source) return false;
    if(!filters.query.trim()) return true;
    return [draft.title,draft.venue,draft.address,draft.organizer,draft.contact,draft.source,id]
      .some(value=>value?.toLowerCase().includes(filters.query.trim().toLowerCase()));
  });
  const item=all.find(row=>row.id===open)||matching[0];
  useEffect(()=>{
    if(open) review.current?.focus();
  },[open]);
  function filter(key) {
    return {value:filters[key],onChange:event=>{
      setOpen('');
      setFilters({...filters,[key]:event.target.value});
    }};
  }
  function back() {
    setOpen('');
    requestAnimationFrame(()=>queue.current?.focus());
  }
  return <>
    {calendar&&<>
      <SourceCheck dashboard={dashboard} refresh={refresh}/>
      <div className="ed-filters">
        <Field id="ed-search" label="Search listings" type="search" placeholder="Title, venue, contact or reference" {...filter('query')}/>
        <Select label="City" options={{'':'Both cities',...cities}} {...filter('city')}/>
        <Select label="Source" options={{'':'All sources','Public submission':'Public submissions','Trusted calendar':'Trusted calendars','Imported draft':'Imported drafts'}} {...filter('source')}/>
        <Select label="Status" options={{'':'All statuses',...stateOptions}} {...filter('status')}/>
        <Select label="Dates" options={{'':'All dates',upcoming:'Now & upcoming',archive:'Archive'}} {...filter('dates')}/>
        <button className="button secondary" type="button" onClick={()=>{setOpen('');setFilters(emptyFilters);}}>Clear filters</button>
      </div>
      <div className="ed-tools">
        <div className="actions">
          <span role="status">{matching.length} of {all.length} listings</span>
          <button type="button" className="button secondary" aria-pressed={filters.status==='pending'}
            onClick={()=>{setOpen('');setFilters({...emptyFilters,status:filters.status==='pending'?'':'pending'});}}>
            Awaiting review ({all.filter(row=>row.state==='pending').length})</button>
        </div>
        {catalogOrigin&&<div className="actions">
          <a className="button secondary" href={catalogUrl(catalogOrigin,'/'+city+'/whats-on')} target="_blank" rel="noreferrer">
            {cities[city]} calendar</a>
          <a className="button" href={catalogUrl(catalogOrigin,'/submit-event?city='+city)} target="_blank" rel="noreferrer">Submit an event</a>
        </div>}
      </div>
    </>}
    <div className={'ed-layout'+(open&&item?' ed-selected':'')}>
      <div className="ed-queue" ref={queue} tabIndex="-1" aria-label="Review queue">
        {matching.map(row=>{
          const draft=row.draft;
          const status=calendar&&expired(draft,now)?'Ended':schedules[draft.scheduleStatus]||'';
          return <div key={row.id} className={'ed-record'+(item?.id===row.id?' ed-current':'')}>
            <div>
              <small>{states[row.state]}{calendar?' · '+originLabel(draft):''}
                {row.payment_state?' · '+states[row.payment_state]:''}</small>
              <h3>{draft.title}</h3>
              {calendar&&<>
                <p>{draft.venue} · {cities[draft.city]}</p>
                <p>{dateRange(draft)}{draft.startTime?' · '+timeLabel(draft.startTime):''}
                  {status&&status!=='Scheduled'?' · '+status:''}</p>
              </>}
            </div>
            <button type="button" className="button secondary" onClick={()=>setOpen(row.id)}
              aria-label={'Open '+draft.title} aria-controls="ed-record" aria-pressed={item?.id===row.id&&Boolean(open)}>Open</button>
          </div>;
        })}
        {!matching.length&&<p>{all.length?'No listings match the selected filters.':'No submissions to review.'}</p>}
      </div>
      <div id="ed-record" ref={review} tabIndex="-1">
        {item&&<>
          <button type="button" className="button secondary ed-back" onClick={back}>Back to review queue</button>
          <Entry key={item.id+':'+item.state} item={item} records={records} refresh={refresh} catalogOrigin={catalogOrigin}/>
        </>}
      </div>
    </div>
  </>;
}

export function EditorialDesk({refreshKey=0}) {
  const [data,setData]=useState(null);
  const [error,setError]=useState(null);
  const [view,setView]=useState('calendar');
  const generation=useRef(0);
  async function refresh() {
    const current=++generation.current;
    setError(null);
    const first=await request('/review/editorial');
    const records=new Map(first.records.map(row=>[row.id,row]));
    let page=first;
    while(page.hasMore&&generation.current===current) {
      page=await request('/review/editorial?page='+(page.page+1));
      for(const row of page.records) records.set(row.id,row);
    }
    if(generation.current===current) setData({...first,records:[...records.values()]});
  }
  useEffect(()=>{refresh().catch(setError);},[refreshKey]);
  return <section className="editorial-desk">
    <div className="ed-tools">
      <h2>Editorial</h2>
      <div className="actions" aria-label="Editorial views">
        {[['calendar','Calendar'],['weekly','Weekly roundup'],['sponsor','Sponsorship']].map(([id,label])=>
          <button key={id} type="button" className="button secondary" aria-pressed={view===id}
            onClick={()=>setView(id)}>{label}</button>)}
      </div>
    </div>
    <ErrorBox error={error}/>
    {!data&&!error&&<p>Loading editorial records.</p>}
    {data&&view==='weekly'&&<Newsletter dashboard={data} refresh={refresh}/>}
    {data&&view!=='weekly'&&<>
      {view==='sponsor'&&<p>{data.checkoutConfigured?'Stripe checkout is connected.':'Stripe checkout is in preview mode.'}</p>}
      <ReviewQueue key={view} dashboard={data} view={view} refresh={refresh}/>
    </>}
  </section>;
}
