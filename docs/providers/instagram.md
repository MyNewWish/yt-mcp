<!-- Generated from the Provider's guide data by `npm run docs`. Edit the Provider module, not this file. -->

# Set up Instagram

Posts to a professional (Business or Creator) account through your own Meta app; free. About 15 minutes.

In your Fanout, open **Providers**, then **Instagram**: the wizard shows these steps with your own URLs filled in.

## Steps

### 1. Make the account professional

In the Instagram app, open **Settings › Account type and tools** and switch to a **Business** or **Creator** account. Personal accounts can't post through the API.

### 2. Create a Meta app for Instagram

In **Meta for Developers › My Apps › Create app**, choose the use case **Manage messaging & content on Instagram**. Name it **Fanout**.

[Open Meta for Developers](https://developers.facebook.com/apps/creation/)

### 3. Set up Instagram business login

Under **Use cases › Instagram API › API setup with Instagram login**, open **Set up Instagram business login** and paste this as the **Redirect URL**.

Copy:

```
https://<your-fanout>/oauth/instagram/callback
```

### 4. Add your account as a tester

Under **App roles › Roles**, add your Instagram account as an **Instagram Tester**, then accept the invite in Instagram under **Settings › Website permissions › Tester invites**.

### 5. Copy the app keys

On the same API setup page, copy the **Instagram app ID** and **Instagram app secret** (not the Meta app's) into the form below.

## Provider App fields

| Field | Notes |
| --- | --- |
| Instagram app ID | Under API setup with Instagram login; not the Meta app ID. |
| Instagram app secret | Secret: stored encrypted, never shown again. |

## Limits

- Up to 2,200 characters a post.
- Up to 20 images, 8.4 MB each.
- One video, up to 15 minutes.
- 100 posts a day per account.
- Fanout waits rather than go over, and tells you why.

## Good to know

- An app in Development mode only posts for its testers. That's fine for your own accounts.

[Instagram API documentation](https://developers.facebook.com/docs/instagram-platform)
