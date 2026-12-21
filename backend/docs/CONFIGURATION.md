# Configuration

The API reads its configuration through one schema (`src/config/index.js`). Every option below is validated when the server starts, and the server refuses to start if any value is invalid, listing each problem and where the value came from.

## Precedence

Each option is resolved from the first source that sets it:

1. **Environment variable** (including a `.env` file loaded by your process manager)
2. **Database override**, set at runtime through the admin API (runtime options only)
3. **Config file**: the JSON object in `CONFIG_FILE`, or `backend/config.json` when it exists. Unknown keys in the file are rejected.
4. **Built-in default**

Because the environment wins, a runtime override for a key that is also set in the environment is stored but has no effect until the environment variable is removed; the admin API reports this as `shadowedByEnv: true`.

## Options

| Name | Type | Default | Range | Runtime | Description |
| --- | --- | --- | --- | --- | --- |
| `NODE_ENV` | string | `development` | — | no | Runtime environment (development, test, production, ...). |
| `PORT` | integer | `3001` | 1 – 65535 | no | HTTP port the API listens on. |
| `LOG_LEVEL` | one of `error`, `warn`, `info`, `debug` (any case) | `info` | — | no | Minimum log level (case-insensitive). |
| `LOG_RETENTION_DAYS` | integer | `30` | 1 – 3650 | yes | Days application logs are kept before pruning. |
| `DATABASE_PATH` | string | _unset_ | — | no | SQLite database file; when unset, audit.db in the backend folder. |
| `STELLAR_NETWORK` | string | `testnet` | — | no | Stellar network the contracts live on (testnet, mainnet/public, or a network passphrase). |
| `HORIZON_URL` | URL | _unset_ | — | no | Horizon server URL; when unset, the public Horizon for STELLAR_NETWORK. |
| `FRONTEND_ORIGIN` | string | _unset_ | — | no | Allowed CORS origin(s); required in production (see cors-config). |
| `CORS_PREFLIGHT_MAX_AGE` | integer | `86400` | 0 – 86400 | no | Seconds browsers may cache a CORS preflight. |
| `RATE_LIMIT_WINDOW_MS` | integer | `60000` | 1000 – 3600000 | no | Window for the public rate limiter. |
| `RATE_LIMIT_MAX` | integer | `100` | 1 – 1000000 | yes | Requests per window per IP without an API key. |
| `RATE_LIMIT_AUTH_MAX` | integer | `1000` | 1 – 1000000 | yes | Requests per window per API key. |
| `RATE_LIMIT_WRITE_MAX` | integer | `10` | 1 – 100000 | yes | Write requests per window per client. |
| `RATE_LIMIT_READ_MAX` | integer | `30` | 1 – 100000 | yes | Rate-limited read requests per window per client. |
| `RATE_LIMIT_SIMULATE_MAX` | integer | `20` | 1 – 100000 | no | Simulation requests per window per client. |
| `RATE_LIMIT_ADMIN_MAX` | integer | `5` | 1 – 10000 | no | Admin requests per minute per client. |
| `MAX_REQUEST_BODY_SIZE` | size (`10kb`, `1mb`) | `10kb` | — | no | Largest accepted JSON body (e.g. 10kb, 1mb). |
| `REQUEST_TIMEOUT_MS` | integer | `30000` | 1000 – 600000 | no | Time before a request is answered with 503. |
| `KEEP_ALIVE_TIMEOUT_MS` | integer | `35000` | 1000 – 600000 | no | HTTP keep-alive timeout. |
| `HEADERS_TIMEOUT_MS` | integer | `40000` | 1000 – 600000 | no | HTTP headers timeout; must exceed KEEP_ALIVE_TIMEOUT_MS. |
| `SOFT_DELETE_RETENTION_DAYS` | integer | `30` | 30 – 3650 | yes | Days a soft-deleted record stays restorable before it is permanently removed. |
| `ADMIN_ROTATE_TOKEN` | string | _unset_ | — | no | Bearer token for legacy admin endpoints. Never returned by the API. |

`HEADERS_TIMEOUT_MS` must also be greater than `KEEP_ALIVE_TIMEOUT_MS`.

Options read only by a single integration (payment, email, SMS, CRM and secrets providers) are documented with that integration and are not part of this schema.

## Changing configuration at runtime

Options marked **Runtime: yes** can be changed without a redeploy. The rate limiters and log retention read the effective value on every request or run, so a change applies to the next request. All endpoints need an admin bearer token or an admin role.

```http
GET /admin/config
```

Returns every option with its effective value, its source (`env`, `database`, `file` or `default`), type, default and range. Secrets are shown as `[redacted]`.

```http
PUT /admin/config/RATE_LIMIT_MAX
Content-Type: application/json

{ "value": 200, "reason": "Launch traffic" }
```

Validates the value against the schema (400 with the reason when invalid, or when the option is not runtime-changeable) and stores it.

```http
DELETE /admin/config/RATE_LIMIT_MAX
Content-Type: application/json

{ "reason": "Back to normal" }
```

Removes the override, so the value falls back to the config file or the default.

Overrides are stored in the `app_config` table, and every change, with the old value, new value, actor and reason, is appended to `app_config_history`.
