import React, { useEffect, useRef, useState } from 'react';
import { request } from './api.mjs';
import { Check, dateText, ErrorBox, statuses } from './ui.jsx';
import { AGREEMENT, NOTICE_DAYS, SELLER_VERSION } from '../shared/seller.mjs';
import { cents } from '../shared/intake.mjs';
import './seller.css';

const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dollars = value => Number.isInteger(value) ? formatter.format(value / 100) : 'Pending';
const image = work => work.images[0] && <img src={'/api/application/assets/' + work.images[0].id}
  width="76" height="76" alt={work.images[0].alt || work.title} loading="lazy" />;

export function sellerStatus(item) {
  if (item.status === 'submitted' && (item.seller?.acceptedAt || item.accepted_at)) {
    return item.seller?.agreedAt || item.agreed_at ? 'Approved · Payout setup' : 'Approved · Seller agreement';
  }
  return statuses[item.status];
}

function SellerAgreement({ application, send, busy }) {
  const [checked, setChecked] = useState([]);
  const works = application.draft.works.filter(w => w.availability === 'available');
  const approval = application.seller;
  if (approval.agreement) return <details className="details-block">
    <summary>Seller agreement · {dateText(approval.agreedAt)}</summary>
    <div className="stack compact">
      {approval.agreement.terms.map(term => <p key={term}>{term}</p>)}
      <ul>{approval.agreement.works.map(work => <li key={work.id}>{work.title} · {dollars(work.amount)}</li>)}</ul>
      <p className="field-hint">Accepted by {approval.agreement.email} · {approval.agreement.version}</p>
    </div>
  </details>;
  return <section aria-labelledby="agreement-heading" className="review-block stack">
    <div><h2 id="agreement-heading">Seller agreement</h2>
      <p className="field-hint">Test version · Review each work before we list it.</p></div>
    <div className="stack compact">{AGREEMENT.map(term => <p key={term}>{term}</p>)}</div>
    <form onSubmit={event => {
      event.preventDefault();
      send('agree', { version: SELLER_VERSION, works: checked });
    }}>
      <fieldset disabled={busy}>
        <legend>Approved works</legend>
        {works.map(work => <div key={work.id} className="seller-item">
          {image(work)}
          <div>
            <strong>{work.title}</strong> · {dollars(cents(work.price))}
            <p className="field-hint">{work.seller === 'artist' ? 'Sold by you' : work.galleryName}</p>
            <Check id={'agree-' + work.id} label={'I accept the seller agreement for ' + work.title + '.'}
              checked={checked.includes(work.id)} required
              change={on => setChecked(old => on ? [...old, work.id] : old.filter(id => id !== work.id))} />
          </div>
        </div>)}
        <button className="button" disabled={busy}>Accept seller agreement</button>
      </fieldset>
    </form>
  </section>;
}

function PayoutSetup({ stripe, busy, send }) {
  const retry = new URLSearchParams(window.location.search).get('stripe') === 'retry';
  return <section className="review-block stack compact" aria-labelledby="setup-heading">
    <h2 id="setup-heading">Set up Stripe payouts</h2>
    <p>Connect a Stripe sandbox account to publish your work. Use test details only. No real payments or transfers will occur.</p>
    {retry && <p className="notice">Your setup link expired. Continue with Stripe to get a fresh link.</p>}
    {stripe?.state === 'unavailable' && <p className="problem">We couldn’t check Stripe. Your agreement is saved. Try checking again in a moment.</p>}
    {stripe?.state === 'needs_information' && <p role="status" className="notice">
      {stripe.mode === 'test' || stripe.detailsSubmitted ? 'Stripe is reviewing your details. Check again shortly.' : 'Continue with Stripe to finish entering your information.'}
    </p>}
    {!stripe?.mode && <p className="field-hint">Choose one setup method for this artist. Use the supplied test details to skip data entry, or enter test details on Stripe.</p>}
    <div className="actions">
      {!stripe?.mode && <button className="button" type="button" disabled={busy} onClick={() => send('onboard', {mode:'test'})}>Use Stripe test details</button>}
      {stripe?.mode !== 'test' && <button className="button secondary" type="button" disabled={busy} onClick={() => send('onboard', {mode:'hosted'})}>
        {stripe?.mode === 'hosted' ? 'Continue with Stripe' : 'Set up with Stripe'}</button>}
      <button className="text-button" type="button" disabled={busy} onClick={() => send('status')}>Check payout status</button>
    </div>
  </section>;
}

function Inventory({ application, send, busy }) {
  const [pending, setPending] = useState(null);
  const { draft, publishedWorks, seller } = application;
  const sold = new Set([...seller.orders.filter(o => o.state === 'paid'), ...seller.directSales].map(o => o.work_id));
  const reserved = new Set(seller.orders.filter(o => o.state === 'reserved').map(o => o.work_id));
  const previous = seller.delistings.filter(d => d.removed_at && !sold.has(d.work_id) && !draft.works.some(w => w.id === d.work_id));
  return <section className="review-block" aria-labelledby="works-heading">
    <div className="seller-heading">
      <h2 id="works-heading">Your artwork</h2>
      {application.catalogUrl && <a className="quiet-link" href={application.catalogUrl}>View your public gallery</a>}
    </div>
    {!draft.works.length && <p>Add a work to see it here.</p>}
    {draft.works.map(work => {
      const listed = publishedWorks.find(item => item.id === work.id);
      const notice = seller.delistings.find(d => d.work_id === work.id);
      const isSold = work.availability === 'sold' || sold.has(work.id);
      const name = work.title || 'Untitled work';
      const state = isSold ? 'Sold' : notice?.removed_at ? 'Delisted' : reserved.has(work.id) ? 'Reserved' :
        listed ? 'Listed' : application.status === 'submitted' ? (seller.acceptedAt ? 'Approved' : 'In review') : 'Draft';
      return <article className="seller-item" key={work.id}>
        {image(work)}
        <div>
          <h3>{listed && !isSold ? <a href={listed.catalogUrl}>{name}</a> : name}</h3>
          <p>{dollars(cents(work.price))} · {state}</p>
          {notice && !isSold && <p className="field-hint">Requested {dateText(notice.requested_at)} · {notice.removed_at ?
            'Removed ' + dateText(notice.removed_at) : 'Listed through ' + dateText(notice.due_at)} Mountain Time</p>}
          {listed && !notice && !isSold && (pending === work.id ? <div className="stack compact">
            <p>Keep “{name}” listed for {NOTICE_DAYS} days from today. The 20% commission applies throughout the notice period. Report a sale immediately.</p>
            <div className="actions">
              <button type="button" className="button secondary" disabled={busy} onClick={() => send('delist', { workId: work.id })}>Confirm delisting request</button>
              <button type="button" className="text-button" disabled={busy} onClick={() => setPending(null)}>Cancel</button>
            </div>
          </div> : <button type="button" className="text-button" disabled={busy}
            aria-label={'Request delisting for ' + name} onClick={() => setPending(work.id)}>Request delisting</button>)}
        </div>
      </article>;
    })}
    {previous.map(d => <p key={d.work_id}>{d.title} · Delisted {dateText(d.removed_at)}</p>)}
  </section>;
}

function Sales({ seller, stripe, busy, send }) {
  const orders = seller.orders.filter(o => o.state === 'paid');
  return <section className="review-block stack compact" aria-labelledby="sales-heading">
    <div className="seller-heading">
      <h2 id="sales-heading">Sales and payouts</h2>
      {seller.agreedAt && <button type="button" disabled={busy} className="text-button" onClick={() => send('status')}>Refresh Stripe balances</button>}
    </div>
    <p className="field-hint">Sandbox · US dollars. Stripe balances show test funds in the connected account. A bank payout is a separate step.</p>
    {stripe && <dl className="seller-balances">
      <div><dt>Available</dt><dd>{dollars(stripe.available)}</dd></div>
      <div><dt>Pending</dt><dd>{dollars(stripe.pending)}</dd></div>
      <div><dt>Payouts</dt><dd>{stripe.state === 'unavailable' ? 'Unavailable' : stripe.payoutsEnabled ? 'Enabled' : 'Pending'}</dd></div>
    </dl>}
    {!orders.length && !seller.directSales.length && <p>No sales yet.</p>}
    {orders.map(item => {
      const order = stripe?.orders?.find(o => o.id === item.id);
      return <article key={item.id}>
        <h3>{item.title} · Stripe sandbox</h3>
        <p className="field-hint">{item.id.slice(0,8).toUpperCase()} · {order?.verified ? 'Verified with Stripe' : 'Transfer verification pending'}</p>
        <dl className="summary-list">
          <dt>Sale price</dt><dd>{dollars(item.amount)}</dd>
          <dt>Commission</dt><dd>{dollars(item.fee)}</dd>
          <dt>Artist share</dt><dd>{dollars(item.amount - item.fee)}</dd>
          <dt>Artist credit</dt><dd>{dollars(order?.transferred)}{order?.verified && ' · ' + order.availability}</dd>
          <dt>Processing fee</dt><dd>{dollars(order?.processingFee)}</dd>
          <dt>ArtSouthwest net</dt><dd>{dollars(order?.platformNet)}</dd>
        </dl>
      </article>;
    })}
    {seller.directSales.map(item => <article key={item.work_id}>
      <h3>{item.title} · Off-site sale</h3>
      <p>{dollars(item.amount)} sold · {dollars(item.fee)} commission · {dateText(item.reported_at)}</p>
      <p className="field-hint">Reported for manual reconciliation. Stripe has not collected this commission.</p>
    </article>)}
  </section>;
}

export function SellerDashboard({ application, update, busy, setBusy }) {
  const { seller, status } = application;
  const [error, setError] = useState(null);
  const [message, setMessage] = useState('');
  const stripe = application.stripe;
  const checks = useRef(0);
  async function send(action, details = {}) {
    setBusy(true);
    setError(null);
    setMessage('Saving…');
    try {
      const result = await request('/application/seller', 'POST', { revision: application.revision, action, ...details }, application.id);
      if (result.url) {
        window.location.assign(result.url);
        return;
      }
      update(result);
      setMessage(result.status === 'published' && status !== 'published' ? 'Your test gallery is published.' :
        action === 'agree' ? 'Agreement saved. Complete your payout setup.' :
          action === 'delist' ? 'Your 90-day notice has started.' : 'Payout status updated.');
    } catch (failure) {
      setError(failure);
      setMessage('');
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (seller.agreedAt && !stripe) send('status');
  }, [seller.agreedAt, application.revision]);
  useEffect(() => {
    if (busy || error || status !== 'submitted' || stripe?.state !== 'needs_information' ||
        (stripe.mode === 'hosted' && !stripe.detailsSubmitted) || checks.current >= 16) return;
    const timer = setTimeout(() => { checks.current++; send('status'); }, 8000);
    return () => clearTimeout(timer);
  }, [stripe, busy, error, status]);
  return <div className="seller-dashboard stack">
    <div className="seller-heading">
      <p className="seller-label">Artist dashboard · Sandbox</p>
      <button type="button" className="text-button" disabled={busy} onClick={() => window.location.reload()}>Refresh dashboard</button>
    </div>
    <div role="status" aria-live="polite">{message}</div>
    {error && <ErrorBox error={error} />}
    {seller.acceptedAt && <SellerAgreement application={application} send={send} busy={busy} />}
    {seller.agreedAt && status === 'submitted' && <PayoutSetup stripe={stripe} busy={busy} send={send} />}
    <Inventory application={application} send={send} busy={busy} />
    {(seller.agreedAt || seller.orders.length > 0 || seller.directSales.length > 0) && <Sales seller={seller} stripe={stripe} busy={busy} send={send} />}
  </div>;
}
