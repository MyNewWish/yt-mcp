<!-- Generated from the Provider's guide data by `npm run docs`. Edit the Provider module, not this file. -->

# Set up Facebook Business Pages

Posts to the Facebook Pages a Business portfolio owns through your own Meta app; free. About 20 minutes.

In your Fanout, open **Providers**, then **Facebook Business Pages**: the wizard shows these steps with your own URLs filled in.

## Steps

### 1. Create a Meta app for Pages

In **Meta for Developers › My Apps › Create app**, choose the use case **Manage everything on your Page** and connect it to your Business portfolio. Name it **Fanout**. If you already made one for Facebook Pages, you can use that app again.

[Open Meta for Developers](https://developers.facebook.com/apps/creation/)

### 2. Add the permissions

Under **Use cases › Manage everything on your Page › Customize**, add **pages_show_list**, **pages_manage_posts**, **pages_read_engagement** and **business_management**. Without business_management, Meta leaves Pages that a Business portfolio owns out of the Page list.

### 3. Add the redirect URL

Under **Facebook Login › Settings**, paste this into **Valid OAuth Redirect URIs** and save. If you reuse the Facebook Pages app, keep its redirect URL and add this one too.

Copy:

```
https://<your-fanout>/oauth/facebook_business/callback
```

### 4. Copy the app keys

Under **App settings › Basic**, copy the **App ID** and **App secret** into the form below.

### 5. Choose the Business portfolio and its Pages

When you connect, Facebook's login dialog asks which Business portfolios and Pages Fanout may use. Choose the Business portfolio, then tick every Page you want to post to. Each Page becomes its own Account.

## Provider App fields

| Field | Notes |
| --- | --- |
| App ID | Under App settings › Basic. |
| App secret | Secret: stored encrypted, never shown again. |

## Limits

- Up to 63,206 characters a post.
- Up to 10 images, 4.2 MB each.
- One video.
- Fanout waits rather than go over, and tells you why.

## Good to know

- While the app is in Development mode, it needs no App Review: it works for people with a role on the app, so add yourself (and anyone else who connects) under **App roles**.
- A Live app needs Meta's App Review for business_management before people without a role on the app can connect.
- If a Page is missing, connect again and choose it, and its Business portfolio, in the login dialog.

[Facebook Business Pages API documentation](https://developers.facebook.com/docs/pages-api)
