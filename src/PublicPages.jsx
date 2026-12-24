import React, { useEffect, useState } from 'react';
import { PHOTO_GUIDE } from '../shared/intake.mjs';
import { request } from './api.mjs';
import { campaign, route, Panel, Field, Check, ErrorBox, Wordmark } from './ui.jsx';

export function Landing() {
  const saved = new URLSearchParams(window.location.search).get('saved') === '1';
  useEffect(() => {
    let session = window.crypto.randomUUID();
    try {
      const storageKey = 'asw-landing-' + campaign();
      session = sessionStorage.getItem(storageKey) || session;
      sessionStorage.setItem(storageKey, session);
    } catch { /* The invitation still works without browser storage. */ }
    request('/visit', 'POST', { campaign: campaign(), session }).catch(() => {});
  }, []);
  return (
    <section className="shell invitation" aria-labelledby="invitation-title">
      <div className="hero-copy">
        <p className="invitation-brand"><Wordmark /></p>
        <h1 id="invitation-title">We’d like to feature your work in our first edition.</h1>
        <p>ArtSouthwest pairs a curated art catalog with an insider’s guide to Taos and Santa Fe. Collectors and tourists can discover your work and plan a visit to a gallery or studio.</p>
        <p>Our team reviews every submission and selects the artists and works for each edition.</p>
        <p className="offer"><strong>It’s free to submit.</strong></p>
        {saved && <p role="status">Your draft is saved. Return in this browser to continue.</p>}
        <div className="actions">
          <a className="button" href={route('/apply')}>{saved ? 'Continue my submission' : 'Start my submission'}</a>
          <a className="button secondary" href={route('/apply?manage=1')}>Manage my submission</a>
          <a className="button secondary" href={route('/callback')}>Request a call</a>
        </div>
        <section className="invitation-prep" aria-labelledby="prep-title">
          <h2 id="prep-title">What to have ready</h2>
          <ul>
            <li><strong>Your profile.</strong> A short bio, a portrait and your city and state. We keep your submission email and phone private. You can also choose to publish studio or gallery visit details.</li>
            <li><strong>Three to five works for sale.</strong> For each, include a photo, title, description, medium, dimensions and retail price in US dollars. Tell us if a gallery handles the sale.</li>
            <li><strong>Artwork photos.</strong> Credit the photographer for each work, including yourself if you took the photo. Confirm you have permission to share the artwork and its photos on ArtSouthwest.</li>
          </ul>
          <p>{PHOTO_GUIDE}</p>
        </section>
      </div>
      <figure className="hero-image">
        <img src="/adobe-door.jpg" width="1536" height="1024" alt="An open blue door reveals an easel inside an adobe studio." fetchPriority="high" />
      </figure>
    </section>
  );
}

function RequestLink() {
  const [email, setEmail] = useState('');
  const [phase, setPhase] = useState('idle');
  const [error, setError] = useState(null);
  const sending = phase === 'busy';
  async function send(event) {
    event.preventDefault();
    if (sending) return;
    setPhase('busy');
    setError(null);
    try {
      await request('/start', 'POST', { email, mode: 'resume' });
      setPhase('sent');
    } catch (failure) {
      setPhase('idle');
      setError(failure);
    }
  }
  if (document.body.hasAttribute('data-email-unavailable')) {
    return <Panel illustrated title="Return to your submission" intro="Open the form in the browser you used to start your submission, or use the private link you saved.">
      <a className="button" href={route('/apply?manage=1')}>Manage my submission</a>
    </Panel>;
  }
  if (phase === 'sent') {
    return <Panel illustrated title="Check your email"
      intro="If you’ve verified this address for a submission, we’ll send a private link.">
      <p>The link works once and expires in 24 hours. Check your spam folder if it hasn’t arrived.</p>
      <button className="button secondary" type="button" onClick={() => setPhase('idle')}>Use a different address</button>
    </Panel>;
  }
  return <Panel illustrated title="Request a new link" intro="Enter the email address you verified for your submission.">
    <form className="stack" onSubmit={send}>
      <Field id="resume-email" label="Email address" type="email" autoComplete="email" required maxLength={254}
        disabled={sending} value={email} onChange={(event) => setEmail(event.target.value)} />
      <ErrorBox error={error} />
      <div className="actions">
        <button className="button" disabled={sending}>
          {sending ? 'Sending…' : 'Email me a private link'}
        </button>
      </div>
    </form>
  </Panel>;
}

export function Resume() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  async function redeem() {
    setBusy(true);
    setError(null);
    try {
      await request('/session/redeem', 'POST', { token });
      window.location.replace('/apply');
    } catch (failure) {
      setBusy(false);
      setError(failure);
    }
  }
  if (!token) return <RequestLink />;
  return <Panel illustrated title="Your ArtSouthwest submission" intro="Open your submission on this device to continue.">
    <ErrorBox error={error} />
    {/^[\w-]{43}$/.test(token) && error?.status !== 410 &&
      <button className="button" onClick={redeem} disabled={busy}>{busy ? 'Opening…' : 'Open my submission'}</button>}
    <p><a className="button secondary" href={route('/resume?recover=1')}>
      {document.body.hasAttribute('data-email-unavailable') ? 'Return in your original browser' : 'Request a new link'}</a></p>
  </Panel>;
}

export function Callback() {
  const [key] = useState(() => window.crypto.randomUUID());
  const [data, setData] = useState({ name: '', phone: '', bestTime: '', question: '', consent: false });
  const [phase, setPhase] = useState('idle');
  const [error, setError] = useState(null);
  const value = (name) => ({
    value: data[name], onChange: (event) => setData((current) => ({ ...current, [name]: event.target.value })),
  });
  async function send(event) {
    event.preventDefault();
    setPhase('busy');
    setError(null);
    try {
      await request('/callbacks', 'POST', { ...data, key, campaign: campaign() });
      setPhase('sent');
    } catch (failure) {
      setPhase('idle');
      setError(failure);
    }
  }
  if (phase === 'sent') return <Panel illustrated title="We received your request"
    intro="Thank you. We’ll call you at the number you shared.">
    <a className="button secondary" href={route('/')}>Back to the invitation</a>
  </Panel>;
  return <Panel illustrated title="Talk with us" intro="If you’d like to discuss the invitation, leave your number and we’ll call you.">
    <form className="stack" onSubmit={send}>
      <Field id="callback-name" label="Name" autoComplete="name" required maxLength={120} {...value('name')} />
      <Field id="callback-phone" label="Phone number" autoComplete="tel" type="tel" required maxLength={32}
        error={error?.fields?.phone} {...value('phone')} />
      <Field id="callback-time" label="Best time to call (optional)" maxLength={150} {...value('bestTime')} />
      <Field id="callback-question" label="What would you like to ask? (optional)" maxLength={600} {...value('question')} />
      <Check id="callback-consent" label="You may call me about this invitation." checked={data.consent}
        change={(consent) => setData((current) => ({ ...current, consent }))} required />
      <ErrorBox error={error} />
      <div className="actions">
        <button className="button" disabled={phase === 'busy'}>{phase === 'busy' ? 'Sending…' : 'Request a call'}</button>
        <a className="button secondary" href={route('/')}>Back to the invitation</a>
      </div>
    </form>
  </Panel>;
}

export function Privacy() {
  return <Panel narrow={false} title="Privacy">
    <div className="artist-columns prose">
      <div>
        <h2>How we use your information</h2>
        <p>We use your contact details to return a call, send private submission links and follow up on work you share. We keep private contact details, draft text, permission records and original uploads in the submission system. Only cleared profile and work details and approved image copies appear in the catalog.</p>
        <p>If you opt in, the public can see your studio address and hours, appointment contact or gallery details after approval. For appointment-only visits, enter a public contact and share your studio address privately when you confirm a visit.</p>
        <p>We count invitation visits and submissions to understand whether the form works. We do not use your call or submission to subscribe you to marketing email.</p>
      </div>
      <div>
        <h2>What you can change</h2>
        <p>Use a private submission link to return, report that a work sold, request a correction or withdraw. To ask about your information or request deletion, reply to a submission email or request a call.</p>
        <p>We review inactive drafts and withdrawn submissions for removal. Private backups rotate separately. We keep application and permission records while a feature remains under review or published.</p>
        <a className="button secondary" href="/callback">Request a call</a>
      </div>
    </div>
  </Panel>;
}
