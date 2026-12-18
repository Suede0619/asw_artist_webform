import React, { useEffect, useRef, useState } from 'react';
import { request } from './api.mjs';
import { Check, dateText, ErrorBox, Field, statuses } from './ui.jsx';
import { AGREEMENT, COMMISSION_MIN_CENTS, NOTICE_DAYS, OFFSITE_MAX_CENTS, OFFSITE_MIN_CENTS, SELLER_VERSION } from '../shared/seller.mjs';
import { cents, COMMISSION } from '../shared/intake.mjs';
import './seller.css';

const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dollars = value => Number.isInteger(value) ? formatter.format(value / 100) : 'Pending';
const image = work => work.images?.[0] && <img src={'/api/application/assets/' + work.images[0].id}
  width="76" height="76" alt={work.images[0].alt || work.title} loading="lazy" />;

export function sellerStatus(item) {
  if (item.seller?.needsRenewal) return 'Updated seller agreement needed';
  if (item.status === 'submitted' && (item.seller?.acceptedAt || item.accepted_at)) {
    return item.seller?.agreedAt || item.agreed_at ? 'Approved · Payout setup' : 'Approved · Seller agreement';
  }
  return statuses[item.status];
}

function SaleForm({ work, seller, send, busy, close }) {
  const [key] = useState(() => crypto.randomUUID());
  const [price, setPrice] = useState('');
  const amount = cents(price);
  const valid = amount >= OFFSITE_MIN_CENTS && amount <= OFFSITE_MAX_CENTS;
  const fee = valid ? Math.round(amount * COMMISSION / 100) : null;
  const carried = seller.directSales.filter(s => s.commission_status === 'below_minimum').reduce((sum, s) => sum + s.fee, 0);
  const total = fee + carried;
  const collect = valid && total >= COMMISSION_MIN_CENTS;
  return <form className="listing-action stack compact" onSubmit={event => {
    event.preventDefault();
    if (valid && !busy) send('sold', { workId: work.id, salePrice: price, key });
  }}>
    <p>Report a direct or gallery sale for <strong>{work.title}</strong>. This removes the listing immediately. You’ll still owe the commission if you cancel payment.</p>
    <Field id={'sale-price-' + work.id} label="Final artwork price (USD)" hint="Exclude tax and shipping. Use the price before any gallery fees."
      inputMode="decimal" required maxLength={20} value={price} disabled={busy} onChange={event => setPrice(event.target.value)}
      error={price && !valid ? 'Enter ' + dollars(OFFSITE_MIN_CENTS) + ' to ' + dollars(OFFSITE_MAX_CENTS) + ' with up to two decimal places.' : ''} />
    <div aria-live="polite">
      <p>ArtSouthwest commission ({COMMISSION}%) · <strong>{valid ? dollars(fee) : '—'}</strong></p>
      {carried > 0 && <p>Unpaid commissions from earlier sales · {dollars(carried)}</p>}
      {valid && !collect && <p className="field-hint">We’ll keep {dollars(total)} on your balance until commissions reach Stripe’s {dollars(COMMISSION_MIN_CENTS)} minimum.</p>}
    </div>
    <div className="actions">
      <button className="button" disabled={busy || !valid}>{collect ? 'Report sale and pay ' + dollars(total) : 'Report sale'}</button>
      <button type="button" className="button secondary" disabled={busy} onClick={close}>Cancel</button>
    </div>
  </form>;
}

function ListingActions({ work, seller, send, busy }) {
  const [choice, setChoice] = useState('');
  const notice = seller.delistings.find(d => d.work_id === work.id);
  const reserved = seller.orders.some(o => o.work_id === work.id && o.state === 'reserved');
  if (reserved) return <p className="field-hint">A buyer is checking out. Refresh your dashboard when the reservation ends.</p>;
  const option = (value, label) => <button type="button" className="button secondary" disabled={busy}
    aria-expanded={choice === value} aria-label={label + ' · ' + work.title}
    onClick={() => setChoice(choice === value ? '' : value)}>{label}</button>;
  return <div className="listing-options">
    {notice && <p className="field-hint">Request received {dateText(notice.requested_at)}. The listing and {COMMISSION}% commission continue until {dateText(notice.due_at)} Mountain Time.</p>}
    <div className="actions">
      {option('sold', 'Delist / Sold')}
      {!notice && option('unsold', 'Delist / Not sold')}
    </div>
    {choice === 'sold' && <SaleForm work={work} seller={seller} send={send} busy={busy} close={() => setChoice('')} />}
    {choice === 'unsold' && !notice && <div className="listing-action stack compact">
      <p>The {NOTICE_DAYS}-day waiting period starts when ArtSouthwest receives your request. “{work.title}” stays listed and the {COMMISSION}% commission remains in effect during that time.</p>
      <div className="actions">
        <button type="button" className="button secondary" disabled={busy} onClick={() => send('delist', { workId: work.id })}>Confirm delisting request</button>
        <button type="button" className="button secondary" disabled={busy} onClick={() => setChoice('')}>Cancel</button>
      </div>
    </div>}
  </div>;
}

export function soldWorks(seller) {
  return new Set([...seller.orders.filter(o => o.state === 'paid'), ...seller.directSales].map(o => o.work_id));
}

function SellerAgreement({ application, send, busy }) {
  const [checked, setChecked] = useState([]);
  const approval = application.seller;
  const sold = soldWorks(approval);
  const works = application.draft.works.filter(w => w.availability === 'available' && !sold.has(w.id) &&
    !approval.delistings.some(d => d.work_id === w.id && d.removed_at));
  if (approval.agreement) return <details className="details-block">
    <summary>Seller agreement · {dateText(approval.agreedAt)}</summary>
    <div className="stack compact">
      {approval.agreement.terms.map(term => <p key={term}>{term}</p>)}
      <ul>{approval.agreement.works.map(work => <li key={work.id}>{work.title} · {dollars(work.amount)}</li>)}</ul>
      <p className="field-hint">Accepted by {approval.agreement.email} · {approval.agreement.version}</p>
    </div>
  </details>;
  if (!works.length) return null;
  return <section aria-labelledby="agreement-heading" className="artist-columns">
    <div className="review-block stack">
      <div><h2 id="agreement-heading">Seller agreement</h2>
        <p className="field-hint">{approval.needsRenewal ? 'We’ve updated the commission, tax and processing fee terms. Review them for each work.' : 'Test version · Review each work before we list it.'}</p></div>
      <div className="stack compact">{AGREEMENT.map(term => <p key={term}>{term}</p>)}</div>
    </div>
    <div className="review-block stack">
      <fieldset disabled={busy}>
        <legend>Approved works</legend>
        {works.map(work => {
          const listed = application.publishedWorks.find(w => w.id === work.id);
          return <div key={work.id} className="seller-item">
            {image(work)}
            <div>
              <strong>{work.title}</strong> · {dollars(cents(work.price))}
              <p className="field-hint">{work.seller === 'artist' ? 'Sold by you' : 'Sold through ' + work.galleryName}</p>
              <Check form="accept-terms" id={'agree-' + work.id} label={'I accept the seller agreement for ' + work.title + '.'}
                checked={checked.includes(work.id)} required
                change={on => setChecked(old => on ? [...old, work.id] : old.filter(id => id !== work.id))} />
            </div>
            {listed && <ListingActions work={listed} seller={approval} send={send} busy={busy} />}
          </div>;
        })}
      </fieldset>
      <form id="accept-terms" onSubmit={event => {
        event.preventDefault();
        send('agree', { version: SELLER_VERSION, works: works.filter(work => checked.includes(work.id)).map(work => work.id) });
      }}>
        <button className="button" disabled={busy}>Accept seller agreement</button>
      </form>
    </div>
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
      <button className="button secondary" type="button" disabled={busy} onClick={() => send('status')}>Check payout status</button>
    </div>
  </section>;
}

function Inventory({ application, send, busy }) {
  const { draft, publishedWorks, seller } = application;
  const sold = soldWorks(seller);
  const reserved = new Set(seller.orders.filter(o => o.state === 'reserved').map(o => o.work_id));
  // A revision may omit a work that's still public. Keep its delisting controls available.
  const works = [...draft.works, ...publishedWorks.filter(w => !draft.works.some(d => d.id === w.id))];
  const previous = seller.delistings.filter(d => d.removed_at && !sold.has(d.work_id) && !draft.works.some(w => w.id === d.work_id));
  return <section className="review-block" aria-labelledby="works-heading">
    <div className="seller-heading">
      <h2 id="works-heading">Your artwork</h2>
      {application.catalogUrl && <a className="button secondary left" href={application.catalogUrl}>View your public gallery</a>}
    </div>
    {!works.length && <p>Add a work to see it here.</p>}
    {works.map(work => {
      const listed = publishedWorks.find(item => item.id === work.id);
      const notice = seller.delistings.find(d => d.work_id === work.id);
      const isSold = (!listed && work.availability === 'sold') || sold.has(work.id);
      const name = listed?.title || work.title || 'Untitled work';
      const state = isSold ? 'Sold' : notice?.removed_at ? 'Delisted' : reserved.has(work.id) ? 'Reserved' :
        listed ? 'Listed' : application.status === 'submitted' ? (seller.acceptedAt ? 'Approved' : 'In review') : 'Draft';
      return <article className="seller-item" key={work.id}>
        {image(work)}
        <div>
          <h3>{listed && !isSold ? <a href={listed.catalogUrl}>{name}</a> : name}</h3>
          <p>{dollars(listed?.amount ?? cents(work.price || ''))} · {state}</p>
          {notice?.removed_at && !isSold && <p className="field-hint">Removed {dateText(notice.removed_at)} Mountain Time</p>}
        </div>
        {listed && !isSold && !notice?.removed_at && <ListingActions work={listed} seller={seller} send={send} busy={busy} />}
      </article>;
    })}
    {previous.map(d => <p key={d.work_id}>{d.title} · Delisted {dateText(d.removed_at)}</p>)}
  </section>;
}

function SaleTransaction({ channel, status, title, children }) {
  return <article className="sale-transaction">
    <div className="sale-meta">
      <span className="seller-label">{channel}</span>
      <span className="field-hint">{status}</span>
    </div>
    <h3>{title}</h3>
    {children}
  </article>;
}

function Commissions({ sales, busy, send }) {
  const groups = new Map();
  for (const sale of sales) {
    const key = sale.commission_group || (sale.fee < COMMISSION_MIN_CENTS ? 'small' : sale.work_id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(sale);
  }
  return [...groups].map(([key, items]) => {
    const first = items[0];
    const total = first.commission_total ?? first.fee;
    const paid = first.commission_status === 'paid';
    return <div key={key} className="commission-group stack compact">
      {items.map(sale => <SaleTransaction key={sale.work_id} channel="Off-site sale"
        title={sale.title} status={paid ? 'Commission paid' : 'Commission due'}>
        <p className="field-hint">Reported {dateText(sale.reported_at)} Mountain Time</p>
        <dl className="summary-list">
          <dt>Artwork price</dt><dd>{dollars(sale.amount)}</dd>
          <dt>Commission ({COMMISSION}%)</dt><dd>{dollars(sale.fee)}</dd>
        </dl>
      </SaleTransaction>)}
      {items.length > 1 && <p className="field-hint">Combined commission for the {items.length} sales above</p>}
      {paid ? <p>Paid {dollars(total)} through Stripe · {dateText(first.paid_at)} Mountain Time</p> :
        first.commission_status === 'below_minimum' ?
          <p>{dollars(total)} outstanding. We’ll combine this with your next commission payment once the balance reaches Stripe’s {dollars(COMMISSION_MIN_CENTS)} minimum. If this was your last sale, use Request a correction to contact our team.</p> :
          <button type="button" className="button left" disabled={busy} onClick={() => send('commission', { workId: first.work_id })}>
            Pay {dollars(total)} with Stripe
          </button>}
    </div>;
  });
}

function Sales({ seller, stripe, busy, send }) {
  const orders = seller.orders.filter(o => o.state === 'paid');
  return <section className="review-block stack compact" aria-labelledby="sales-heading">
    <div className="seller-heading">
      <h2 id="sales-heading">Sales and payouts</h2>
      {(seller.agreedAt || seller.directSales.length > 0) && <button type="button" disabled={busy} className="button secondary" onClick={() => send('status')}>Refresh Stripe balances</button>}
    </div>
    <p className="field-hint">Sandbox · US dollars. Stripe balances show test funds in the connected account. A bank payout is a separate step.</p>
    {stripe && <dl className="seller-balances">
      <div><dt>Available</dt><dd>{dollars(stripe.available)}</dd></div>
      <div><dt>Pending</dt><dd>{dollars(stripe.pending)}</dd></div>
      <div><dt>Payouts</dt><dd>{stripe.state === 'unavailable' ? 'Unavailable' : stripe.payoutsEnabled ? 'Enabled' : 'Pending'}</dd></div>
    </dl>}
    {!orders.length && !seller.directSales.length && <p>No sales yet.</p>}
    <Commissions sales={seller.directSales} busy={busy} send={send} />
    {orders.map(item => {
      const order = stripe?.orders?.find(o => o.id === item.id);
      const tax = order?.tax ?? item.tax;
      return <SaleTransaction key={item.id} channel="Website sale" title={item.title}
        status={order?.verified ? 'Verified with Stripe' : 'Transfer verification pending'}>
        <p className="field-hint">Stripe sandbox · Order {item.id.slice(0,8).toUpperCase()}</p>
        <dl className="summary-list">
          <dt>Artwork price</dt><dd>{dollars(item.amount)}</dd>
          <dt>Tax collected</dt><dd>{dollars(tax)}</dd>
          <dt>Buyer total</dt><dd>{dollars(order?.total ?? (Number.isInteger(tax) ? item.amount + tax : null))}</dd>
          <dt>Commission ({COMMISSION}%)</dt><dd>{dollars(item.fee)}</dd>
          <dt>Artist share ({100 - COMMISSION}%)</dt><dd>{dollars(item.amount - item.fee)}</dd>
          <dt>Processing fee</dt><dd>{dollars(order?.processingFee)}</dd>
          <dt>Artist credit</dt><dd>{dollars(order?.transferred)}{order?.verified && ' · ' + order.availability}</dd>
          <dt>ArtSouthwest net</dt><dd>{dollars(order?.platformNet)}</dd>
        </dl>
        {tax > 0 && <p className="field-hint">Your credit includes {dollars(tax)} in tax. You’re responsible for remitting it.</p>}
      </SaleTransaction>;
    })}
  </section>;
}

export function SellerDashboard({ application, update, busy, setBusy, updates }) {
  const { seller, status } = application;
  const reviewing = seller.acceptedAt && !seller.agreedAt;
  const [error, setError] = useState(null);
  const [message, setMessage] = useState('');
  const stripe = application.stripe;
  const checks = useRef(0);
  async function send(action, details = {}) {
    setBusy(true);
    setError(null);
    setMessage(action === 'status' ? 'Checking Stripe…' : 'Saving…');
    try {
      const result = await request('/application/seller', 'POST', { revision: application.revision, action, ...details }, application.id);
      if (result.url) {
        window.location.assign(result.url);
        return;
      }
      update({ stripe, ...result });
      const location = new URL(window.location.href);
      const returning = location.searchParams.get('commission');
      if (returning && action === 'status') {
        location.searchParams.delete('commission');
        window.history.replaceState(null, '', location);
        document.getElementById('sales-heading')?.scrollIntoView();
      }
      if (result.commissionUnavailable) setError('Sale recorded. We couldn’t open Stripe. Resume your payment under Sales and payouts.');
      const messages = {
        agree: result.status === 'published' ? 'Updated agreement saved.' : 'Agreement saved. Complete your payout setup.',
        delist: 'We received your request. The ' + NOTICE_DAYS + '-day waiting period has started.',
        sold: 'Sale recorded and listing removed. See Sales and payouts for your commission balance.',
        commission: 'Commission balance updated.',
        status: returning === 'canceled' ? 'You canceled checkout. Your sale stays recorded. Check Sales and payouts for any balance due.' :
          returning ? 'See Sales and payouts for your commission payment status.' : 'Stripe status updated.',
      };
      setMessage(result.status === 'published' && status !== 'published' ? 'Your test gallery is published.' :
        result.commissionUnavailable ? '' : messages[action] || 'Payout status updated.');
    } catch (failure) {
      setError(failure);
      setMessage('');
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!stripe && (seller.agreedAt || seller.directSales.some(s => s.commission_status === 'due'))) send('status');
  }, [seller.agreedAt, application.revision]);
  useEffect(() => {
    if (busy || error || status !== 'submitted' || stripe?.state !== 'needs_information' ||
        (stripe.mode === 'hosted' && !stripe.detailsSubmitted) || checks.current >= 16) return;
    const timer = setTimeout(() => { checks.current++; send('status'); }, 8000);
    return () => clearTimeout(timer);
  }, [stripe, busy, error, status]);
  const sales = (seller.agreedAt || seller.orders.length > 0 || seller.directSales.length > 0) &&
    <Sales seller={seller} stripe={stripe} busy={busy} send={send} />;
  const agreement = seller.acceptedAt && <SellerAgreement application={application} send={send} busy={busy} />;
  const setup = seller.agreedAt && status === 'submitted';
  const inventory = <div className="stack">
    <Inventory application={application} send={send} busy={busy} />
    {agreement}
    {sales && !setup && updates}
  </div>;
  return <div className="seller-dashboard stack">
    <div className="seller-heading">
      <p className="seller-label">Artist dashboard · Sandbox</p>
      <button type="button" className="button secondary" disabled={busy} onClick={() => window.location.reload()}>Refresh dashboard</button>
    </div>
    <div role="status" aria-live="polite">{message}</div>
    {error && <ErrorBox error={error} />}
    {reviewing && agreement}
    {setup ? <>
      <div className="artist-columns">
        <div className="stack">
          <PayoutSetup stripe={stripe} busy={busy} send={send} />
          {sales}
        </div>
        {inventory}
      </div>
      {updates}
    </> : reviewing && !sales ? updates :
      <div className="artist-columns">
        {reviewing ? updates : inventory}
        {sales || updates}
      </div>}
  </div>;
}
