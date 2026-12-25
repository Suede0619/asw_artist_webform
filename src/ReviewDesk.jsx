import { VisitSummary, WorkVisitSummary } from './ArtistVisits.jsx';
import { PatronDesk } from './PatronDesk.jsx';
import { sellerStatus, soldWorks } from './SellerDashboard.jsx';
import { EditorialDesk } from './EditorialDesk.jsx';
import React, { useEffect, useRef, useState } from 'react';
import { Analytics } from './Analytics.jsx';
import { request } from './api.mjs';
import { categoryNames } from '../shared/artwork-taxonomy.mjs';
import { Check, dateText, ErrorBox, Field, Panel, TextArea } from './ui.jsx';

function Login({ onLogin }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function signIn(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const linkKey = new URLSearchParams(window.location.hash.slice(1)).get('team');
      const teamKey = /^[\w-]{43}$/.test(linkKey || '') ? linkKey : undefined;
      await request('/review/login', 'POST', { password, teamKey });
      if (teamKey) window.history.replaceState(null, '', window.location.pathname + window.location.search);
      await onLogin();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  return <Panel title="Staff review" illustrated intro="Sign in to review artists, calendar submissions and patron activity.">
    <form onSubmit={signIn} className="stack">
      <Field id="review-password" label="Review desk password" type="password" required autoComplete="current-password"
        value={password} onChange={(event) => setPassword(event.target.value)} />
      <ErrorBox error={error} />
      <button className="button left" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  </Panel>;
}

function PrivatePhotos({ images, portrait = false }) {
  if (!images?.length) return null;
  return <div className="staff-photos">
    {images.map(({ id, alt }) => <figure key={id}>
      <a href={'/api/review/assets/' + id} target="_blank" rel="noreferrer">
        <img loading="lazy" src={'/api/review/assets/' + id} alt={alt || (portrait ? 'Artist portrait' : 'Artwork photo')} />
      </a>
    </figure>)}
  </div>;
}

function ApplicationReview({ item, close, change }) {
  const [note, setNote] = useState('');
  const [clearance, setClearance] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const { profile, permissions } = item.draft;
  const pilot = item.artistPilot;
  const canPreview = item.preview && ['submitted', 'published'].includes(item.status);
  const previewBase = '/api/review/preview/' + item.id + '/';
  const published = item.status === 'published' && item.isPublished;
  // The submitted draft can still say available after a sale or a completed delisting.
  const sold = pilot ? soldWorks(item.seller) : new Set();
  const works = item.draft.works.map(work => {
    if (sold.has(work.id)) return { ...work, availability: 'Sold' };
    if (pilot && item.seller.delistings.some(d => d.work_id === work.id && d.removed_at)) {
      return { ...work, availability: 'Delisted' };
    }
    return work;
  });

  async function decide(action) {
    setBusy(true);
    setError(null);
    try {
      await change(action, note, clearance);
      setNote('');
      setClearance(false);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return <div className="desk-detail stack">
    <button type="button" className="button secondary left" onClick={close}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 12H4m7-7-7 7 7 7" /></svg>
      Back to submissions
    </button>
    <div className="review-block">
      <h2>{profile.name || 'Untitled submission'}</h2>
      <p>{sellerStatus(item)} · {item.reference}{item.isPublished ? ' · Catalog visible' : ''}</p>
      {(item.catalogUrl || canPreview) && <div className="actions review-links">
        {item.catalogUrl && <a className="button secondary" href={item.catalogUrl}>Open public artist gallery</a>}
        {canPreview && <>
          <a className="button secondary" href={previewBase + 'profile'} target="_blank" rel="noreferrer">Preview artist page</a>
          <a className="button secondary" href={previewBase + 'art'} target="_blank" rel="noreferrer">Preview artwork grid</a>
          <a className="button secondary" href={previewBase + 'artists'} target="_blank" rel="noreferrer">Preview artist grid</a>
        </>}
      </div>}
      <dl className="summary-list">
        <dt>Private email</dt><dd>{item.email}</dd>
        <dt>Private phone</dt><dd>{profile.phone || '—'}</dd>
        <dt>Location</dt><dd>{[profile.city, profile.region].filter(Boolean).join(', ') || '—'}</dd>
        <dt>Public website</dt><dd>{profile.website || '—'}</dd>
        <dt>Public inquiry link</dt><dd>{profile.contactLink || '—'}</dd>
        <dt>Private studio notes</dt><dd>{profile.studio || '—'}</dd>
        <dt>Submitted</dt><dd>{dateText(item.submittedAt)}</dd>
      </dl>
      <VisitSummary profile={profile} />
      <p className="narrative">{profile.bio}</p>
      {profile.portrait && <PrivatePhotos images={[profile.portrait]} portrait />}
    </div>
    {pilot && <section className="review-block stack compact">
      <h3>Sandbox seller setup</h3>
      <dl className="summary-list">
        <dt>Approved</dt><dd>{dateText(item.seller.acceptedAt)}</dd>
        <dt>Agreement</dt><dd>{item.seller.needsRenewal ? 'Updated terms pending' : item.seller.agreedAt ? dateText(item.seller.agreedAt) + ' · ' + item.seller.agreement.version : 'Pending'}</dd>
        <dt>Stripe payouts ready</dt><dd>{dateText(item.seller.readyAt)}</dd>
      </dl>
      {item.seller.agreement && <ul>{item.seller.agreement.works.map(w => <li key={w.id}>{w.title} · Agreement accepted · ${(w.amount / 100).toFixed(2)}</li>)}</ul>}
      {item.seller.delistings.map(d => <p key={d.work_id}>{d.title} · {d.removed_at ? 'Removed ' + dateText(d.removed_at) : 'Delisting due ' + dateText(d.due_at)}</p>)}
      {item.seller.directSales.map(s => <p key={s.work_id}>{s.title} · Off-site sale ${(s.amount / 100).toFixed(2)} · ${(s.fee / 100).toFixed(2)} commission {s.commission_status === 'paid'
        ? 'paid ' + dateText(s.paid_at) : s.commission_status === 'below_minimum' ? 'due · Below Stripe’s payment minimum' : 'due'}</p>)}
    </section>}
    <div className="review-block">
      <h3>Permissions</h3>
      <dl className="summary-list">
        <dt>Artwork review</dt><dd>{permissions.review ? 'Permitted' : 'Pending'}</dd>
        <dt>Website use</dt><dd>{permissions.publicUse ? 'Artist opted in' : 'Artist confirmation needed'}</dd>
        <dt>Submission policy</dt><dd>{item.policyVersion || 'Draft only'}</dd>
        <dt>Limits and artwork credits</dt><dd>{permissions.limitations || 'None supplied'}</dd>
        <dt>Artwork photo credits</dt>
        <dd><ul>{works.flatMap(work=>(work.images || []).map((image,index)=>
          <li key={work.id+'-'+image.id}>{work.title || 'Untitled work'} · Photo {index+1} · {image.credit || 'Credit pending'}</li>
        ))}</ul></dd>
      </dl>
    </div>
    {works.map((work) => <article key={work.id} className="review-block">
      <h3>{work.title || 'Untitled work'}</h3>
      <p>{work.medium} · {work.height} × {work.width}{work.depth ? ' × ' + work.depth : ''} {work.units} · ${work.price} USD</p>
      <p className="narrative">{work.story}</p>
      <dl className="summary-list">
        <dt>Status</dt><dd>{work.availability || 'Unconfirmed'}</dd>
        <dt>Seller</dt><dd>{work.seller === 'gallery' ? [work.galleryName, work.galleryContact].filter(Boolean).join(' · ') : work.seller || 'Unconfirmed'}</dd>
        {profile.visit?.consent && work.availability === 'available' && <>
          <dt>Viewing locations</dt><dd><WorkVisitSummary work={work} /></dd>
        </>}
        <dt>Categories</dt><dd>{categoryNames(work) || '—'}</dd>
        <dt>Tags</dt><dd>{work.tags?.join(', ') || '—'}</dd>
        <dt>Year or edition</dt><dd>{[work.year, work.edition].filter(Boolean).join(' · ') || '—'}</dd>
        <dt>Location and delivery</dt><dd>{[work.location, work.delivery].filter(Boolean).join(' · ') || '—'}</dd>
        <dt>Listing terms read</dt><dd>{work.commissionAckVersion || 'No per-work acknowledgment recorded'}</dd>
        <dt>Review rights</dt><dd>{work.rights ? 'Artist confirmed' : 'Pending'}</dd>
        <dt>Restrictions</dt><dd>{work.restrictions || 'None supplied'}</dd>
      </dl>
      <PrivatePhotos images={work.images} />
      {canPreview && work.availability === 'available' &&
        <a className="button secondary" href={previewBase + 'work/' + work.id} target="_blank" rel="noreferrer">Preview artwork page</a>}
    </article>)}
    {item.sandboxOrders?.length>0 && <div className="review-block">
      <h3>Stripe sandbox orders</h3>
      <ul>{item.sandboxOrders.map(order=><li key={order.id}>
        {order.title} · {order.id.slice(0,8).toUpperCase()} · {order.state} ·
        {' $'+(order.amount/100).toFixed(2)+' artwork · $'+(order.fee/100).toFixed(2)+' commission'}
        {Number.isInteger(order.tax) && ' · $'+(order.tax/100).toFixed(2)+' tax · $'+((order.amount+order.tax)/100).toFixed(2)+' total'}
      </li>)}</ul>
    </div>}
    {item.reports.length > 0 && <div className="review-block">
      <h3>Artist updates</h3>
      <ul>{item.reports.map((report, index) =>
        <li key={report.created_at + ':' + index}>{report.kind} · {dateText(report.created_at)}{report.note ? ' · ' + report.note : ''}</li>)}</ul>
    </div>}
    {!['draft', 'withdrawn'].includes(item.status) && <div className="review-block stack">
      <h3>Editorial decision</h3>
      {pilot && item.status === 'submitted' && <p className="notice" role="status">
        {item.seller.acceptedAt ? 'Approved. The artist must finish the seller agreement and Stripe setup before publication.' :
          'Approve this artist to invite them to complete seller setup. The approved version will publish when the artist accepts the agreement and Stripe confirms payouts are ready.'}
      </p>}
      <TextArea id="decision-note" label="Decision note" rows={3} value={note} maxLength={1600}
        hint="For publication, record the clearance and availability evidence. A correction note goes to the artist."
        onChange={(event) => setNote(event.target.value)} />
      <Check id="decision-clear" label="I verified permissions, artwork photo credits, seller routing, current prices and availability."
        checked={clearance} change={setClearance} />
      <ErrorBox error={error} />
      <div className="actions">
        {pilot && item.status === 'submitted' && !item.seller.acceptedAt &&
          <button type="button" className="button" disabled={busy} onClick={() => decide('accept')}>Approve artist</button>}
        {!pilot && item.status !== 'changes_requested' && <button className="button" disabled={busy}
          type="button" onClick={() => decide('publish')}>{item.isPublished ? 'Publish current version' : 'Approve and publish'}</button>}
        <button className="button secondary" disabled={busy} type="button" onClick={() => decide('changes')}>Reject and request changes</button>
        {item.isPublished && <button className="button secondary remove" disabled={busy} type="button"
          onClick={() => { if (confirm('Take this profile and its artwork offline?')) decide('pause'); }}>Unpublish</button>}
      </div>
      <div role="status" className={published ? 'notice' : undefined}>
        {published && <>
          <p><strong>Published</strong></p>
          <p>The artist profile and approved artworks are visible in the catalog.</p>
          {item.catalogUrl && <a className="button secondary" href={item.catalogUrl}>View artist gallery</a>}
        </>}
      </div>
    </div>}
    <details className="details-block">
      <summary>Review and upload history</summary>
      <ul>{item.history.map((row, index) => <li key={index}>
        {dateText(row.created_at)} · {row.actor} · {row.action}{row.note ? ' · ' + row.note : ''}
      </li>)}</ul>
    </details>
  </div>;
}

function CallbackCard({ record, refresh }) {
  const [note, setNote] = useState(record.note);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const active = ['open', 'acknowledged'].includes(record.status);
  async function update(status) {
    setBusy(true);
    setError(null);
    try {
      await request('/review/callbacks/' + record.id, 'POST', { status, note });
      await refresh();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  return <article className="review-block">
    <h3>{record.name}</h3>
    <p><a href={'tel:' + record.phone}>{record.phone}</a> · {record.status}</p>
    <dl className="summary-list">
      <dt>Owner</dt><dd>{record.owner}</dd>
      <dt>Permission recorded</dt><dd>{dateText(record.consent_at)}</dd>
      <dt>Best time</dt><dd>{record.best_time || '—'}</dd>
      <dt>Question</dt><dd>{record.question || '—'}</dd>
    </dl>
    {active && <>
      <TextArea id={'callback-note-' + record.id} label="Internal note" value={note} rows={2} maxLength={900}
        onChange={(event) => setNote(event.target.value)} />
      <ErrorBox error={error} />
      <div className="actions">
        {record.status === 'open' && <button className="button secondary" disabled={busy} onClick={() => update('acknowledged')}>Acknowledge</button>}
        <button className="button" disabled={busy} onClick={() => update('completed')}>Mark called</button>
        <button className="button secondary" disabled={busy} onClick={() => update('closed')}>Close request</button>
      </div>
    </>}
    {!active && record.note && <p>{record.note}</p>}
  </article>;
}

export function ReviewDesk() {
  const [linkedApplication, setLinkedApplication] = useState(() => {
    const id = new URLSearchParams(window.location.search).get('application');
    return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id || '') ? id : null;
  });
  const [dashboard, setDashboard] = useState(null);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState(null);
  const [section,setSection] = useState(() => {
    const key=new URLSearchParams(location.search).get('section');
    return !linkedApplication && ['mail','callbacks','editorial','patrons','analytics'].includes(key) ? key : 'submissions';
  });
  const [revision,setRevision] = useState(0);
  const [status,setStatus] = useState('');
  // A request for an earlier section must not replace the current selection.
  const selection = useRef(0);
  function navigate(key) {
    selection.current++;
    setLoading(false);
    setSection(key);setApplication(null);setError(null);
    history.replaceState(null,'',location.pathname+(key==='submissions'?'':'?section='+key));
  }
  const [metricSource, setMetricSource] = useState(document.body.hasAttribute('data-artist-pilot') ? 'artist-pilot' : 'all');
  const [filter, setFilter] = useState('');
  const [application, setApplication] = useState(null);
  const [loading, setLoading] = useState(false);
  async function refresh() {
    const current = selection.current;
    let data;
    try {
      data = await request('/review');
    } catch (failure) {
      if (current !== selection.current) return false;
      if (failure.status === 401 && dashboard) {
        leaveDesk();
        return false;
      }
      throw failure;
    }
    if (current !== selection.current) return false;
    if (section==='editorial' && !data.editorialEnabled || section==='patrons' && !data.patronsEnabled)navigate('submissions');
    setDashboard(data);
    return true;
  }
  async function enter() {
    if (!await refresh()) return;
    setSignedOut(false);
    if (linkedApplication) await open(linkedApplication);
  }
  useEffect(() => {
    enter().catch((failure) => {
      if (failure.status === 401) setSignedOut(true);
      else setError(failure);
    });
  }, []);
  async function open(id) {
    const current = ++selection.current;
    setError(null);
    setLoading(true);
    try {
      const record = await request('/review/applications/' + id);
      if (current !== selection.current) return;
      setApplication(record);
      history.replaceState(null,'',location.pathname+'?application='+encodeURIComponent(id));
    } catch (failure) {
      if (current !== selection.current) return;
      if (failure.status === 401) leaveDesk();
      else setError(failure);
    } finally {
      if (current === selection.current) setLoading(false);
    }
  }
  async function retry(id) {
    try {
      await request('/review/mail/' + id + '/retry', 'POST');
      await refresh();
    } catch (failure) {
      setError(failure);
    }
  }
  function leaveDesk() {
    navigate('submissions');
    setLinkedApplication(null);
    setFilter('');
    setStatus('');
    setDashboard(null);
    setSignedOut(true);
  }
  async function logout() {
    try {
      await request('/review/logout', 'POST');
      leaveDesk();
    } catch (failure) {
      if (failure.status === 401) leaveDesk();
      else setError(failure);
    }
  }
  if (signedOut) return <Login onLogin={enter} />;
  if (!dashboard) return <Panel title="Staff review"><ErrorBox error={error} />{!error && <p>Loading…</p>}</Panel>;
  const labels = [
    ['visits', 'Invitation sessions'], ['started', 'Started'], ['submitted', 'Submitted'],
    ['published', 'Published'], ['validated_assets', 'Photos stored'],
    ['callback_requests', 'Call requests'], ['callbacks_completed', 'Calls completed'],
  ];
  const search = filter.trim().toLowerCase();
  const pilotOnly = metricSource === 'artist-pilot' && dashboard.pilotMetrics;
  const pilotIds = new Set(dashboard.applications.filter(item=>item.campaign==='artist-pilot').map(item=>item.id));
  const messages = dashboard.notifications.filter(item=>!pilotOnly || pilotIds.has(item.app_id));
  const submissions = dashboard.applications
    .filter(item => !pilotOnly || pilotIds.has(item.id))
    .map(item => ({ ...item, reference: item.reference || item.id.slice(0, 8).toUpperCase() }))
    .filter(item => !status || item.status===status)
    .filter(item => [item.reference, item.name, item.email].some(value => value?.toLowerCase().includes(search)));
  const metrics = pilotOnly ? Object.fromEntries(['started','submitted','published','validated_assets'].map(k=>[k,pilotOnly[k]]))
    : metricSource === 'all' ? dashboard.metrics : dashboard.campaignMetrics;
  return <Panel title="Staff review" narrow={false}>
    <div className="desk-bar">
      <nav aria-label="Review desk sections">
        {[['submissions', 'Submissions'], ['analytics', 'Analytics'], ['callbacks', 'Call requests'], ['mail', 'Email queue'],
          ...(dashboard.editorialEnabled ? [['editorial','Editorial']] : []),
          ...(dashboard.patronsEnabled ? [['patrons','Patrons']] : [])].map(([key, label]) =>
          <button type="button" className="button secondary" key={key} aria-current={section === key ? 'page' : undefined}
            onClick={() => navigate(key)}>{label}</button>)}
      </nav>
      <div className="desk-actions">
        <button className="button secondary" type="button" onClick={async () => {
          setError(null);
          try {
            if (!await refresh()) return;
            setRevision(n=>n+1);
            if (application) await open(application.id);
          } catch (failure) {
            setError(failure);
          }
        }}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 4v6h-6M20 10a8.25 8.25 0 1 0-.65 5.7" /></svg>
          Refresh
        </button>
        <button className="button secondary" type="button" onClick={logout}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M10 4H4v16h6M10 12h11m-5-5 5 5-5 5" /></svg>
          Sign out
        </button>
      </div>
    </div>
    <ErrorBox error={error} />
    {!application && ['submissions','mail'].includes(section) && <>
      <label className="metric-source" htmlFor="metric-source">{dashboard.pilotMetrics ? 'Review group' : 'Metrics source'}
        <select id="metric-source" value={metricSource} onChange={(event) => setMetricSource(event.target.value)}>
          {dashboard.pilotMetrics && <option value="artist-pilot">Artist sandbox</option>}
          <option value="all">All sources</option>
          <option value="taos-artists">Taos artist invitation</option>
        </select>
      </label>
      {section==='submissions' && <dl className="metrics">
        {labels.filter(([key]) => metrics[key] !== undefined)
          .map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{metrics[key]}</dd></div>)}
      </dl>}
    </>}
    {!application && ['submissions','mail'].includes(section) && messages.some((item) => item.state === 'failed') &&
      <p className="problem" role="status">Email delivery needs attention. Review the failed messages in the email queue.</p>}
    {section === 'submissions' && (application ?
      <ApplicationReview key={application.id} item={application} close={() => navigate('submissions')}
        change={async (action, note, clearance) => {
          const current = selection.current;
          const item = await request('/review/applications/' + application.id, 'POST', { revision: application.revision, action, note, clearance });
          if (current !== selection.current) return;
          setApplication(item);
          try {
            await refresh();
          } catch {
            setError('The decision was saved. Refresh the desk to update the queue.');
          }
        }} /> :
      <div className="desk-list">
        <div className="staff-filters">
        <Field id="submission-search" label="Find by reference, name or email" type="search"
          value={filter} onChange={event => setFilter(event.target.value)} />
        <label className="field">Submission status
          <select value={status} onChange={event=>setStatus(event.target.value)}>
            <option value="">All statuses</option>
            {[...new Set(dashboard.applications.map(item=>item.status))].sort().map(key=>
              <option key={key} value={key}>{key[0].toUpperCase()+key.slice(1)}</option>)}
          </select>
        </label></div>
        {submissions.length === 0 && <p>{search || status ? 'No matching submissions.' : 'No artist submissions yet.'}</p>}
        {submissions.map((item) => <article key={item.id} className="desk-row submission-row">
          <span className="submission-portrait" aria-hidden="true">
            {item.name.slice(0, 1)}
            {item.portrait_id && <img key={item.portrait_id} src={'/api/review/assets/' + item.portrait_id}
              loading="lazy" alt="" onError={event => { event.currentTarget.hidden = true; }} />}
          </span>
          <div><h3>{item.name}</h3><p>{item.email} · {item.work_count} works · {sellerStatus(item)}</p>
            <p className="field-hint">{item.campaign === 'artist-pilot' && <strong>Sandbox · </strong>}{item.reference} · Last updated {dateText(item.updated_at)}</p></div>
          <button className="button secondary" type="button" onClick={() => open(item.id)} disabled={loading}
            aria-label={'Open ' + item.name}>Open</button>
        </article>)}
      </div>)}
    {section === 'callbacks' && <div className="staff-columns">
      {dashboard.callbacks.length === 0 && <p>No call requests yet.</p>}
      {dashboard.callbacks.map((record) => <CallbackCard key={record.id} record={record} refresh={refresh} />)}
    </div>}
    {section === 'editorial' && dashboard.editorialEnabled && <EditorialDesk refreshKey={revision} />}
    {section === 'analytics' && <Analytics refreshKey={revision} />}
    {section === 'patrons' && dashboard.patronsEnabled && <PatronDesk refreshKey={revision} />}
    {section === 'mail' && <div className="desk-list">
      <p>{pilotOnly ? 'The test sender runs on the rehearsal Mac. A sent status means the mail server accepted the message.' : 'The queue retries temporary failures. Review failed messages before retrying.'}</p>
      <button className="button secondary left" type="button" onClick={() => refresh().catch(setError)}>Refresh queue</button>
      {messages.length === 0 && <p>No messages yet.</p>}
      {messages.map((item) => <article className="desk-row" key={item.id}>
        <div><h3>{({
          resume: 'Private link', receipt: 'Submission receipt', changes: 'Correction request', curator_review: 'Curator review alert',
          publication: 'Publication notice', accepted: 'Artist approval', agreement: 'Seller agreement',
          order_sale: 'Artwork sale', order_receipt: 'Buyer receipt', ready: 'Payouts ready', delisting: 'Delisting request', delisted: 'Work delisted', sale: 'Sale notice',
        })[item.kind] || 'Email'}</h3>
          <p>{pilotOnly && item.app_id && <>{item.app_id.slice(0,8).toUpperCase()} · </>}{item.state} · {item.attempts} attempt{item.attempts === 1 ? '' : 's'} · {dateText(item.created_at)}</p>
          {item.last_error && <p>{item.last_error}</p>}</div>
        {item.state === 'failed' && <button className="button secondary" type="button" onClick={() => retry(item.id)}>Retry</button>}
      </article>)}
    </div>}
  </Panel>;
}
