import React, { useEffect, useState } from 'react';
import { availableVisitOptions, emptyVisit, publicVisit } from '../shared/intake.mjs';
import { request } from './api.mjs';
import { Check, Field, Select } from './ui.jsx';
import './artist-visits.css';

// Changing a location must never transfer a work to a different venue by accident.
export function changeVisits(draft, visit) {
  const previous = draft.profile.visit ?? emptyVisit();
  const profile = { ...draft.profile, visit };
  const keep = availableVisitOptions(profile).filter(place => place === 'studio'
    ? visit.address === previous.address
    : visit.href === previous.href && visit.name === previous.name && visit.galleryAddress === previous.galleryAddress);
  const works = draft.works.map(work => work.viewAt?.some(place => !keep.includes(place))
    ? { ...work, viewAt: work.viewAt.filter(place => keep.includes(place)) } : work);
  return { ...draft, profile, works };
}

function useGalleries(enabled) {
  const [galleries, setGalleries] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setGalleries(null);
    request('/visit-galleries').then(result => {
      if (active) setGalleries(result.galleries);
    }).catch(() => { if (active) setGalleries([]); });
    return () => { active = false; };
  }, [enabled, attempt]);
  return { galleries, retry: () => setAttempt(value => value + 1) };
}

function GalleryDetails({ gallery }) {
  return <div className="visit-location">
    <strong>{gallery.name}</strong>
    <span>{gallery.address}</span>
    {gallery.hours && <span>{gallery.hours}</span>}
  </div>;
}

function DirectoryStatus({ galleries, retry }) {
  if (galleries === null) return <p role="status">Loading galleries…</p>;
  return <div className="actions">
    <span role="status">{galleries.length ? 'This gallery is no longer listed.' : 'The gallery list is unavailable.'}</span>
    <button type="button" className="button secondary" onClick={retry}>Reload galleries</button>
  </div>;
}

export function VisitFields({ visit = emptyVisit(), issues, change }) {
  const { galleries, retry } = useGalleries(Boolean(visit.gallery));
  const listed = galleries?.find(place => place.href === visit.href);
  const update = patch => change({ ...visit, consent: false, ...patch });
  const field = key => {
    const id = 'profile.visit.' + key;
    return { id, value: visit[key], error: issues[id], autoComplete: 'off',
      onChange: event => update({ [key]: event.target.value }) };
  };
  const check = (key, label, toggle) => <Check id={'profile.visit.' + key} label={label}
    checked={Boolean(visit[key])} change={toggle} />;
  function chooseGallery(gallery, href = '') {
    update({ gallery, href, name: '', galleryAddress: '', galleryHours: '', exclusive: false });
  }
  return <section className="artist-visits" aria-labelledby="visits-heading">
    <h3 id="visits-heading">Where can collectors see your art?</h3>
    <p className="field-hint">Optional. Select the ways you welcome visitors. In Artwork, choose which pieces collectors can see at each location.</p>
    <div className="artist-columns">
      <div className="visit-panel stack compact">
        <h4>Studio visits</h4>
        {check('regular', 'I have regular studio hours', regular =>
          update(regular ? { regular } : { regular, address: '', hours: '' }))}
        {visit.regular && <div className="visit-fields stack compact">
          <Field {...field('address')} label="Public studio address" maxLength={260} required
            hint="Include the street, city and state. For a private home studio, choose appointments only to keep the address private." />
          <Field {...field('hours')} label="Studio hours" maxLength={300} required placeholder="Friday and Saturday, 10 a.m. to 4 p.m." />
        </div>}
        {check('appointment', 'Contact me for a studio appointment', appointment =>
          update(appointment ? { appointment } : { appointment, email: '', phone: '' }))}
        {visit.appointment && <div className="visit-fields stack compact">
          <p className="field-hint">Enter a public email, phone number or both. {visit.regular
            ? 'Your regular hours and studio address will also be public.'
            : 'Share your address privately when you confirm a visit.'}</p>
          <Field {...field('email')} label="Public appointment email" type="email" maxLength={254} />
          <Field {...field('phone')} label="Public appointment phone" type="tel" maxLength={32} />
        </div>}
      </div>
      <div className="visit-panel stack compact">
        <h4>Gallery visits</h4>
        {check('gallery', 'A gallery represents me and shows my work', enabled => chooseGallery(enabled ? 'listed' : ''))}
        {visit.gallery && <div className="visit-fields stack compact">
          <Select id="profile.visit.href" label="Gallery" required error={issues['profile.visit.href']}
            value={visit.gallery === 'unlisted' ? 'unlisted' : visit.href}
            options={[
              ['', 'Choose a gallery'],
              ...(galleries ?? []).map(place => [place.href, place.name]),
              ['unlisted', 'My gallery isn’t listed'],
            ]}
            onChange={event => event.target.value === 'unlisted'
              ? chooseGallery('unlisted') : chooseGallery('listed', event.target.value)} />
          {visit.gallery === 'listed' && (listed ? <GalleryDetails gallery={listed} /> :
            (!galleries?.length || visit.href) && <DirectoryStatus galleries={galleries} retry={retry} />)}
          {visit.gallery === 'unlisted' && <>
            <Field {...field('name')} label="Gallery name" maxLength={150} required />
            <Field {...field('galleryAddress')} label="Public gallery address" hint="Include the street, city and state." maxLength={260} required />
            <Field {...field('galleryHours')} label="Gallery hours (optional)" maxLength={300} />
          </>}
          {check('exclusive', 'This gallery represents me exclusively', exclusive => update({ exclusive }))}
          <p className="field-hint">Choose who handles each sale separately in Artwork.</p>
        </div>}
      </div>
    </div>
    {(visit.regular || visit.appointment || visit.gallery) && <div className="visit-consent">
      <p className="field-hint">Anyone can see the addresses, hours and contact details you enter here after approval. Changing a location clears its artwork selections.</p>
      <Check id="profile.visit.consent" label="I give ArtSouthwest permission to publish these visit details."
        required checked={visit.consent} error={issues['profile.visit.consent']} change={consent => update({ consent })} />
    </div>}
  </section>;
}

export function WorkVisits({ profile, work, edit, error }) {
  const options = availableVisitOptions(profile);
  if (!options.length) return null;
  const selected = work.viewAt ?? [];
  const id = 'work.' + work.id + '.viewAt';
  return <fieldset className="visit-panel work-visits" id={id} tabIndex="-1" aria-describedby={error ? id + '-error' : undefined}>
    <legend>Can a collector view this artwork in person?</legend>
    <p className="field-hint">Select where this piece is on view. Leave blank if it’s unavailable to see in person.</p>
    {options.map(place => <Check key={place} id={id + '.' + place} label={place === 'studio' ? 'At my studio' : 'At my gallery'}
      checked={selected.includes(place)} change={checked => edit('viewAt', checked
        ? [...selected, place] : selected.filter(value => value !== place))} />)}
    {error && <span className="field-error" id={id + '-error'}>{error}</span>}
  </fieldset>;
}

export function WorkVisitSummary({ work }) {
  return <span className="field-hint">{work.viewAt?.length
    ? 'View in person · ' + work.viewAt.map(place => place === 'studio' ? 'Studio' : 'Gallery').join(' · ')
    : 'No viewing location selected'}</span>;
}

export function VisitSummary({ profile }) {
  const visit = publicVisit(profile);
  const { galleries, retry } = useGalleries(Boolean(visit?.gallery?.href));
  if (!visit) return null;
  const { studio, gallery } = visit;
  const place = gallery?.href ? galleries?.find(entry => entry.href === gallery.href) : gallery;
  return <section className="visit-summary" aria-label="Public visit details">
    <h3>Public visit details</h3>
    <p className="field-hint">Permission to publish confirmed.</p>
    {studio?.address && <div className="visit-location">
      <strong>Studio</strong>
      <span>{studio.address}</span>
      <span>{studio.hours}</span>
    </div>}
    {(studio?.phone || studio?.email) && <div className="visit-location">
      <strong>{studio.address ? 'Studio appointments' : 'Studio visits by appointment only'}</strong>
      {studio.email && <span>{studio.email}</span>}
      {studio.phone && <span>{studio.phone}</span>}
    </div>}
    {gallery && <>
      <strong>{gallery.exclusive ? 'Exclusive gallery representation' : 'Gallery'}</strong>
      {place ? <GalleryDetails gallery={place} /> : <DirectoryStatus galleries={galleries} retry={retry} />}
    </>}
  </section>;
}
