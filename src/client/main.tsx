import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/pages.css';
import { matchRoute, usePathname, Link } from './router';
import { ToastProvider } from './components/Toast';
import { Notice } from './components/Notice';
import { LandingPage, PricingPage, LegalPage } from './pages/Marketing';
import { Dashboard } from './pages/Dashboard';
import { ShowPage } from './pages/ShowPage';
import { TimerPage } from './pages/TimerPage';

function App() {
  const route = matchRoute(usePathname());
  switch (route.name) {
    case 'landing':
      return <LandingPage />;
    case 'pricing':
      return <PricingPage />;
    case 'terms':
    case 'privacy':
    case 'refunds':
      return <LegalPage page={route.name} />;
    case 'dashboard':
      return <Dashboard />;
    case 'show':
      return <ShowPage key={route.id} id={route.id} />;
    case 'timer':
      return <TimerPage key={route.id} id={route.id} />;
    case 'crew':
    case 'report':
      // Not built yet: the main show view covers both for now.
      return <ShowPage key={route.id} id={route.id} />;
    case 'notFound':
      return (
        <Notice
          eyebrow="Not found"
          title="There's nothing on this page"
          actions={
            <Link className="btn btn--primary btn--pill" href="/">
              Go to Standby
            </Link>
          }
        >
          <p>The address may be mistyped, or the page has moved.</p>
        </Notice>
      );
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
);
