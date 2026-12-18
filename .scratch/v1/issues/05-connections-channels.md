# 05: Connections and Channels

Spec: `../spec.md` ("Schema", "Channel listing"); user stories 9–16.

**What to build:** replace the migrations with a fresh numbered set (nothing is released) holding Connections, Channels (keyed by YouTube channel id), their link table, Posts, Media, Activity and Budgets. Connecting a Google sign-in creates a Connection and lists every Channel it can manage (including Brand Account Channels), linking each one. A Channel reached by several Connections is one Channel; its token comes from the most recently connected Connection that doesn't need reconnecting. Disconnecting deletes the Connection's tokens; Channels nothing else reaches disappear. Dashboard: the Connector App setup (kept from Fanout), a Connections list with connect, reconnect and disconnect, and a Channels page.

**Blocked by:** 04

**Status:** done

- [x] Two Connections reaching the same channel id show one Channel
- [x] Revoking the newest Connection falls back to the older one; when all need reconnecting the Channel is marked
- [x] Disconnecting removes only Channels no other Connection reaches
- [x] Tokens are stored encrypted and never returned by any API or MCP response
- [x] Migrations apply from empty

## Notes

- One fresh migration (`0001_initial.sql`) holds the whole schema; the old numbered set is gone. Posts/Deliveries stay as in Fanout until 08 collapses them.
- Fanout's Account is renamed Channel throughout (code, routes `/api/channels`, the `CONNECTION` Durable Object that serialises renewals per Connection).
- Logins live on `connections`; a Channel's login is computed at read time from its best Connection (newest `connected_at` that's active), so nothing is copied onto `channels`.
- Fallback happens in two places: a refused renewal before a Step marks that Connection and the Step renews through the next one; a refused upload (401) marks the Connection and the Delivery goes again at once with the next one (a `retry` event, not a failure). Only when no Connection works does the Delivery fail with `needs_reconnect`.
- Reconnect: a new sign-in replaces any dead Connection of the same Connector whose Channels it all reaches. Without the Google account id (the scopes don't include it) two live sign-ins can't be told apart, so a plain connect always adds a Connection.
- Expiry warnings and reconnect notices are per Connection now (one notice naming its Channels), keyed by `notifications.connection_id`.
- Channels are no longer disconnected one by one: `DELETE /api/connections/:id` removes a Connection; Channels nothing else reaches go, and their unfinished Deliveries stop.
