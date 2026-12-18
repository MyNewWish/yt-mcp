<!-- Generated from the Provider's guide data by `npm run docs`. Edit the Provider module, not this file. -->

# Set up Facebook Pages

Posts to the Facebook Pages you own yourself through your own Meta app; free. About 15 minutes.

In your Fanout, open **Providers**, then **Facebook Pages**: the wizard shows these steps with your own URLs filled in.

## Steps

### 1. Create a Meta app for Pages

In **Meta for Developers › My Apps › Create app**, choose the use case **Manage everything on your Page**. Name it **Fanout**.

[Open Meta for Developers](https://developers.facebook.com/apps/creation/)

### 2. Add the permissions

Under **Use cases › Manage everything on your Page › Customize**, add **pages_show_list**, **pages_manage_posts** and **pages_read_engagement**. For Pages that a Business portfolio (Meta Business Suite) owns, set up **Facebook Business Pages** instead.

### 3. Add the redirect URL

Under **Facebook Login › Settings**, paste this into **Valid OAuth Redirect URIs** and save.

Copy:

```
https://<your-fanout>/oauth/facebook/callback
```

### 4. Copy the app keys

Under **App settings › Basic**, copy the **App ID** and **App secret** into the form below.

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

- While the app is in Development mode, it posts only to Pages of people with a role on the app. Your own Pages are fine.

[Facebook Pages API documentation](https://developers.facebook.com/docs/pages-api)
