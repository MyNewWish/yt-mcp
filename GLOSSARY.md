# Glossary

| Term | Meaning | Avoid |
|---|---|---|
| **Connector** | The module that talks to an outside service: a module implementing the `Connector` interface. yt-mcp has one, YouTube. | provider, platform, integration |
| **Connector App** | The user's own developer app for a Connector (for YouTube, the Google Cloud client ID and secret). | app keys, credentials (alone) |
| **Connection** | One Google sign-in, holding encrypted tokens. It reaches one or more Channels. | account, login, connector |
| **Channel** | One YouTube channel, keyed by its YouTube channel id: what the AI posts to. Listed once however many Connections reach it. May be paused, which hides it from the MCP. | account, profile |
| **Field settings** | Per Channel: which post fields are mandatory (exposed in the MCP) and the defaults for the rest. Title is always mandatory. | |
| **Post** | One video sent to one Channel, uploaded to YouTube through the upload queue (at most two at once). | delivery, publication, job |
| **Attempt** | One try at a Post: the first, and one per Try again; no automatic retries. | |
| **Budget** | How much more of an action (uploads, quota units) the Connector App may use before its limit resets. | quota (except YouTube's own term) |
| **Media** | An uploaded video or image file, stored in the data folder until every Post using it has uploaded. | asset, attachment |
| **Activity** | The record of what the dashboard and each MCP client did. Kept 90 days. | audit log, history (as identifiers) |
| **Activity entry** | One action in the Activity: who (the dashboard or a named MCP client), what and to which target, and whether it worked. | audit record, event |
| **Configuration problem** | An environment variable or the data folder, missing or wrong, named with what to do about it. **Blocking** ones stop the app; **warnings** show in a dashboard banner. | config error, misconfiguration (as identifiers) |
