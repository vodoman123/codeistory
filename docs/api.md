# What a change does to the API

`cis change`, and **This change** in `cis serve`, compare each endpoint with the main branch's version and say what a
caller would notice:

```
GET /api/rooms
  capacity is gone (number)
      read on main by the / screen, pages/index.tsx:7 (no longer)
  priceCents is new (number)
  can now answer 401 "sign in"
  now reads the authorization header
```

Nothing to set up, and none of the app's code runs. TypeScript works out the types, in plain JavaScript too.

## What's read

- **Endpoints** added and removed, in every language codeistory finds endpoints in.
- **Fields** of each answer: gone, new, of another type, sometimes missing, or with other allowed values.
- **Refusals**: statuses, and the words of an error when they're written in the code, also when they come from a list kept in
  a constant or are one of two. When some of the sentences can't be told, none are listed: it would read as all of them.
- **Input**: fields of the body, the address's query, and headers.

From code: Express, Fastify and Hono routes, Next.js route files and API pages, and Remix loaders and actions, following
calls into the repo's own functions. From an OpenAPI or Swagger file (`openapi.yaml`, `swagger.json`): any endpoint it
declares. That's how Python, Swift and Kotlin endpoints are read.

## Who uses it

- **Called from**: the endpoint's path in a call, in any language.
- **Read by**: for a field that's gone or different, the lines that read it on the main branch, and whether the file
  still names it.

Callers outside the repo can't be seen, so it never says that a change is safe, or that it breaks someone.

## What isn't read

Never counted as the same. It's listed as not read, with the reason:

- Serverless functions, procedures (tRPC), and answers with no type to read (`any`).
- Python, Swift and Kotlin without an OpenAPI file.

And for an endpoint that reads the same, these can still differ:

- **The values.** A list that leaves some items out has the same fields. A test for a criterion catches that.
- **Checks made before the endpoint's own code**, such as sign-in for the whole app, and how a header is checked.
- **An OpenAPI file that's out of date.** Write it again when the code changes.
