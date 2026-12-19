import React, { useEffect, useRef, useState } from 'react';
import {
  categoryLabels, categoryNames, MAX_TAG_LENGTH, MAX_TAGS, normalizeTag, starterTags, tagSchema,
} from '../shared/artwork-taxonomy.mjs';
import { request } from './api.mjs';
import './artwork-classification.css';

function Categories({ work, edit }) {
  const selected = work.categories || [];
  return <fieldset className="work-categories">
    <legend>Categories (optional)</legend>
    <details onKeyDown={event => {
      if (event.key === 'Escape') {
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary').focus();
      }
    }}>
      <summary>{categoryNames(work) || 'Choose one or more categories'}</summary>
      <div>
        <span className="field-hint">Landscape can include buildings, but no people. Choose Portraits for people or animals.</span>
        {Object.entries(categoryLabels).map(([slug, label]) =>
          <label key={slug} className="check">
            <input type="checkbox" checked={selected.includes(slug)}
              onChange={event => edit('categories', event.target.checked
                ? [...selected, slug] : selected.filter(value => value !== slug))} />
            {label}
          </label>)}
      </div>
    </details>
  </fieldset>;
}

function usePublishedTags(query) {
  const [matches, setMatches] = useState([]);
  useEffect(() => {
    if (!query) return;
    let current = true;
    const timer = setTimeout(() => {
      request('/application/tags?q=' + encodeURIComponent(query))
        .then(tags => { if (current) setMatches(tags); })
        .catch(() => {}); // Starter and draft tags remain available while offline.
    }, 180);
    return () => { clearTimeout(timer); current = false; };
  }, [query]);
  return matches;
}

export function ArtworkClassification({ work, works, edit }) {
  const id = 'work.' + work.id + '.tags';
  const input = useRef(null);
  const [value, setValue] = useState('');
  const [active, setActive] = useState(-1);
  const [message, setMessage] = useState('');
  const tags = work.tags || [];
  const query = normalizeTag(value);
  const published = usePublishedTags(query);
  const choices = query ? [...new Set([...starterTags, ...works.flatMap(item => item.tags || []), ...published])]
    .filter(tag => tag.includes(query) && !tags.includes(tag)).slice(0, 6) : [];
  const full = tags.length >= MAX_TAGS;

  function change(next) {
    setValue(next);
    setMessage('');
    setActive(-1);
  }

  function add(raw) {
    if (!raw.trim()) return;
    const result = tagSchema.safeParse(raw);
    if (!result.success) {
      setMessage('Use a word or phrase without commas or angle brackets.');
      return;
    }
    const tag = result.data;
    change('');
    if (tags.includes(tag)) {
      setMessage('This work already has that tag.');
      return;
    }
    edit('tags', [...tags, tag]);
  }

  function handleKey(event) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      add(choices[active] ?? value);
    } else if (event.key === 'Escape') {
      change('');
    } else if (choices.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      setActive(event.key === 'ArrowDown' ? (active + 1) % choices.length :
        (active <= 0 ? choices.length - 1 : active - 1));
    }
  }

  return <>
    <Categories work={work} edit={edit} />
    <div className="work-tags">
      <label htmlFor={id}>Tags (optional)</label>
      <span className="field-hint" id={id + '-help'}>Describe a color, subject, material or technique. Choose a suggestion or press Enter to add your own tag.</span>
      <div className="tag-entry">
        <div>
          <input ref={input} id={id} type="text" role="combobox" autoComplete="off" aria-autocomplete="list"
            aria-describedby={id + '-help'} aria-controls={id + '-matches'} aria-expanded={choices.length > 0}
            aria-activedescendant={choices[active] ? id + '-' + active : undefined}
            placeholder="Try watercolor" maxLength={MAX_TAG_LENGTH} value={value} disabled={full}
            onChange={event => change(event.target.value)} onKeyDown={handleKey} onBlur={() => add(value)} />
          <ul id={id + '-matches'} role="listbox" aria-label="Suggested tags" hidden={!choices.length}>
            {choices.map((tag, index) => <li key={tag} id={id + '-' + index} role="option"
              aria-selected={index === active} onMouseDown={event => event.preventDefault()}
              onClick={() => add(tag)}>{tag}</li>)}
          </ul>
        </div>
        <button className="button secondary" type="button" disabled={!query || full}
          onMouseDown={event => event.preventDefault()} onClick={() => { add(value); input.current.focus(); }}>Add tag</button>
      </div>
      <div role="status" className="field-hint">{full ? 'Remove a tag to add another.' : message}</div>
      <div className="selected-tags" aria-live="polite">
        {tags.map(tag => <button key={tag} type="button" aria-label={'Remove tag ' + tag}
          onClick={() => { change(''); edit('tags', current => current.filter(name => name !== tag)); }}>
          {tag} <span aria-hidden="true">×</span>
        </button>)}
      </div>
    </div>
  </>;
}
