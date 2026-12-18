# 05: Connections and Channels

Spec: `../spec.md` ("Schema", "Channel listing"); user stories 9–16.

**What to build:** replace the migrations with a fresh numbered set (nothing is released) holding Connections, Channels (keyed by YouTube channel id), their link table, Posts, Media, Activity and Budgets. Connecting a Google sign-in creates a Connection and lists every Channel it can manage (including Brand Account Channels), linking each one. A Channel reached by several Connections is one Channel; its token comes from the most recently connected Connection that doesn't need reconnecting. Disconnecting deletes the Connection's tokens; Channels nothing else reaches disappear. Dashboard: the Connector App setup (kept from Fanout), a Connections list with connect, reconnect and disconnect, and a Channels page.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] Two Connections reaching the same channel id show one Channel
- [ ] Revoking the newest Connection falls back to the older one; when all need reconnecting the Channel is marked
- [ ] Disconnecting removes only Channels no other Connection reaches
- [ ] Tokens are stored encrypted and never returned by any API or MCP response
- [ ] Migrations apply from empty
