# Glance for Tapo

Self-host a browser viewer for compatible Tapo cameras with Cloudflare Workers and D1.

**Before you start**, install Node.js 24 and npm. To sign in, you need a camera account and must supply your own authorized TP-Link client credentials. This repository does not include those credentials. This project is independent of TP-Link and uses undocumented services that may change.

## Install with Portainer

Runs on your own Docker host at port `3002`, without a Cloudflare account.

1. **Stacks › Add stack › Repository**
   - Repository URL: `https://github.com/KiwiSin/glance-for-tapo`
   - Repository reference: `refs/heads/main`
   - Compose path: `docker-compose.yml`
2. If the image is private, add **Registries › GitHub (ghcr.io)** with a token that has `read:packages`.
3. Add `TAPO_ACCESS_KEY`, `TAPO_SIGNING_SECRET`, `USER1_NAME`, `USER1_PASSWORD`, `USER2_NAME` and `USER2_PASSWORD` as environment variables (see [.env.example](.env.example)).
4. Deploy, then open `https://<docker-host>:3002/app/`. The certificate is self-signed, so accept the browser warning. Installing as an app needs a trusted certificate, through a reverse proxy.

Behind a reverse proxy, forward to `https://<docker-host>:3002` (not `http`), keep the original `Host` header and turn on WebSocket support.

### Login and port forwarding

The stack has its own login for two users. Sessions last 7 days and end when the container restarts. Sign out at `/auth/logout`. Five wrong passwords from one address block it for 15 minutes.

Forward your router's port to `3002` on the Docker host. With the self-signed certificate a browser cannot tell your server from an impostor, so for internet use a reverse proxy with a real certificate is strongly recommended. To change a password, update the variable and redeploy.

Pushing to `main` builds `ghcr.io/kiwisin/glance-for-tapo:latest`. In Portainer, **Pull and redeploy** to update.

## Run locally

1. Run `npm ci` from the repository root.
2. Create `site/.dev.vars` with your client credentials. Keep this file private. Neither value is your account password. Authorized browsers receive the access key ID with each signature. The signing secret stays on the Worker.

   ```dotenv
   TAPO_ACCESS_KEY=
   TAPO_SIGNING_SECRET=
   ```

3. Run `npm start` and open the local URL Wrangler prints. The Worker creates its D1 tables on first use.

## Deploy a private instance

Use a Workers Paid plan and a dedicated hostname in a domain you manage on Cloudflare. **Set up [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) before connecting the hostname.** Glance relies on Access to protect the viewer, relay and signing endpoints.

In Zero Trust, open **Access controls → Applications** and create a self-hosted application for the entire hostname (for example, `cameras.example.com`). Leave the path blank and add an Allow policy limited to your household or organization. Keep `workers_dev` and `preview_urls` disabled and remove any unprotected routes on existing deployments.

From the repository root run

```sh
npm ci
npm run build
cd site
npx wrangler login
cp wrangler.jsonc wrangler.local.jsonc
npx wrangler d1 create glance-community
```

In `wrangler.local.jsonc`, replace the all-zero database ID with the returned ID. Add this top-level property before `"d1_databases"`, using the exact hostname you protected above. Leave the tracked template unchanged.

```jsonc
"routes": [{ "pattern": "cameras.example.com", "custom_domain": true }],
```

Deploy from `site/` with the local configuration.

```sh
npx wrangler deploy --config wrangler.local.jsonc
```

Before adding secrets, open `/app/`, `/app/application-signature` and `/app/relay/` on that hostname in a signed-out private window. Each must show an Access login or denial. If you see Glance or a response from the Worker, fix the policy first. Then set the credentials from `site/`.

```sh
npx wrangler secret put TAPO_ACCESS_KEY --config wrangler.local.jsonc
npx wrangler secret put TAPO_SIGNING_SECRET --config wrangler.local.jsonc
```

Open `/app/` over HTTPS. Signing out clears the Glance session in this browser. It does not end your Cloudflare Access session or revoke your TP-Link token. Snapshots and recordings remain in that browser until you delete them or clear site data. Use separate browser profiles on shared devices.

## Report a security issue

Email [hi@glancefortapo.com](mailto:hi@glancefortapo.com) with a brief description and the affected version. Omit credentials, tokens, camera footage and other private data.

## License

Glance for Tapo is available under the [MIT License](LICENSE). [Third-party software](site/public/THIRD-PARTY-NOTICES.txt) and [Geist fonts](docs/Geist-LICENSE.txt) retain their own licenses.
