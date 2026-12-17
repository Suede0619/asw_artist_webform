import React, { useEffect, useState } from 'react';
import { request } from './api.mjs';
import { ErrorBox, Field, route, Wordmark } from './ui.jsx';
import { Application } from './Application.jsx';
import './artist-access.css';

export function ArtistAccess() {
  const returning = new URLSearchParams(location.search).get('manage') === '1';
  const [email,setEmail] = useState('');
  const [step,setStep] = useState('checking');
  const [error,setError] = useState(null);
  const [resume,setResume] = useState(returning);
  useEffect(()=>{
    request('/application').then(()=>setStep('open')).catch(failure=>{
      if (failure.status!==401) setError(failure);
      setStep('email');
    });
  },[]);
  async function send(event) {
    event.preventDefault();
    if(step==='sending') return;
    setError(null);
    setStep('sending');
    try {
      await request('/start','POST',{email,mode:resume?'resume':'start'});
      setStep('sent');
    } catch (failure) {
      setStep('email');
      setError(failure);
    }
  }
  if(step==='open') return <Application />;
  if(step==='checking') return <p className="shell panel" role="status">Opening your artist account…</p>;
  const sent = step==='sent';
  return <section className="shell artist-access">
    <div>
      <a className="access-brand" href={route('/')}><Wordmark /></a>
      <h1>{sent?'Check your inbox':resume?'Welcome back.':'Create your artist account'}</h1>
      {sent ? <>
        <p role="status">If <strong>{email}</strong> is on the rehearsal list, you’ll receive a private link. Open it to {resume?'return to your dashboard':'verify your email and start your profile'}.</p>
        <p>The link works once and expires in 24 hours. Check your spam folder if you don’t see it.</p>
        <button className="button secondary" onClick={()=>setStep('email')}>Try another email or resend</button>
      </> : <>
        <p>{resume?'Enter the email address you used for your artwork. We’ll send you a private sign-in link.':'Use one email for your profile, submissions and sales. We’ll send a private link to verify it. You won’t need a password.'}</p>
        <form onSubmit={send} className="stack">
          <Field id="account-email" label="Email address" required type="email" autoComplete="email"
            value={email} onChange={event=>setEmail(event.target.value)} disabled={step==='sending'} />
          <ErrorBox error={error} />
          <button className="button left" disabled={step==='sending'}>{step==='sending'?'Sending…':resume?'Email my sign-in link':'Send my verification link'}</button>
        </form>
        <button className="button secondary" onClick={()=>{setResume(!resume);setError(null);}}>{resume?'Create an artist account':'Already have an account? Sign in'}</button>
      </>}
    </div>
    <figure><img src="/adobe-door.jpg" width="1536" height="1024" alt="An open door leading to a sunlit studio" /></figure>
  </section>;
}
