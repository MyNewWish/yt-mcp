// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Facebook Pages: the Pages a person owns directly, connected through their own Meta app. Pages owned by
 * a Business portfolio need business_management and are connected through Facebook Business Pages.
 */
import { createFacebookPageProvider, FACEBOOK_PAGE_SCOPES } from "./facebook-pages";

/** The Facebook Pages Provider. */
export const facebookProvider = createFacebookPageProvider({
  id: "facebook",
  name: "Facebook Pages",
  guide: {
    summary: "Posts to the Facebook Pages you own yourself through your own Meta app; free.",
    portalUrl: "https://developers.facebook.com/apps",
    docsUrl: "https://developers.facebook.com/docs/pages-api",
    estimatedMinutes: 15,
    steps: [
      {
        title: "Create a Meta app for Pages",
        body: "In **Meta for Developers › My Apps › Create app**, choose the use case **Manage everything on your Page**. Name it **Fanout**.",
        link: { label: "Open Meta for Developers", url: "https://developers.facebook.com/apps/creation/" },
      },
      {
        title: "Add the permissions",
        body: "Under **Use cases › Manage everything on your Page › Customize**, add **pages_show_list**, **pages_manage_posts** and **pages_read_engagement**. For Pages that a Business portfolio (Meta Business Suite) owns, set up **Facebook Business Pages** instead.",
      },
      {
        title: "Add the redirect URL",
        body: "Under **Facebook Login › Settings**, paste this into **Valid OAuth Redirect URIs** and save.",
        copy: "callbackUrl",
      },
      {
        title: "Copy the app keys",
        body: "Under **App settings › Basic**, copy the **App ID** and **App secret** into the form below.",
      },
    ],
    testModeNotes: [
      "While the app is in Development mode, it posts only to Pages of people with a role on the app. Your own Pages are fine.",
    ],
  },
  scopes: FACEBOOK_PAGE_SCOPES,
  needsBusinessPortfolio: false,
  noPagesMessage: "Facebook found no Pages. Make sure you own a Page and chose it when signing in. Pages owned by a Business portfolio are connected through Facebook Business Pages.",
});
