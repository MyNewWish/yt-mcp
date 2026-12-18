// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The dashboard. Until its configuration works it is the setup page; then it is the shell with the
 * navigation and the pages.
 */
import { Navigate, Outlet, Route, Routes } from "react-router";
import { useApi } from "./api";
import { ConfigurationBanner } from "./components/configuration-banner";
import { Footer } from "./components/footer";
import { Nav } from "./components/nav";
import { Notice } from "./components/ui";
import { ChannelSettingsPage } from "./pages/channel-settings-page";
import { ChannelsPage } from "./pages/channels-page";
import { ActivityPage } from "./pages/activity-page";
import { ComposerPage, EditPostPage } from "./pages/composer-page";
import { PostDetailPage } from "./pages/post-detail-page";
import { PostsPage } from "./pages/posts-page";
import { ConnectorSetupPage } from "./pages/connector-setup-page";
import { ConnectorsPage } from "./pages/connectors-page";
import { NotificationsPage } from "./pages/notifications-page";
import { SettingsPage } from "./pages/settings-page";
import { SetupPage } from "./pages/setup-page";
import { BootstrapContext } from "./session";

/** The root: picks setup or the app. */
export function App() {
  const setup = useApi("GET /api/setup");
  if (setup.error) return <LoadError />;
  if (!setup.data) return null;
  if (!setup.data.isReady) return <SetupPage setup={setup.data} />;
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route path="/" element={<Navigate to="/posts" replace />} />
        <Route path="/posts" element={<PostsPage />} />
        <Route path="/posts/:postId" element={<PostDetailPage />} />
        <Route path="/compose" element={<ComposerPage />} />
        <Route path="/posts/:postId/edit" element={<EditPostPage />} />
        <Route path="/connectors" element={<ConnectorsPage />} />
        <Route path="/connectors/:connectorId" element={<ConnectorSetupPage />} />
        <Route path="/channels" element={<ChannelsPage />} />
        <Route path="/channels/:channelId" element={<ChannelSettingsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/activity" element={<ActivityPage />} />
        <Route path="*" element={<ComingSoon />} />
      </Route>
    </Routes>
  );
}

/** Loads the bootstrap and wraps every page in the navigation and footer. */
function Shell() {
  const bootstrap = useApi("GET /api/bootstrap");
  if (bootstrap.error) return <LoadError />;
  if (!bootstrap.data) return null;
  return (
    <BootstrapContext.Provider value={{ bootstrap: bootstrap.data, reloadBootstrap: bootstrap.reload }}>
      <div className="flex min-h-screen flex-col">
        <Nav unreadCount={bootstrap.data.unreadNotificationCount} />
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
