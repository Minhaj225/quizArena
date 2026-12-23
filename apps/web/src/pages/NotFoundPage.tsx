import { Link } from 'react-router';
import { buttonClass } from '../components/Button';

export function NotFoundPage({ what = 'Page', to = '/', label = 'Go to the start page' }) {
  return (
    <main className="mx-auto grid min-h-[70dvh] max-w-md place-content-center gap-6 p-6 text-center">
      <h1 className="text-3xl font-extrabold">{what} not found</h1>
      <Link to={to} className={buttonClass()}>
        {label}
      </Link>
    </main>
  );
}
