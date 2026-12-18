// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The dashboard. Before sign-in works it is the public setup page; signed out it is the sign-in page;
 * signed in it is the shell with the navigation and the pages.
 */
import { Navigate, Outlet, Route, Routes } from "react-router";
import { useApi } from "./api";
import { ConfigurationBanner } from "./components/configuration-banner";
import { Footer } from "./components/footer";
import { Nav } from "./components/nav";
import { Notice } from "./components/ui";
import { AccountsPage } from "./pages/accounts-page";
import { ActivityPage } from "./pages/activity-page";
import { ComposerPage, EditPostPage } from "./pages/composer-page";
import { ConnectClientPage } from "./pages/connect-client-page";
import { PostDetailPage } from "./pages/post-detail-page";
import { PostsPage } from "./pages/posts-page";
import { ConnectorSetupPage } from "./pages/connector-setup-page";
import { ConnectorsPage } from "./pages/connectors-page";
import { NotificationsPage } from "./pages/notifications-page";
import { SettingsPage } from "./pages/settings-page";
import { SetupPage } from "./pages/setup-page";
import { SignInPage } from "./pages/sign-in-page";
import { BootstrapContext } from "./session";

/** The root: picks setup, sign-in or the signed-in app. */
export function App() {
  const setup = useApi("GET /api/setup");
  const session = useApi("GET /api/session");
  if (setup.error || session.error) return <LoadError />;
  if (!setup.data || !session.data) return null;
  if (!setup.data.isSignInConfigured) return <SetupPage setup={setup.data} />;
  if (!session.data.isSignedIn) return <SignInPage setup={setup.data} />;
  return (
    <Routes>
      <Route element={<SignedInShell />}>
        <Route path="/" element={<Navigate to="/posts" replace />} />
        <Route path="/posts" element={<PostsPage />} />
        <Route path="/posts/:postId" element={<PostDetailPage />} />
        <Route path="/compose" element={<ComposerPage />} />
        <Route path="/posts/:postId/edit" element={<EditPostPage />} />
        <Route path="/connectors" element={<ConnectorsPage />} />
        <Route path="/connectors/:connectorId" element={<ConnectorSetupPage />} />
        <Route path="/accounts" element={<AccountsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/activity" element={<ActivityPage />} />
        <Route path="/connect-client" element={<ConnectClientPage />} />
        <Route path="/sign-in" element={<Navigate to="/" replace />} />
        <Route path="*" element={<ComingSoon />} />
      </Route>
    </Routes>
  );
}

/** Loads the bootstrap and wraps every signed-in page in the navigation and footer. */
function SignedInShell() {
  const bootstrap = useApi("GET /api/bootstrap");
  if (bootstrap.error) return <LoadError />;
  if (!bootstrap.data) return null;
  return (
    <BootstrapContext.Provider value={{ bootstrap: bootstrap.data, reloadBootstrap: bootstrap.reload }}>
      <div className="flex min-h-screen flex-col">
        <Nav email={bootstrap.data.user.email} unreadCount={bootstrap.data.unreadNotificationCount} />
        <ConfigurationBanner problems={bootstrap.data.configurationProblems} />
        <main className="flex-1">
          <Outlet />
        </main>
        <Footer />
      </div>
    </BootstrapContext.Provider>
  );
}

/** Pages that later tickets build. */
function ComingSoon() {
  return (
    <div className="mx-auto max-w-[1160px] px-6 py-8">
      <p className="text-muted">This page arrives in a later version.</p>
    </div>
  );
}

function LoadError() {
  return (
    <div className="mx-auto max-w-xl px-6 py-16">
      <Notice tone="bad" role="alert">
        yt-mcp couldn't be reached. Check your connection and reload the page.
      </Notice>
    </div>
  );
}
