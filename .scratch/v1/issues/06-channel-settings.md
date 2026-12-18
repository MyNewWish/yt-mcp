# 06: Channel settings: pause and Field settings

Spec: `../spec.md` ("Field settings"); user stories 17, 21–25.

**What to build:** per Channel, pause and resume, and Field settings: which of title, description, tags, visibility, made for kids, category and custom thumbnail are mandatory (title always is) and a default for each one that isn't. Defaults are validated with the YouTube Connector's own field rules. A Channel settings page in the dashboard.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] Pausing and resuming persist and show in the dashboard
- [ ] Title can't be made optional
- [ ] A default YouTube would refuse (a 101-character title, `<` in it, tags over 500 characters) is rejected with a field error
- [ ] A non-mandatory field without a valid default can't be saved
