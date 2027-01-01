import { lazy } from 'react';
import type React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { RequireAuth } from './components/auth/RequireAuth';
import { LazyPage } from './components/routing/LazyPage';
import { ThemeProvider } from './hooks/useTheme';
import { AuthProvider } from './hooks/useAuth';
import { Login } from './pages/Login';
import { AuthCallback } from './pages/AuthCallback';

// Each page under the app shell is its own chunk; the shell and the sign-in
// pages stay in the entry chunk.
const Dashboard = lazy(() => import('./pages/Dashboard').then((m) => ({ default: m.Dashboard })));
const Apps = lazy(() => import('./pages/Apps').then((m) => ({ default: m.Apps })));
const Catalog = lazy(() => import('./pages/Catalog').then((m) => ({ default: m.Catalog })));
const Deployments = lazy(() => import('./pages/Deployments').then((m) => ({ default: m.Deployments })));
const DeploymentDetail = lazy(() => import('./pages/DeploymentDetail').then((m) => ({ default: m.DeploymentDetail })));
const InstallWizard = lazy(() => import('./pages/InstallWizard').then((m) => ({ default: m.InstallWizard })));
const Backups = lazy(() => import('./pages/Backups').then((m) => ({ default: m.Backups })));
const Notifications = lazy(() => import('./pages/Notifications').then((m) => ({ default: m.Notifications })));
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })));
const Sessions = lazy(() => import('./pages/Sessions').then((m) => ({ default: m.Sessions })));
const McpSettings = lazy(() => import('./pages/McpSettings').then((m) => ({ default: m.McpSettings })));

/** `key` names the page, so routes that share one keep its state. */
const page = (key: string, element: React.ReactNode) => <LazyPage key={key}>{element}</LazyPage>;

function App() {
  return (
    <ThemeProvider>
      <Router>
        <AuthProvider>
          <Routes>
            {/* Public auth routes (outside the guard). */}
            <Route path="/login" element={<Login />} />
            <Route path="/auth/callback" element={<AuthCallback />} />

            {/* Everything else requires authentication. */}
            <Route
              path="/*"
              element={
                <RequireAuth>
                  <div className="min-h-dvh bg-surface-0 text-text-strong">
                    <AppShell>
                      <Routes>
                        <Route path="/" element={<Navigate to="/apps" replace />} />
                        <Route path="/apps" element={page('Apps', <Apps />)} />
                        <Route path="/dashboard" element={page('Dashboard', <Dashboard />)} />
                        <Route path="/catalog" element={page('Catalog', <Catalog />)} />
                        <Route path="/catalog/:appId/install" element={page('InstallWizard', <InstallWizard />)} />
                        {/* Install-by-ref: same wizard, draft seeded from an OCI ref (?ref=&cred=) */}
                        <Route path="/install/ref" element={page('InstallWizard', <InstallWizard />)} />
                        <Route path="/deployments" element={page('Deployments', <Deployments />)} />
                        <Route
                          path="/deployments/:deploymentId"
                          element={page('DeploymentDetail', <DeploymentDetail />)}
                        />
                        <Route path="/backups" element={page('Backups', <Backups />)} />
                        <Route path="/notifications" element={page('Notifications', <Notifications />)} />
                        <Route path="/settings" element={page('Settings', <Settings />)} />
                        <Route path="/settings/sessions" element={page('Sessions', <Sessions />)} />
                        <Route path="/settings/mcp" element={page('McpSettings', <McpSettings />)} />
                      </Routes>
                    </AppShell>
                  </div>
                </RequireAuth>
              }
            />
          </Routes>
        </AuthProvider>
      </Router>
    </ThemeProvider>
  );
}

export default App;
