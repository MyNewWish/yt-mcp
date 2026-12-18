<!-- Generated from the Provider's guide data by `npm run docs`. Edit the Provider module, not this file. -->

# Set up LinkedIn (personal)

Posts to your own profile through your LinkedIn app with the free Share on LinkedIn product. To post as a Company Page, use LinkedIn Pages. About 10 minutes.

In your Fanout, open **Providers**, then **LinkedIn (personal)**: the wizard shows these steps with your own URLs filled in.

## Steps

### 1. Create a LinkedIn app

Open **LinkedIn Developers › Create app**. LinkedIn asks for a Company Page: pick yours, or create a simple one. The app only posts to *your own* profile.

[Create a LinkedIn app](https://www.linkedin.com/developers/apps/new)

### 2. Add the products

On the app's **Products** tab, request **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect**. Both are approved at once.

### 3. Add the redirect URL

On the **Auth** tab, under **OAuth 2.0 settings**, add this **Authorized redirect URL**.

Copy:

```
https://<your-fanout>/oauth/linkedin/callback
```

### 4. Copy the keys

On the same **Auth** tab, copy the **Client ID** and the **Primary Client Secret** into the form below.

## Provider App fields

| Field | Notes |
| --- | --- |
| Client ID | On the app's Auth tab. |
| Primary Client Secret | Secret: stored encrypted, never shown again. On the app's Auth tab. |

## Limits

- Up to 3,000 characters a post.
- Up to 20 images.
- One video, up to 30 minutes.
- 150 posts a day per account.
- 100,000 posts a day for your app.
- Fanout waits rather than go over, and tells you why.

## Good to know

- LinkedIn logins last about 60 days and most apps can't renew them: Fanout warns you a week before, and you reconnect in one click.

[LinkedIn (personal) API documentation](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin)
