/**
 * API documentation endpoints (#587, #1604).
 *
 * GET /api/docs       - Swagger UI (assets from the unpkg CDN, zero extra dependencies)
 * GET /api/docs/json  - OpenAPI 3.0 spec as JSON (built by src/openapi/build-spec.js)
 * GET /api/docs/yaml  - The same spec as YAML (identical to backend/openapi.yaml)
 *
 * Also mounted at /api/v1/docs.
 */
import crypto from "node:crypto";
import { Router } from "express";
import { getOpenApiSpec } from "../openapi/build-spec.js";
import { toYaml } from "../openapi/schema-tools.js";

export const docsRouter = Router();

const SWAGGER_UI_VERSION = "5";
const CDN = "https://unpkg.com";

/** Raw OpenAPI spec as JSON */
docsRouter.get("/json", (_req, res) => {
  res.json(getOpenApiSpec());
});

/** Raw OpenAPI spec as YAML */
docsRouter.get("/yaml", (_req, res) => {
  res.type("application/yaml").send(`${toYaml(getOpenApiSpec())}\n`);
});

function escapeJsString(value) {
  return JSON.stringify(String(value)).replace(/</g, "\\u003c");
}

/**
 * Swagger UI. helmet() sets a strict default CSP (script-src 'self'), which
 * blocks the CDN bundle and the inline bootstrap script, so this page sends
 * its own policy: CDN assets plus a per-response nonce for the inline script.
 */
docsRouter.get("/", (req, res) => {
  const nonce = crypto.randomBytes(16).toString("base64");
  const specUrl = `${req.baseUrl}/json`;
  const sandboxKey = process.env.API_DOCS_SANDBOX_KEY;

  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      `script-src 'self' ${CDN} 'nonce-${nonce}'`,
      `style-src 'self' ${CDN} 'unsafe-inline'`,
      "img-src 'self' data: https:",
      "connect-src 'self'",
      "font-src 'self' data:",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join("; ")
  );
  res.setHeader("Content-Type", "text/html; charset=utf-8");

  const banner = sandboxKey
    ? `<strong>Sandbox explorer.</strong> Requests are pre-authorised with this deployment's sandbox API key (API_DOCS_SANDBOX_KEY). Only point this at non-production data.`
    : `<strong>Try it out sends real requests.</strong> Use <em>Authorize</em> to supply an <code>x-api-key</code> issued for a non-production environment.`;

  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Stellar Royalty Splitter — API Docs</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="stylesheet" href="${CDN}/swagger-ui-dist@${SWAGGER_UI_VERSION}/swagger-ui.css" />
  <style>
    .docs-banner {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #fff3cd;
      color: #664d00;
      border: 1px solid #ffe08a;
      border-radius: 6px;
      padding: 12px 16px;
      margin: 16px auto;
      max-width: 1460px;
      font-size: 14px;
      line-height: 1.5;
    }
    .docs-banner strong { color: #8a6d00; }
  </style>
</head>
<body>
  <div class="docs-banner" role="note">
    ${banner}
    Raw spec: <a href="${specUrl}">JSON</a> · <a href="${req.baseUrl}/yaml">YAML</a>.
  </div>
  <div id="swagger-ui"></div>
  <script src="${CDN}/swagger-ui-dist@${SWAGGER_UI_VERSION}/swagger-ui-bundle.js"></script>
  <script nonce="${nonce}">
    window.onload = function () {
      var sandboxKey = ${sandboxKey ? escapeJsString(sandboxKey) : "null"};
      window.ui = SwaggerUIBundle({
        url: ${escapeJsString(specUrl)},
        dom_id: "#swagger-ui",
        presets: [SwaggerUIBundle.presets.apis],
        layout: "BaseLayout",
        deepLinking: true,
        persistAuthorization: true,
        onComplete: function () {
          if (sandboxKey) window.ui.preauthorizeApiKey("ApiKeyAuth", sandboxKey);
        },
      });
    };
  </script>
</body>
</html>`);
});
