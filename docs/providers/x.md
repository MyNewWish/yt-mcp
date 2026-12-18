<!-- Generated from the Provider's guide data by `npm run docs`. Edit the Provider module, not this file. -->

# Set up X

Uses your own X developer app; X charges per post from prepaid credits. About 10 minutes.

**Cost:** X's API is pay-per-use: buy credits in the X developer console. A post costs about $0.015, or $0.20 when it contains a link (prices from docs.x.com/x-api/getting-started/pricing; X may change them).

In your Fanout, open **Providers**, then **X**: the wizard shows these steps with your own URLs filled in.

## Steps

### 1. Create an app in the X developer console

Sign in to the **X developer console** with the X account that will own the app, and create a **Project** and an **App** in it. Name it **Fanout**.

[Open the X developer console](https://console.x.com)

### 2. Set up user authentication

In the app, open **User authentication settings › Set up**. Choose **Read and write** permissions and the **Web App, Automated App or Bot** type. Paste this **Callback URI**, and your Fanout address as the **Website URL**.

Copy:

```
https://<your-fanout>/oauth/x/callback
```

### 3. Copy the OAuth 2.0 keys

Under **Keys and tokens › OAuth 2.0 Client ID and Client Secret**, copy both into the form below. X shows the secret only once.

### 4. Add credits

Posting needs prepaid credits: open **Billing** in the console and add some. Without credits X refuses every post.

## Provider App fields

| Field | Notes |
| --- | --- |
| Client ID | OAuth 2.0 Client ID, under Keys and tokens. |
| Client Secret | Secret: stored encrypted, never shown again. OAuth 2.0 Client Secret; shown once when created. |

## Limits

- Up to 280 characters a post.
- Up to 4 images, 15.7 MB each.
- One video, up to 20 minutes.
- 100 posts every 15 minutes per account.
- 10,000 posts a day for your app.
- Fanout waits rather than go over, and tells you why.

[X API documentation](https://docs.x.com)
