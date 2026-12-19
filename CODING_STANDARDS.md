# Coding standards

One style for the whole project: server, dashboard, MCP server and every Connector. Code review checks these rules. Where a rule says "never", there is no exception unless the rule lists one.

## 1. Vocabulary

Use only the terms in `GLOSSARY.md` in identifiers, comments, API paths, UI text and tickets. In particular:

- Say **Connector**, never "provider", "platform" or "integration", for the module that talks to an outside service. "Network" is allowed only in prose about the outside service ("the network's API").
- Say **Channel** for one YouTube channel, never "account" or "profile".
- Say **Connection** for one Google sign-in, never "account" or "login" as an identifier.
- Say **Post** for one video sent to one Channel, and **Attempt** for one try at it. There is no Delivery.

## 2. Names

### Casing

| Kind | Style | Example |
|---|---|---|
| Types, interfaces, classes | PascalCase noun | `PostDetail`, `ConnectorError` |
| Functions, methods | camelCase, starts with a verb | `buildMcpTools`, `exchangeCode` |
| Variables, fields, parameters | camelCase noun | `createdAt`, `channelIds` |
| Module-level constant values | SCREAMING_SNAKE | `MEDIA_RETENTION_MS`, `MAX_UPLOAD_BYTES` |
| String values of enums and codes | lower snake_case | `"manual_retry"`, `"needs_reconnect"` |
| Files | kebab-case, one concept per file | `rate-limit.ts` |
| MCP tool names | snake_case `verb_noun` (MCP convention) | `create_post` |
| API paths | lower-case plural nouns, kebab-case for several words, camelCase params | `/api/posts/:postId/retry`, `/api/mcp-clients` |

Names from an outside protocol keep their original spelling (`readOnlyHint` in MCP annotations, `client_id` in OAuth requests). Convert them at the edge; they never spread inward.

### Ids

- Every id is a branded type named `<Entity>Id` (`PostId`, `McpClientId`).
- The one exception is `ConnectorId`: a plain lower-case slug that a Connector module declares, so adding a Connector never edits a shared type.

### Booleans

A boolean reads as a yes/no question and starts with one of `is`, `has`, `can`, `needs`, `allows`, `should`: `isRetryable`, `needsReconnect`, `allowsMixedMedia`, `shouldCopyMedia`. Never a bare adjective such as `retryable`, `secret` or `optional`.

### Units

- Times are epoch milliseconds (`Millis`) and end in `At`: `createdAt`, `publishedAt`, `reconnectAt`.
- Durations end in their unit: `Ms` by default (`windowMs`, `retryAfterMs`). A whole user-facing unit is spelled out (`reconnectInDays`, `estimatedMinutes`).
- Sizes end in `Bytes`: `sizeBytes`, `maxBytes`.
- URLs end in `Url`: `callbackUrl`, `thumbnailUrl`.
- Counts end in `Count`: `attemptCount`, `channelCount`.

### Collections

- Arrays are plural: `channelIds`, `posts`.
- Maps keyed by id are `<thing>By<Key>`: `optionsByConnector`.
- Lists of allowed string values are `as const` arrays named in plural SCREAMING_SNAKE, with the type derived from them: `POST_STATUSES` and `PostStatus = (typeof POST_STATUSES)[number]`. Never write the same list twice.

### Type suffixes

Each suffix means one thing. Don't invent others such as `Info`, `Data` or `DTO`.

| Suffix | Meaning |
|---|---|
| *(none)* | The domain entity as everyone may see it: `Post`, `Channel`. |
| `Record` | The server's full entity, including secrets: `ConnectionRecord`. Never sent to a client. |
| `Summary` | One item in a list response: `PostSummary`. |
| `Detail` | The response for one entity with its related data: `PostDetail`. |
| `Input` | What a caller sends to create or change something: `PostInput`. |
| `Context` | Values handed to a Connector method: `ConnectorContext`. |
| `Schema` | A Zod schema value: `fieldSettingsSchema`. Its type is `z.output<typeof fieldSettingsSchema>`. |
| `Row` | A database row exactly as stored (snake_case columns, JSON as text): `PostRow`. Server only; never sent to a client. |

## 3. Shapes

- Use `interface` for object shapes and `type` for unions, aliases and mapped types.
- **Outputs** (domain entities, API responses, Connector results) always have every key. A missing value is `null`, never an optional `?`.
- **Inputs** (request bodies, tool inputs, Connector configuration) use `?` for values a caller may leave out, never `| null`.
- If the same three or more fields appear together in two places, give them a name and reuse it (`ConnectorContext`, `ErrorTraits`).
- A response that is the same shape as another reuses it. Never redefine it.
- Constructors with more than one optional setting take an options object, never positional booleans: `new ConnectorError(message, { isRetryable: true })`.

## 4. API

- **One contract**: the dashboard's internal API and the MCP tools use the same `Input`, `Summary` and `Detail` types. MCP results are never a different shape.
- **Paths**: `/api/<collection>`, `/api/<collection>/:<entity>Id`, and an action as a POST to a verb sub-path (`/retry`, `/duplicate`). No verbs in collection names.
- **Methods**: GET reads, POST creates or runs an action, PATCH changes only the fields sent, PUT replaces a whole sub-resource, DELETE removes. A successful DELETE returns 204 with no body.
- **Bodies** are JSON objects in camelCase. Times are `Millis` numbers in the internal API. MCP takes ISO 8601 with `Z` or an offset, because agents write dates as text.
- **Lists** return `Page<T>` (`items`, `nextCursor`), even when they don't page yet.
- **Errors** return `ApiError` with a snake_case `code` from `API_ERROR_CODES` and a plain-words `message`. The HTTP status matches the code (validation 400, unauthenticated 401, forbidden 403, not_found 404, conflict 409, rate_limited 429).
- When a request can't succeed until the user acts in a browser, it returns `NeedsBrowser` with a dashboard URL. It never fails silently.

## 5. Connectors

- A Connector talks only to its network. Budgets, refresh timing, claiming a Post so it never uploads twice, and media cleanup belong to the upload queue (`worker/scheduler/`). There are no automatic retries.
- Every network call goes through the `fetch` in the context, never the global `fetch`.
- A Connector reports a known failure by throwing `ConnectorError`. Any other thrown error counts as a network failure.
- A field a Channel marks mandatory has **no default**: the MCP schema requires it, the dashboard never pre-fills it, and the server rejects a Post that leaves it empty. Every other field takes the Channel's default.

## 6. Comments and docs

- Every export has a one-sentence JSDoc saying what it is or why it exists, in plain words.
- Comments explain *why*, not *what* the next line does.
- Link the source of any number that comes from a network's rules, in the field's `source` or a comment.

## 7. Modules

- Named exports only, no default exports, except where a tool requires one: the app entry (`worker/index.ts`), the Vite and Vitest configs, and module declarations for bundled files (`*.sql`).
- `import type` for imports used only as types.
- No barrel re-exports except one `index.ts` per package.
- A file that changes for two unrelated reasons is split.

## 8. License header

Every source file starts with this header, before anything else (a shebang line, when there is one, stays first):

```ts
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>
```

- "Source file" means every file we write that runs or builds: `.ts`, `.tsx`, `.js`, `.mjs`, `.css`, `.sql` (migrations) and config written as code (`vite.config.ts`, `vitest.config.ts`). Use the file type's comment syntax (`/* … */` in CSS, `--` in SQL).
- Not: JSON, Markdown, lock files, generated files, or files copied in under another license (those keep their own header).
- The year is the year the file was first written; never update it in bulk.
- A check in `npm run lint` fails the build when a source file lacks the header.
