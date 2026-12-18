import React, { useEffect, useState } from 'react';
import { request } from './api.mjs';
import { ErrorBox, Field } from './ui.jsx';

const offerStates = {
  open:'Open', countered:'Countered', agreed:'Agreed', paid:'Awaiting seller confirmation',
  complete:'Complete', declined:'Declined', withdrawn:'Withdrawn',
};
function Counts({ title, items }) {
  return <section className="review-block">
    <h3>{title}</h3>
    <dl className="staff-counts">{items.map(([label,value]) =>
      <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl>
  </section>;
}

export function PatronDesk({ refreshKey }) {
  const [data,setData] = useState(null);
  const [error,setError] = useState(null);
  const [filter,setFilter] = useState('');
  const [visibility,setVisibility] = useState('');
  useEffect(() => {
    let active=true;
    setError(null);
    request('/review/patrons').then(result => { if (active) setData(result); })
      .catch(failure => { if (active) { setData(null);setError(failure); } });
    return () => { active=false; };
  },[refreshKey]);
  if (error) return <ErrorBox error={error}/>;
  if (!data) return <p role="status">Loading patron activity…</p>;
  const {planning,collection,offers,sandboxOrders,works,catalogOrigin}=data;
  const results=works.filter(row=>(!visibility||row.visibility===visibility) &&
    [row.title,row.artist,row.medium].some(value=>value?.toLowerCase().includes(filter.trim().toLowerCase())));
  return <div className="patron-desk">
    <h2>Patron activity</h2>
    <p>These totals cover signed-in accounts. Device-only saves and visits stay on each visitor’s device.</p>
    <div className="staff-columns">
      <Counts title="Visit planning" items={[['Accounts with saves',planning.accountsWithSaves],
        ['Dated routes',planning.datedItineraries],['Calendar bookmarks',planning.eventBookmarks]]}/>
      <Counts title="My Collection" items={[['Private works',collection.private],['Shared works',collection.public],
        ['Listed for test offers',collection.sale]]}/>
      <Counts title="Collector offers" items={Object.entries(offerStates).map(([key,label])=>[label,offers[key]])}/>
      <section className="staff-stack">
        {sandboxOrders && <Counts title="Test checkout" items={[['Reserved',sandboxOrders.reserved],
          ['Paid',sandboxOrders.paid],['Expired',sandboxOrders.expired]]}/>}
        <section className="review-block">
          <h3>Patron access</h3>
          <p>{data.signInAvailable?'Sign-in configured':'Device-only planning'} · {data.voicePlannerAI?'Spark model configured':'Spark uses catalog suggestions'}</p>
          {catalogOrigin && <div className="actions">
            {[['/saved','Overview'],['/saved#saved','Saved'],['/saved#routes','My Routes'],
              ['/saved#collection','My Collection'],['/saved#account','Account'],
              ['/routes','Spark'],['/discover','Discover'],['/discover?tab=events','What’s On']].map(([path,title]) =>
              <a className="button secondary" key={path} href={new URL(path,catalogOrigin).href} target="_blank" rel="noreferrer">{title}</a>)}
          </div>}
        </section>
      </section>
    </div>
    <h2>Shared artwork</h2>
    <p>Up to 100 recently updated works. Private artwork, acquisition details and conversations stay with the patrons.</p>
    <div className="staff-filters">
      <Field id="collector-work-search" label="Title, artist or medium" type="search" value={filter} onChange={event=>setFilter(event.target.value)}/>
      <label className="field">Visibility
        <select value={visibility} onChange={event=>setVisibility(event.target.value)}>
          <option value="">All shared artwork</option><option value="public">Shared</option><option value="sale">Test listings</option>
        </select>
      </label>
    </div>
    {!results.length && <p role="status">{works.length?'No matching works.':'No shared works yet.'}</p>}
    <div className="staff-columns">{results.map((item,index)=>
      <article key={index} className="review-block"><h3>{item.title}</h3>
        <p>{[item.artist,item.medium,item.visibility==='sale'?'Test listing':'Shared'].filter(Boolean).join(' · ')}</p>
      </article>)}</div>
  </div>;
}
