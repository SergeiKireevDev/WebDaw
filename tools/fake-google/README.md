# fake-google

A stand-in for **Google's OAuth 2.0 sign-in** (the authorization-code flow), for demos and
tests of Web DAW. It is a separate program: nothing of it is compiled into the `daw` server, which
only ever talks to "an OAuth provider" at the addresses it is configured with.

> **Demo and test tool only.** There are no passwords: anyone who can reach it can sign in as
> any of its accounts, or add one. Never use it where real sign-in matters.

## What it does

It answers the three endpoints the flow uses, at Google's paths, and checks what Google checks:

| Endpoint | Google's | Checks |
|---|---|---|
| `GET /o/oauth2/v2/auth` | accounts.google.com | `client_id`, `redirect_uri` (allowed list), `response_type=code`; shows a consent page with the accounts as cards and a form to add one |
| `POST /token` | oauth2.googleapis.com | form-encoded `grant_type=authorization_code`, `code` (single use, 10 minutes), `client_id`, `client_secret`, `redirect_uri` |
| `GET /v1/userinfo` | openidconnect.googleapis.com | `Authorization: Bearer <access token>`; answers `{sub, email, email_verified, name, given_name, family_name, picture}` |

Picking an account redirects to `redirect_uri?code=…&state=…`, exactly as Google does.

## Run it

```sh
cargo run --release -p fake-google -- --port 8099 --public-url https://fake.example.com
```

| Flag | Default | |
|---|---|---|
| `--port`, `--host` | `8099`, `127.0.0.1` | where it listens |
| `--public-url` | `http://<host>:<port>` | the address browsers reach it at (for the printed hints) |
| `--client-id`, `--client-secret` | `web-daw-demo`, `web-daw-demo-secret` | the OAuth client it accepts |
| `--redirect-uri` | any http(s) address | comma-separated list of accepted redirect URIs |
| `--users FILE.json` | Ada Lovelace, Alan Turing, Grace Hopper (`@example.com`) | accounts: `[{"email", "name", "picture"?, "email_verified"?}]` |

Then start the server against it. The browser opens the consent page at the fake's public
address; the server calls the token and userinfo endpoints directly:

```sh
daw serve --public-url https://daw.example.com \
  --oauth-client-id web-daw-demo --oauth-client-secret web-daw-demo-secret \
  --oauth-auth-url https://fake.example.com/o/oauth2/v2/auth \
  --oauth-token-url http://127.0.0.1:8099/token \
  --oauth-userinfo-url http://127.0.0.1:8099/v1/userinfo
```

`fake-google` prints these flags for its own settings when it starts.

## In tests

The crate is also a library: `fake_google::router(Config { … })` gives the routes, so a test can
serve them on an ephemeral port and sign in through the real flow (see `tests/api.rs`). A user
with `email_verified: false` exercises the server's refusal of unverified addresses.
