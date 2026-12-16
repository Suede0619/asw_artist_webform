import React from 'react';
import { createRoot } from 'react-dom/client';
import { Application } from './Application.jsx';
import { Callback, Landing, Privacy, Resume } from './PublicPages.jsx';
import { ReviewDesk } from './ReviewDesk.jsx';
import { Layout } from './ui.jsx';
import './styles.css';

import { ArtistAccess } from './ArtistAccess.jsx';

const pilot = document.body.hasAttribute('data-artist-pilot');
const pages = {
  '/': [Landing, 'Artist invitation'],
  '/resume': [Resume, 'Open your submission'],
  '/apply': [pilot ? ArtistAccess : Application, 'Artist submission'],
  '/callback': [Callback, 'Request a call'],
  '/review': [ReviewDesk, 'Staff review'],
  '/privacy': [Privacy, 'Privacy'],
};
const path = window.location.pathname.replace(/\/+$/, '') || '/';
const [Page, title] = pages[path] || pages['/'];
document.title = title + ' | ArtSouthwest';
createRoot(document.getElementById('root')).render(<Layout>{pilot && <div className="pilot-note"><strong>Artist sandbox</strong> · Test submissions and payments only</div>}<Page /></Layout>);
