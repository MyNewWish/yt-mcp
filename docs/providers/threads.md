<!-- Generated from the Provider's guide data by `npm run docs`. Edit the Provider module, not this file. -->

# Set up Threads

Uses your own Meta app with the Threads use case; free. About 15 minutes.

In your Fanout, open **Providers**, then **Threads**: the wizard shows these steps with your own URLs filled in.

## Steps

### 1. Create a Meta app for Threads

In **Meta for Developers › My Apps › Create app**, choose the use case **Access the Threads API**. Name it **Fanout**.

[Open Meta for Developers](https://developers.facebook.com/apps/creation/)

### 2. Add the permissions

Under **Use cases › Access the Threads API › Customize**, add **threads_basic** and **threads_content_publish**.

### 3. Add the callback URL

In the same place, open **Settings** and paste this into **Redirect Callback URLs**. Fill the uninstall and delete callbacks with the same address.

Copy:

```
https://<your-fanout>/oauth/threads/callback
```

### 4. Add yourself as a tester

Until the app is published, only testers can connect: under **App roles › Roles**, add your Threads account as a **Threads Tester**, then accept the invite in Threads under **Settings › Account › Website permissions**.

### 5. Copy the app keys

Under **Use cases › Access the Threads API › Settings**, copy the **Threads app ID** and **Threads app secret** into the form below.

## Provider App fields

| Field | Notes |
| --- | --- |
| Threads app ID | Not the Meta app ID: the one under the Threads use case's settings. |
| Threads app secret | Secret: stored encrypted, never shown again. |

## Limits

- Up to 500 characters a post.
- Up to 20 images, 8.4 MB each.
- One video, up to 5 minutes.
- 250 posts a day per account.
- Fanout waits rather than go over, and tells you why.

## Good to know

- An unpublished app only posts for its testers. That's fine for your own accounts.

[Threads API documentation](https://developers.facebook.com/docs/threads)
