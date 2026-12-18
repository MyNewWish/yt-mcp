<!-- Generated from the Provider's guide data by `npm run docs`. Edit the Provider module, not this file. -->

# Set up TikTok

Posts videos through your own TikTok app with the Content Posting API; free. About 20 minutes.

In your Fanout, open **Providers**, then **TikTok**: the wizard shows these steps with your own URLs filled in.

## Steps

### 1. Create a TikTok app

Sign in to **TikTok for Developers**, open **Manage apps › Connect an app**, and fill in the app's details. Use your Fanout address for the website and policy links.

[Open TikTok for Developers](https://developers.tiktok.com/apps)

### 2. Add the products

Add **Login Kit** and **Content Posting API**. In Content Posting API, turn on **Direct Post**. Request the scopes **user.info.basic**, **video.upload** and **video.publish**.

### 3. Add the redirect URI

Under **Login Kit › Redirect URI**, add this address.

Copy:

```
https://<your-fanout>/oauth/tiktok/callback
```

### 4. Copy the keys

On the app's page, copy the **Client key** and **Client secret** into the form below. Then submit the app for review; you can connect accounts in **Sandbox** meanwhile.

## Provider App fields

| Field | Notes |
| --- | --- |
| Client key | On the app's page in TikTok for Developers. |
| Client secret | Secret: stored encrypted, never shown again. |

## Limits

- Up to 2,200 characters a post.
- One video, up to 10 minutes.
- 6 posts a minute per account.
- 15 posts a day per account.
- Fanout waits rather than go over, and tells you why.

## Good to know

- Until TikTok audits your app, videos are visible only to their creator (“Only me”), whatever you choose. Audit takes a few days to weeks.
- TikTok photo posts aren't supported: TikTok only fetches photos from a domain you've verified with it.

[TikTok API documentation](https://developers.tiktok.com/doc/content-posting-api-get-started)
