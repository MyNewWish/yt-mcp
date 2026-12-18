// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Facebook Business Pages: the Pages a Business portfolio (Meta Business Suite) owns. Meta leaves those
 * out of the Page list unless the login has business_management; posting works as for Facebook Pages.
 */
import { createFacebookPageProvider, FACEBOOK_PAGE_SCOPES } from "./facebook-pages";

const SCOPES = [...FACEBOOK_PAGE_SCOPES, "business_management"];

/** The Facebook Business Pages Provider. */
export const facebookBusinessProvider = createFacebookPageProvider({
  id: "facebook_business",
  name: "Facebook Business Pages",
  guide: {
    summary: "Posts to the Facebook Pages a Business portfolio owns through your own Meta app; free.",
    portalUrl: "https://developers.facebook.com/apps",
    docsUrl: "https://developers.facebook.com/docs/pages-api",
    estimatedMinutes: 20,
    steps: [
      {
        title: "Create a Meta app for Pages",
        body: "In **Meta for Developers › My Apps › Create app**, choose the use case **Manage everything on your Page** and connect it to your Business portfolio. Name it **Fanout**. If you already made one for Facebook Pages, you can use that app again.",
        link: { label: "Open Meta for Developers", url: "https://developers.facebook.com/apps/creation/" },
      },
      {
        title: "Add the permissions",
        body: "Under **Use cases › Manage everything on your Page › Customize**, add **pages_show_list**, **pages_manage_posts**, **pages_read_engagement** and **business_management**. Without business_management, Meta leaves Pages that a Business portfolio owns out of the Page list.",
      },
      {
        title: "Add the redirect URL",
        body: "Under **Facebook Login › Settings**, paste this into **Valid OAuth Redirect URIs** and save. If you reuse the Facebook Pages app, keep its redirect URL and add this one too.",
        copy: "callbackUrl",
      },
      {
        title: "Copy the app keys",
        body: "Under **App settings › Basic**, copy the **App ID** and **App secret** into the form below.",
      },
      {
        title: "Choose the Business portfolio and its Pages",
        body: "When you connect, Facebook's login dialog asks which Business portfolios and Pages Fanout may use. Choose the Business portfolio, then tick every Page you want to post to. Each Page becomes its own Account.",
      },
    ],
    testModeNotes: [
      "While the app is in Development mode, it needs no App Review: it works for people with a role on the app, so add yourself (and anyone else who connects) under **App roles**.",
      "A Live app needs Meta's App Review for business_management before people without a role on the app can connect.",
      "If a Page is missing, connect again and choose it, and its Business portfolio, in the login dialog.",
    ],
  },
  scopes: SCOPES,
  needsBusinessPortfolio: true,
  noPagesMessage:
    "Facebook found no Pages that belong to a Business portfolio. Make sure you chose your Business portfolio and its Pages when signing in, and that your Meta app has the business_management permission. Pages you own yourself are connected through Facebook Pages.",
});
