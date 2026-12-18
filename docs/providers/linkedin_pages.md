<!-- Generated from the Provider's guide data by `npm run docs`. Edit the Provider module, not this file. -->

# Set up LinkedIn Pages

Posts as your LinkedIn Company Pages through your own LinkedIn app with the Community Management API, which LinkedIn reviews. About 30 minutes.

In your Fanout, open **Providers**, then **LinkedIn Pages**: the wizard shows these steps with your own URLs filled in.

## Steps

### 1. Create a separate LinkedIn app

Open **LinkedIn Developers › Create app** and link it to your **verified** Company Page; the Page's Super admin confirms the link. Make a new app even if you already have one for LinkedIn (personal): LinkedIn only grants the Community Management API to an app with no other products.

[Create a LinkedIn app](https://www.linkedin.com/developers/apps/new)

### 2. Request the Community Management API

On the app's **Products** tab, request **Community Management API** and fill in the form. LinkedIn reviews it by hand and wants a registered organization behind the Page; approval can take weeks. You start on the **Development** tier, which is enough to post to your own Pages; the **Standard** tier needs a second review with a screen recording.

### 3. Add the redirect URL

On the **Auth** tab, under **OAuth 2.0 settings**, add this **Authorized redirect URL**.

Copy:

```
https://<your-fanout>/oauth/linkedin_pages/callback
```

### 4. Copy the keys

On the same **Auth** tab, copy the **Client ID** and the **Primary Client Secret** into the form below. Then connect: you sign in as yourself, and every Page you administer becomes an Account.

## Provider App fields

| Field | Notes |
| --- | --- |
| Client ID | On the app's Auth tab. |
| Primary Client Secret | Secret: stored encrypted, never shown again. On the app's Auth tab. |

## Limits

- Up to 3,000 characters a post.
- Up to 20 images.
- One video, up to 30 minutes.
- Fanout waits rather than go over, and tells you why.

## Good to know

- Only Pages where you are an administrator or content administrator are connected.
- Community Management apps usually get a refresh token, so logins renew themselves. If yours doesn't, Fanout warns you a week before the 60-day login ends.

[LinkedIn Pages API documentation](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview)
