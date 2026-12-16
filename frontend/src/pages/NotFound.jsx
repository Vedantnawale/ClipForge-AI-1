import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';

export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 p-6 text-center">
      <Compass size={40} className="text-base-content/40" />
      <h1 className="text-3xl font-bold">404 — nothing here</h1>
      <p className="text-base-content/60">The page you are looking for does not exist or was moved.</p>
      <Link to="/app" className="btn btn-primary btn-sm">Go to dashboard</Link>
    </div>
  );
}
