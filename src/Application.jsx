import React, { useEffect, useState } from 'react';
import { checkDraft, COMMISSION, POLICY_VERSION, emptyWork, MAX_WORKS, MAX_WORK_IMAGES, MIN_WORKS, SUBMISSION_RECEIPT } from '../shared/intake.mjs';
import { NOTICE_DAYS } from '../shared/seller.mjs';
import { Analytics } from './Analytics.jsx';
import { request } from './api.mjs';
import { categoryNames } from '../shared/artwork-taxonomy.mjs';
import { PhotoCard, PhotoPicker } from './PhotoField.jsx';
import { SellerDashboard, sellerStatus } from './SellerDashboard.jsx';
import { useDraft } from './useDraft.mjs';
import { changeVisits, VisitFields, VisitSummary, WorkVisits, WorkVisitSummary } from './ArtistVisits.jsx';
import { ArtworkClassification } from './ArtworkClassification.jsx';
import { campaign, route, Check, ErrorBox, Field, Panel, Select, statuses, TextArea } from './ui.jsx';

const steps = [['profile', 'Artist profile'], ['works', 'Artwork'], ['review', 'Review']];
const editable = (status) => ['draft', 'changes_requested'].includes(status);

export function Application() {
  const manage = new URLSearchParams(window.location.search).get('manage') === '1';
  const [application, setApplication] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    const load = manage ? request('/application') : request('/application', 'POST', { campaign: campaign() });
    load.then(setApplication).catch(setError);
  }, [manage]);
  if (manage && error?.status === 401) return <Panel illustrated title="Return to your submission"
    intro="Open this page in the browser where you’re still signed in, or use your saved private link.">
    <div className="actions">
      {!document.body.hasAttribute('data-email-unavailable') &&
        <a className="button" href={route('/resume')}>Email me a new link</a>}
      <a className="button secondary" href={route('/')}>Back to the artist invitation</a>
    </div>
  </Panel>;
  if (error) return <Panel illustrated title="Open your submission">
    <ErrorBox error={error} />
    <a className="button" href={route(manage ? '/resume' : '/apply')}>{manage ? 'Recover my submission' : 'Try again'}</a>
  </Panel>;
  if (!application) return <Panel title="Your submission"><p role="status">Loading…</p></Panel>;
  if (manage && new URLSearchParams(window.location.search).get('section') === 'analytics') {
    return <Panel narrow={false} title="My analytics">
      <a className="quiet-link" href={route('/apply?manage=1')}>← Manage my submission</a>
      <Analytics applicationId={application.id} />
    </Panel>;
  }
  if (manage || !editable(application.status)) return <SubmissionStatus application={application} update={setApplication} />;
  return <EditApplication key={application.id} application={application} onSubmitted={setApplication} />;
}

function InputGroup({ fields, get }) {
  return <div className="field-grid">
    {fields.map(([key, label, options]) => <Field key={key} {...get(key)} label={label} {...options} />)}
  </div>;
}

function Profile({ profile, applicationId, account, change, issues, onBusy, busy }) {
  const get = (key) => ({
    id: 'profile.' + key, value: profile[key], error: issues['profile.' + key],
    onChange: (event) => change(key, event.target.value),
  });
  return <div className="artist-columns">
    <div className="stack">
      <InputGroup get={get} fields={[
        ['name', 'Artist name', { maxLength: 120, autoComplete: 'name', required: true }],
        ['phone', 'Phone number', { type: 'tel', maxLength: 32, autoComplete: 'tel', required: true }],
        ['city', 'City or town', { maxLength: 120, autoComplete: 'address-level2', required: true }],
        ['region', 'State or region', { maxLength: 100, autoComplete: 'address-level1', required: true }],
      ]} />
      <Field {...get('email')} label="Email address" readOnly={account} type="email" autoComplete="email" maxLength={254} required />
      <p className="field-hint">We keep your email and phone private. You can add a separate public inquiry link or appointment contact below.</p>
      <details className="details-block">
        <summary>Optional profile details</summary>
        <div className="stack">
          <InputGroup get={get} fields={[
            ['pronouns', 'Pronouns (optional)', { maxLength: 60 }],
            ['website', 'Artist website (optional)', { type: 'url', autoComplete: 'url', maxLength: 350, placeholder: 'https://' }],
            ['contactLink', 'Public inquiry link (optional)', { type: 'url', maxLength: 350, placeholder: 'https://' }],
          ]} />
          <TextArea {...get('studio')} label="Private studio notes for the curator (optional)" maxLength={500} rows={2}
            hint="These notes stay private. Use the visit options below for information you want to publish." />
        </div>
      </details>
    </div>
    <div className="stack">
      <TextArea {...get('bio')} label="Short artist bio" hint="A few sentences about your practice, materials and where you work."
        maxLength={1800} required />
      <fieldset className="media-section">
        <legend>Portrait</legend>
        {profile.portrait && <PhotoCard media={profile.portrait} title="Portrait" id="profile.portrait" issues={issues}
          onRemove={() => change('portrait', null)} />}
        <PhotoPicker id="profile.portrait" label={profile.portrait ? 'Replace portrait' : 'Upload a portrait'} role="portrait" applicationId={applicationId}
          onAdd={(photo) => change('portrait', photo)} onBusy={onBusy} disabled={busy}
          error={profile.portrait ? undefined : issues['profile.portrait']} />
      </fieldset>
    </div>
  </div>;
}

function WorkCard({ profile, work, works, applicationId, index, count, active, toggle, edit, remove, move, issues, onBusy, busy }) {
  const prefix = 'work.' + work.id + '.';
  const get = (key) => ({
    id: prefix + key, value: work[key], error: issues[prefix + key],
    onChange: (event) => edit(key, event.target.value),
  });
  const hasErrors = Object.keys(issues).some((key) => key.startsWith(prefix));
  return <article className={'work-card' + (hasErrors ? ' needs-attention' : '')} id={'work-' + work.id}>
    <h3><button className="work-toggle" type="button" aria-expanded={active} aria-controls={'fields-' + work.id}
      disabled={busy} onClick={toggle}>
      <span>{work.title || 'Work ' + (index + 1)}</span>
      <span className="field-hint">{hasErrors ? 'Needs attention' : active ? 'Hide details' : 'Edit details'}</span>
    </button></h3>
    {active && <div className="work-body stack" id={'fields-' + work.id}>
      <div className="artist-columns">
        <div className="stack">
          <Field {...get('title')} label="Title" hint="Use Untitled if the piece has no title." required maxLength={150} />
          <TextArea {...get('story')} label="About this work" maxLength={1500} required
            hint="Tell us what a viewer should know about the piece or how you made it." />
          <InputGroup get={get} fields={[
            ['medium', 'Medium or materials', { maxLength: 180, required: true }],
            ['year', 'Year (optional)', { maxLength: 30 }],
          ]} />
          <ArtworkClassification work={work} works={works} edit={edit} />
          <Select {...get('shape')} label="Work type" options={[['flat', 'Flat or two-dimensional'], ['three-dimensional', 'Three-dimensional']]} />
          <div className="field-grid dimensions">
            <Field {...get('height')} label="Height" inputMode="decimal" maxLength={20} required />
            <Field {...get('width')} label="Width" inputMode="decimal" maxLength={20} required />
            <Field {...get('depth')} label={work.shape === 'three-dimensional' ? 'Depth' : 'Depth (optional)'}
              inputMode="decimal" maxLength={20} required={work.shape === 'three-dimensional'} />
            <Select {...get('units')} label="Units" options={[['', 'Choose units'], ['in', 'Inches'], ['cm', 'Centimeters']]} required />
          </div>
          <div className="field-grid">
            <Field {...get('price')} label="Retail price (USD)" inputMode="decimal" maxLength={20} required />
            <Select {...get('availability')} label="Available for sale" required
              options={[['', 'Confirm availability'], ['available', 'Available now'], ['sold', 'Sold or unavailable']]} />
          </div>
          <Select {...get('seller')} label="Who handles the sale?" required
            options={[['', 'Choose a seller'], ['artist', 'I do'], ['gallery', 'A gallery represents this work']]} />
          {work.seller === 'gallery' && <InputGroup get={get} fields={[
            ['galleryName', 'Representing gallery', { maxLength: 150, required: true }],
            ['galleryContact', 'Gallery contact for review (optional)', { maxLength: 350 }],
          ]} />}
          <WorkVisits profile={profile} work={work} edit={edit} error={issues[prefix + 'viewAt']} />
          <details className="details-block">
            <summary>Edition, delivery and restrictions</summary>
            <div className="stack">
              <InputGroup get={get} fields={[
                ['edition', 'Edition or edition size (optional)', { maxLength: 150 }],
                ['location', 'Location of this work (optional)', { maxLength: 150 }],
              ]} />
              <TextArea {...get('delivery')} label="Framing, installation, pickup or shipping notes (optional)" rows={2} maxLength={500} />
              <TextArea {...get('restrictions')} label="Image or seller restrictions (optional)" rows={2} maxLength={500} />
            </div>
          </details>
        </div>
        <div className="stack">
          <section className="listing-terms" aria-labelledby={prefix + 'terms'}>
            <h4 id={prefix + 'terms'}>Listing terms for this work</h4>
            <p>ArtSouthwest earns a <strong>{COMMISSION}% commission</strong> if this work sells <strong>while listed</strong>. The same rate applies to sales on the site, through a gallery or directly from you, even if you find the buyer yourself. Gallery fees are separate.</p>
            <p>For sales on the site, you receive {100 - COMMISSION}% of the artwork price plus tax collected at checkout, less processing fees. You’re responsible for remitting the tax.</p>
            <p>For a direct or gallery sale, report the final artwork price and pay the {COMMISSION}% commission when you mark the work sold.</p>
            <p>Removing an unsold work takes <strong>{NOTICE_DAYS} days</strong> from the day ArtSouthwest receives your request. The work stays listed and the {COMMISSION}% commission remains in effect during that time.</p>
            <p>You’ll review the seller agreement separately before we list your work.</p>
            <Check id={prefix + 'commissionAckVersion'} label="I’ve read the commission and delisting terms for this work."
              checked={work.commissionAckVersion === POLICY_VERSION} error={issues[prefix + 'commissionAckVersion']}
              change={(value) => edit('commissionAckVersion', value ? POLICY_VERSION : '')} required />
          </section>
          <fieldset className="media-section">
            <legend>Work photos</legend>
            {work.images.map((photo, i) => <PhotoCard key={photo.id} media={photo} id={prefix + 'image.' + i} issues={issues}
              title={'Photo ' + (i + 1)}
              onChange={(updated) => edit('images', (images) => images.map((item) => item.id === photo.id ? updated : item))}
              onRemove={() => edit('images', (images) => images.filter((item) => item.id !== photo.id))} />)}
            {work.images.length < MAX_WORK_IMAGES && <PhotoPicker id={prefix + 'images'}
              label={work.images.length ? 'Upload another photo' : 'Upload a photo of this work'} role="work" applicationId={applicationId} onBusy={onBusy}
              onAdd={(photo) => edit('images', (images) => [...images, photo])} disabled={busy} error={issues[prefix + 'images']} />}
            <Check id={prefix + 'rights'} label="I can share this work and its photos for review."
              checked={work.rights} change={(value) => edit('rights', value)} error={issues[prefix + 'rights']} required />
          </fieldset>
          {work.images.length > 0 && <fieldset className="media-section">
            <legend>Artwork photo credits</legend>
            {work.images.map((photo,i) => {
              const id = prefix + 'image.' + i + '.credit';
              return <Field key={photo.id} id={id} label={'Photo ' + (i+1) + ' credit'} value={photo.credit}
                required maxLength={160} error={issues[id]} onChange={event => {
                  const credit = event.target.value;
                  edit('images', images => images.map(item => item.id === photo.id ? {...item,credit} : item));
                }} />;
            })}
          </fieldset>}
        </div>
      </div>
      <div className="work-controls">
        {index > 0 && <button className="button secondary" type="button" disabled={busy} onClick={() => move(-1)}>Move up</button>}
        {index < count - 1 && <button className="button secondary" type="button" disabled={busy} onClick={() => move(1)}>Move down</button>}
        <button className="button secondary remove" type="button" disabled={busy} onClick={remove}>Remove work</button>
      </div>
    </div>}
  </article>;
}

function ReviewSummary({ draft, issues, change, navigate }) {
  const permissions = draft.permissions;
  return <div className="artist-columns">
    <div className="stack">
      <p className="intro small">Check your contact details, artwork prices and gallery representation before submitting.</p>
      <div className="review-block">
        <h3>Artist profile</h3>
        <p><strong>{draft.profile.name}</strong><br />{draft.profile.city}, {draft.profile.region}</p>
        <p className="field-hint">Private contact: {draft.profile.email} · {draft.profile.phone}</p>
        <VisitSummary profile={draft.profile} />
        <button className="button secondary" type="button" onClick={() => navigate('profile')}>Edit artist profile</button>
      </div>
      <div className="review-block">
        <h3>Works you’re submitting</h3>
        <ul className="work-summary">{draft.works.map(work => <li key={work.id}>
          {work.images[0] && <img src={'/api/application/assets/' + work.images[0].id} alt="" width="60" height="60" />}
          <div>{work.title || 'Untitled work'} · ${work.price} USD
            <span className="field-hint">{work.medium} · {work.seller === 'gallery' ? work.galleryName : 'Sold by you'}</span>
            {draft.profile.visit?.consent && <WorkVisitSummary work={work} />}
            {categoryNames(work) && <span className="field-hint">Categories · {categoryNames(work)}</span>}
            {!!work.tags?.length && <span className="field-hint">Tags · {work.tags.join(', ')}</span>}
          </div>
        </li>)}</ul>
        <button className="button secondary" type="button" onClick={() => navigate('works')}>Edit artwork</button>
      </div>
    </div>
    <fieldset className="stack compact">
      <legend>Permissions</legend>
      <Check id="permissions.review" label="I have permission to submit these artworks and their photos."
        checked={permissions.review} change={(value) => change('review', value)} error={issues['permissions.review']} required />
      <Check id="permissions.publicUse"
        label="I give ArtSouthwest permission to publish my profile, artwork and artwork photos on its website, subject to the limits below."
        checked={permissions.publicUse} change={(value) => change('publicUse', value)}
        error={issues['permissions.publicUse']} required />
      <TextArea id="permissions.limitations" label="Permission limits or special instructions for artwork credits (optional)" rows={2}
        value={permissions.limitations} maxLength={800} onChange={(event) => change('limitations', event.target.value)} />
    </fieldset>
  </div>;
}

function EditApplication({ application, onSubmitted }) {
  const { draft, update, flush, discardLocally, saveState } = useDraft(application);
  const [issues, setIssues] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState(0);
  const [openWork, setOpenWork] = useState(draft.works[0]?.id || null);
  const stepIndex = steps.findIndex(([name]) => name === draft.step);
  const changeProfile = (key, value) => update((data) => ({ ...data, profile: { ...data.profile, [key]: value } }));
  const changePermission = (key, value) => update((data) => ({ ...data, permissions: { ...data.permissions, [key]: value } }));
  const changeWork = (id, key, value) => update((data) => ({
    ...data, works: data.works.map((work) => {
      if (work.id !== id) return work;
      const updated = { ...work, [key]: typeof value === 'function' ? value(work[key]) : value };
      if (['title', 'price', 'seller', 'galleryName'].includes(key)) updated.commissionAckVersion = '';
      return updated;
    }),
  }));
  const changeWorkList = (change) => update((data) => ({ ...data, works: change(data.works) }));

  const onBusy = (increment) => setUploads((value) => value + increment);
  function navigate(step) {
    update((data) => ({ ...data, step }));
    requestAnimationFrame(() => document.getElementById('step-heading')?.focus());
  }
  function showIssues(found) {
    setIssues(found);
    const first = Object.keys(found)[0];
    if (!first) return;
    if (first.startsWith('profile.')) navigate('profile');
    else if (first === 'works' || first.startsWith('work.')) {
      if (first.startsWith('work.')) setOpenWork(first.split('.')[1]);
      navigate('works');
    } else navigate('review');
    requestAnimationFrame(() => {
      const target = document.getElementById(first) || document.getElementById('step-errors');
      const group = target?.closest('details');
      if (group) group.open = true;
      target?.focus();
    });
  }
  async function advance() {
    if (busy || uploads) return;
    const found = checkDraft(draft, { checkEmail: draft.step === 'review' || Boolean(issues['profile.email']) });
    const subset = Object.fromEntries(Object.entries(found).filter(([key]) => draft.step === 'review' ||
      (draft.step === 'profile' ? key.startsWith('profile.') : key.startsWith('work.') || key === 'works')));
    if (Object.keys(subset).length) {
      showIssues(subset);
      return;
    }
    setIssues({});
    setError(null);
    if (draft.step !== 'review') {
      navigate(steps[stepIndex + 1][0]);
      return;
    }
    setBusy(true);
    try {
      const revision = await flush();
      const result = await request('/application/submit', 'POST', { revision }, application.id);
      onSubmitted(result);
      requestAnimationFrame(() => document.querySelector('h1')?.focus());
    } catch (failure) {
      if (failure.fields) showIssues(failure.fields);
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  function addWork() {
    const item = emptyWork(crypto.randomUUID());
    changeWorkList((works) => [...works, item]);
    setOpenWork(item.id);
    requestAnimationFrame(() => document.getElementById('work.' + item.id + '.title')?.focus());
  }
  function moveWork(index, direction) {
    changeWorkList((works) => {
      const ordered = [...works];
      [ordered[index], ordered[index + direction]] = [ordered[index + direction], ordered[index]];
      return ordered;
    });
  }
  async function exit() {
    setBusy(true);
    setError(null);
    try {
      await flush();
      window.location.assign(route('/?saved=1'));
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    setError(null);
    try {
      await flush();
      await request('/session/logout', 'POST');
      window.location.assign(route('/'));
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  async function manage() {
    setBusy(true);
    setError(null);
    try {
      await flush();
      window.location.assign(route('/apply?manage=1'));
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  return <section className="shell panel intake-layout">
    <h1 className="intake-title">Artist submission</h1>
    <aside className="steps-bar">
      <nav aria-label="Submission steps"><ol className="steps">
        {steps.map(([key, label], index) => <li key={key}>
          <button type="button" className="button secondary" aria-current={key === draft.step ? 'step' : undefined}
            disabled={uploads > 0 || busy || index > stepIndex}
            onClick={() => navigate(key)}>{label}</button>
        </li>)}
      </ol></nav>
      <div className="actions">
        <span className="save-note" role="status">{saveState.label}</span>
        <button type="button" className="button secondary left" disabled={busy || uploads > 0} onClick={exit}>Save and exit</button>
        <button type="button" className="button secondary left"
          disabled={busy || uploads > 0} onClick={manage}>Manage submission</button>
        {application.artistPilot && <button type="button" className="button secondary left" disabled={busy || uploads > 0}
          onClick={signOut}>Sign out</button>}
      </div>
    </aside>
    <div className="form-column" onBlur={() => flush().catch(() => {})}>
      {application.reviewNote && <p className="notice"><strong>Note from our editors</strong><br />{application.reviewNote}</p>}
      <h2 id="step-heading" tabIndex="-1">{steps[stepIndex][1]}</h2>
      {saveState.error && <div className="problem">
        <p>{saveState.error.message}</p>
        {saveState.error.status === 409 ? <button className="button secondary" type="button"
          onClick={() => { if (confirm('Discard the unsaved changes on this device and open the newer draft?')) {
            discardLocally();
            window.location.reload();
          } }}>
          Open saved draft</button> : <button className="button secondary" type="button" onClick={() => flush().catch(() => {})}>Retry save</button>}
        {saveState.error.status === 401 && application.canEmailLink &&
          <p><a href={route('/resume')} target="_blank" rel="noreferrer">Open a fresh link in another tab</a>, then retry here.</p>}
      </div>}
      <form noValidate onSubmit={(event) => { event.preventDefault(); advance(); }}>
        <fieldset className="main-fields" disabled={busy}>
          {draft.step === 'profile' && <Profile profile={draft.profile} applicationId={application.id} account={application.artistPilot}
            change={changeProfile} issues={issues} onBusy={onBusy} busy={uploads > 0} />}
          {draft.step === 'profile' && <VisitFields visit={draft.profile.visit} issues={issues}
            change={visit => update(data => changeVisits(data, visit))} />}
          {draft.step === 'works' && <div className="stack">
            <div className="artist-columns">
              <div>
                <p>Share three to five works available for sale, with a brief description of each.</p>
                <p className="field-hint">{draft.works.length} of {MAX_WORKS} work entries · {MIN_WORKS} required</p>
              </div>
              {!draft.works.length && <p className="field-hint">For each piece, have a photo and photographer credit ready, along with the medium, dimensions and retail price. You can save your progress and return later.</p>}
            </div>
            {draft.works.map((work, index) =>
              <WorkCard key={work.id} profile={draft.profile} work={work} works={draft.works} applicationId={application.id} index={index} count={draft.works.length} active={openWork === work.id}
                toggle={() => setOpenWork(openWork === work.id ? null : work.id)}
                edit={(key, value) => changeWork(work.id, key, value)} onBusy={onBusy} busy={uploads > 0}
                issues={issues} remove={() => changeWorkList((works) => works.filter((item) => item.id !== work.id))}
                move={(direction) => moveWork(index, direction)} />)}
            {draft.works.length < MAX_WORKS && <button className="button secondary left" type="button"
              onClick={addWork} disabled={uploads > 0}>Add a work</button>}
          </div>}
          {draft.step === 'review' && <ReviewSummary draft={draft} navigate={navigate}
            issues={issues} change={changePermission} />}
          <ErrorBox error={error} />
          <div className="actions next-actions">
            {stepIndex > 0 && <button type="button" className="button secondary" disabled={uploads > 0}
              onClick={() => navigate(steps[stepIndex - 1][0])}>Back</button>}
            <button type="submit" className="button" disabled={uploads > 0}>
              {busy ? 'Saving…' : draft.step === 'review' ? 'Submit my work' : 'Continue'}
            </button>
          </div>
          {Object.keys(issues).length > 0 && <p className="problem" id="step-errors" role="alert" tabIndex="-1">
            {issues.works || 'Check the highlighted fields before continuing.'}
          </p>}
        </fieldset>
      </form>
    </div>
  </section>;
}

function SubmissionStatus({ application, update }) {
  const [kind, setKind] = useState('');
  const [note, setNote] = useState('');
  const [workId, setWork] = useState('');
  const pilot = application.artistPilot;
  const [feedback, setFeedback] = useState('');
  const [savedLink, setSavedLink] = useState('');
  const [linkFeedback, setLinkFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [reportKey, setReportKey] = useState(() => crypto.randomUUID());
  async function send(event) {
    event.preventDefault();
    if (kind === 'withdrawal' && !confirm('Withdraw this submission and remove any published profile?')) return;
    setBusy(true);
    setError(null);
    try {
      const result = await request('/application/report', 'POST', { key: reportKey, kind, note, workId }, application.id);
      update(result);
      setFeedback(kind === 'sale' ? 'We updated the availability of that work.' : kind === 'withdrawal'
        ? 'Your submission has been withdrawn.' : 'We received your correction request.');
      setKind('');
      setNote('');
      setWork('');
      setReportKey(crypto.randomUUID());
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    try {
      await request('/session/logout', 'POST');
      window.location.assign('/');
    } catch (failure) {
      setError(failure);
    }
  }
  async function emailLink() {
    setBusy(true);
    setError(null);
    setLinkFeedback('');
    try {
      await request('/application/link', 'POST', undefined, application.id);
      setLinkFeedback('Check your email for a private link to your submission.');
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  async function revise() {
    setBusy(true);
    setError(null);
    try {
      const revised = await request('/application/revise', 'POST', { revision: application.revision }, application.id);
      update(revised);
      window.location.assign(route('/apply'));
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  async function createSavedLink() {
    setBusy(true);
    setError(null);
    setLinkFeedback('');
    try {
      const { url } = await request('/application/saved-link', 'POST', undefined, application.id);
      setSavedLink(url);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  async function copySavedLink() {
    try {
      await navigator.clipboard.writeText(savedLink);
      setLinkFeedback('Private link copied.');
    } catch {
      setLinkFeedback('Select and copy the private link above.');
    }
  }
  function chooseAction(action) {
    setKind(action);
    setNote('');
    setWork('');
    setFeedback('');
    setError(null);
    setReportKey(crypto.randomUUID());
  }
  const current = application.draft.works.filter((work) => work.availability === 'available');
  const saleOptions = new Map([...application.publishedWorks, ...current].map(({ id, title }) => [id, title]));
  let withdrawalBlocked = false;
  if (pilot) {
    const { orders, directSales, delistings } = application.seller;
    // A listed work must use the dashboard's sale and payment flow, even during an edit.
    const paid = new Set(orders.filter(o => o.state === 'paid').map(o => o.work_id));
    withdrawalBlocked = application.publishedWorks.some(w => !paid.has(w.id)) ||
      directSales.some(sale => sale.commission_status !== 'paid');
    for (const item of application.publishedWorks) saleOptions.delete(item.id);
    for (const item of [...orders, ...directSales, ...delistings.filter(d => d.removed_at)]) saleOptions.delete(item.work_id);
  }
  const artistName = application.draft.profile?.name?.trim();
  const title = { withdrawn: 'Submission withdrawn', published: 'Your profile is published',
    draft: 'Manage your draft', changes_requested: 'Manage your submission' }[application.status] || 'We received your work';
  const submitted = application.status === 'submitted';
  const withdrawn = application.status === 'withdrawn';
  const actions = [
    ...(saleOptions.size && application.status !== 'draft' ? [{ kind: 'sale', title: 'Report a sold work',
      description: pilot ? 'Tell us if a work sold before we listed it.' : 'Mark the work sold and remove it from your public gallery if it’s listed.', button: 'Mark work sold' }] : []),
    ...(application.status !== 'draft' ? [{ kind: 'correction', title: 'Request a correction',
      description: 'Tell the review team what needs to change, such as a price or a credit.', button: 'Send correction request' }] : []),
    ...(!withdrawalBlocked ? [{ kind: 'withdrawal', title: 'Withdraw my submission',
      description: 'Close this submission and remove any published profile and artwork.', button: 'Withdraw submission' }] : []),
  ];
  const receipt = application.draft.permissions.publicUse ? SUBMISSION_RECEIPT :
    'Thank you for sharing your work. We need your permission before we can publish it.';
  const approved = submitted && application.seller?.acceptedAt;
  const updates = <div className="stack artist-updates">
    {application.reviewNote && application.status === 'changes_requested' &&
      <p className="notice"><strong>Note from our editors</strong><br />{application.reviewNote}</p>}
    {(application.status === 'published' || editable(application.status)) && <div className="actions">
      {application.status === 'published' && <button type="button" className="button secondary"
        disabled={busy} onClick={revise}>Update my profile or artwork</button>}
      {editable(application.status) && <a className="button" href={route('/apply')}>Continue editing</a>}
    </div>}
    {feedback && <p role="status" className="notice">{feedback}</p>}
    {actions.length > 0 && <section className="stack compact review-block" aria-labelledby="submission-updates">
      <h2 id="submission-updates">Updates to your submission</h2>
      <ul className="submission-actions">
        {actions.map(item => <li key={item.kind}>
          <button type="button" className={'button secondary' + (item.kind === 'withdrawal' ? ' remove' : '')}
            aria-expanded={kind === item.kind} aria-controls={'report-' + item.kind} disabled={busy}
            onClick={() => chooseAction(kind === item.kind ? '' : item.kind)}>{item.title}</button>
          <p className="field-hint">{item.description}</p>
          <div id={'report-' + item.kind}>
            {kind === item.kind && <form className="stack compact submission-report" onSubmit={send}>
              {kind === 'sale' && <Select id="report-work" label="Which work sold?" value={workId} required
                options={[['', 'Choose a work'], ...saleOptions]} onChange={(event) => setWork(event.target.value)} />}
              <TextArea id="report-note" label={kind === 'correction' ? 'What needs to change?' : 'Note (optional)'}
                maxLength={1200} rows={3} required={kind === 'correction'} value={note} onChange={(event) => setNote(event.target.value)} />
              <div className="actions">
                <button className="button" disabled={busy}>{busy ? 'Sending…' : item.button}</button>
                <button type="button" className="button secondary" disabled={busy} onClick={() => chooseAction('')}>Cancel</button>
              </div>
            </form>}
          </div>
        </li>)}
      </ul>
    </section>}
    <ErrorBox error={error} />
  </div>;
  return <Panel narrow={false} title={approved ? 'Your work is approved' : title}
    intro={approved ? 'Finish seller setup to publish your approved work in the test catalog.' : submitted ? receipt : undefined}>
    <p><a className="button secondary" href={route('/apply?manage=1&section=analytics')}>My analytics</a></p>
    <dl className="summary-list submission-summary">
      {artistName && <><dt>Artist</dt><dd>{artistName}</dd></>}
      <dt>Reference</dt><dd>{application.reference}</dd>
      <dt>Status</dt><dd>{pilot ? sellerStatus(application) : submitted ? 'Submitted' : statuses[application.status]}</dd>
    </dl>
    {!withdrawn && (pilot ?
      <SellerDashboard application={application} update={update} busy={busy} setBusy={setBusy} updates={updates} /> :
      <div className="artist-columns">
        <div className="stack">
          {application.catalogUrl && <section className="stack review-block" aria-label="Published gallery">
            <a className="button secondary left" href={application.catalogUrl}>Open my public gallery</a>
            {application.publishedWorks.length>0 && <ul>
              {application.publishedWorks.map(work=><li key={work.id}><a className="quiet-link" href={work.catalogUrl}>{work.title}</a></li>)}
            </ul>}
            {application.publishedWorks.length > 0 &&
              <p>To request delisting, choose “Request a correction” and include the title of the work. If it sold, choose “Report a sold work” instead.</p>}
            {application.payoutSetupUrl && <a className="button secondary left" href={application.payoutSetupUrl}>Set up Stripe sandbox payouts</a>}
            {application.emailVerified===false && application.canEmailLink &&
              <p>Verify your submission email before connecting a payout account.</p>}
          </section>}
          <section className="stack compact review-block" aria-labelledby="return-to-submission">
            <h2 id="return-to-submission">Return to this submission</h2>
            <p>On this browser, choose <a className="quiet-link" href={route('/apply?manage=1')}>Manage my submission</a> from the artist invitation while you’re signed in. To return on another device or after signing out, save a private link.</p>
            <div className="actions">
              {!savedLink && <button type="button" className="button secondary" disabled={busy} onClick={createSavedLink}>Save a private link</button>}
              {application.canEmailLink && <button type="button" className="button secondary" disabled={busy} onClick={emailLink}>
                {application.emailVerified ? 'Email me a private link' : 'Email me a verification link'}
              </button>}
            </div>
            {savedLink && <>
              <Field id="saved-submission-link" label="Private submission link" type="text" value={savedLink}
                readOnly onFocus={event => event.target.select()} />
              <button type="button" className="button secondary left" onClick={copySavedLink}>Copy private link</button>
              <p className="field-hint">Keep this link private. It works once within six months. You can save a new one after you open it.</p>
            </>}
            <div role="status">{linkFeedback}</div>
          </section>
        </div>
        {updates}
      </div>
    )}
    {withdrawn && <>
      {feedback && <p role="status" className="notice">{feedback}</p>}
      <ErrorBox error={error} />
    </>}
    <div className="actions next-actions">{pilot && <span className="field-hint">Signed in as {application.email}</span>}
      <button type="button" className="button secondary" disabled={busy} onClick={logout}>Sign out</button></div>
  </Panel>;
}
