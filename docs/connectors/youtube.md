<!-- Generated from the Connector's guide data by `npm run docs`. Edit the Connector module, not this file. -->

# Set up YouTube

Uploads videos to your channels through your own Google Cloud app; free within YouTube's daily quota. About 20 minutes.

In your yt-mcp, open **Connectors**, then **YouTube**: the wizard shows these steps with your own URLs filled in.

## Steps

### 1. Create a Google Cloud project

In the **Google Cloud console**, create a project named **yt-mcp**, then open **APIs & Services › Library** and enable the **YouTube Data API v3**.

[Open the Google Cloud console](https://console.cloud.google.com/projectcreate)

### 2. Set up the consent screen

Open **Google Auth Platform › Branding** and fill in the app name and your email. Under **Audience**, choose **External** and add your Google account as a **test user**.

### 3. Testing or In production

In **Testing**, only test users can connect and YouTube logins **expire after 7 days**: yt-mcp warns you and you reconnect in one click. Choose **Publish app** (In production) to keep logins: Google then shows an **unverified app** warning when you connect, which you can pass by choosing *Advanced › Go to yt-mcp*. Write which one you chose below.

### 4. Create the OAuth client

Open **Clients › Create client**, choose **Web application**, and add this **Authorized redirect URI**. Copy the **Client ID** and **Client secret** into the form below.

Copy:

```
https://<your-yt-mcp>/oauth/youtube/callback
```

## Connector App fields

| Field | Notes |
| --- | --- |
| Client ID | Ends in .apps.googleusercontent.com. |
| Client secret | Secret: stored encrypted, never shown again. |
| Publishing status | Optional. Testing or In production, as on the consent screen's Audience page. Testing logins last 7 days. |

## Limits

- Up to 5,000 characters a post.
- One video.
- 100 uploads a day for your app.
- 10,000 API quota units a day for your app.
- A post that would go over fails before it starts and says when the limit resets.

## Good to know

- In Testing, YouTube logins expire after 7 days; yt-mcp warns you a day ahead and you reconnect.
- Uploads count against your project's daily quota: 100 uploads, and 10,000 units for everything else (a custom thumbnail uses 50). It resets at midnight Pacific time.

[YouTube API documentation](https://developers.google.com/youtube/v3/guides/uploading_a_video)
