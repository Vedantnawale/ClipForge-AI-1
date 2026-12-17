import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { fetchMe } from './store/authSlice.js';
import AppShell, { useTheme } from './components/AppShell.jsx';
import { LoadingState } from './components/ui.jsx';
import Landing from './pages/Landing.jsx';
import Login from './pages/Login.jsx';
import Register from './pages/Register.jsx';
import Dashboard from './pages/Dashboard.jsx';
import NewProject from './pages/NewProject.jsx';
import ProjectDetails from './pages/ProjectDetails.jsx';
import ClipEditor from './pages/ClipEditor.jsx';
import Timeline from './pages/Timeline.jsx';
import Exports from './pages/Exports.jsx';
import Settings from './pages/Settings.jsx';
import NotFound from './pages/NotFound.jsx';
import Toasts from './components/Toasts.jsx';
import { trackPage } from './utils/track.js';

function RequireAuth({ children }) {
  const { user, initialized } = useSelector((s) => s.auth);
  const location = useLocation();
  if (!initialized) return <LoadingState label="Checking your session…" />;
  if (!user) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  return children;
}

function PublicOnly({ children }) {
  const { user, initialized } = useSelector((s) => s.auth);
  if (!initialized) return <LoadingState />;
  if (user) return <Navigate to="/app" replace />;
  return children;
}

export default function App() {
  const dispatch = useDispatch();
  useTheme();
  useEffect(() => { dispatch(fetchMe()); }, [dispatch]);
  const { pathname } = useLocation();
  useEffect(() => { trackPage(pathname); }, [pathname]);

  return (
    <>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<PublicOnly><Login /></PublicOnly>} />
        <Route path="/register" element={<PublicOnly><Register /></PublicOnly>} />
        <Route path="/app" element={<RequireAuth><AppShell /></RequireAuth>}>
          <Route index element={<Dashboard />} />
          <Route path="new" element={<NewProject />} />
          <Route path="projects/:projectId" element={<ProjectDetails />} />
          <Route path="clips/:clipId" element={<ClipEditor />} />
          <Route path="projects/:projectId/timeline/:compositionId" element={<Timeline />} />
          <Route path="exports" element={<Exports />} />
          <Route path="settings" element={<Settings />} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
      <Toasts />
    </>
  );
}
