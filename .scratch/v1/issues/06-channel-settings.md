# 06: Channel settings: pause and Field settings

Spec: `../spec.md` ("Field settings"); user stories 17, 21–25.

**What to build:** per Channel, pause and resume, and Field settings: which of title, description, tags, visibility, made for kids, category and custom thumbnail are mandatory (title always is) and a default for each one that isn't. Defaults are validated with the YouTube Connector's own field rules. A Channel settings page in the dashboard.

**Blocked by:** 05

**Status:** done

- [x] Pausing and resuming persist and show in the dashboard
- [x] Title can't be made optional
- [x] A default YouTube would refuse (a 101-character title, `<` in it, tags over 500 characters) is rejected with a field error
- [x] A non-mandatory field without a valid default can't be saved

## Notes

- `PATCH /api/channels/:id` takes `label`, `isPaused` and `fieldSettings`; each change is one `channel_update` Activity entry listing what changed.
- Defaults are checked with the YouTube options schema field by field (`connector.options.shape[key]`), and the description with the Connector's text limit (5,000).
- The title and the custom thumbnail never take a default: the title is always mandatory, and a thumbnail is a file per video (a stored default image would also fight Media cleanup). Thumbnail can still be made mandatory.
- A field that is neither mandatory nor given a default takes the Connector's own default when it has one (visibility public, not made for kids); otherwise it's left out of the upload. So "a non-mandatory field without a valid default" is either filled or refused, never saved invalid.
- The settings page (`/channels/:id`) reuses the composer's options card for the defaults. Not checked in a browser yet; ticket 12's run-through should.
