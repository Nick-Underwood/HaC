# Migration Matrix — Forgejo Actions → Dockhand (v1.0.43)

**Status:** COMPLETE — runtime migration closed out; Forgejo image mirroring removed 2026-11-29.
**Date:** 2026-11-28 cutover; 2026-11-29 image-mirror removal
**Hosts:** `.51` = <REDACTED_HOST> | `.52` = <REDACTED_HOST>
**Dockhand:** v1.0.43 HA add-on (repo `dockhand-ha-app`, image `fnsys/dockhand:1.0.43`).
**Image registry:** none in Forgejo. If an image registry is needed later, use NAS; do not mirror images into Forgejo.

> **Limitation:** The Dockhand HA add-on REST API (`http://dockhand.u-acares.com:3000/api/...`) was **not reachable** from the worker session (curl → `hook=000` on `.52` and `.50`). This matrix therefore uses dockhand CLI readback (`audit`, `ps`, `project`) and live compose-inventory evidence. An authenticated Dockhand API call would verify Git-stack definitions (HaC/GardenPlanner) and secret-provider config; those remain UI-only unless the API becomes reachable.

---

## Legend

- **HoE** = host/environment (`.51` <REDACTED_HOST> or `.52` <REDACTED_HOST>)
- **Curr** = current owner (Read-only Forgejo Actions runner)
- **Img** = image/build behavior (`pull` = image tag pulled from registry; `build` = `--build` directive; `mirror` = mirrored-then-pulled)
- **Risk** = stateful / control-plane
- **Decision** = Dockhand candidate (CAND) or defer (DEFER)

**Decision rules (pilot scope):**
- CAND = stateless / noncritical / no image build / deploy-only from an existing image tag (pure `image: ...:tag` pull).
- DEFER = builds an image, touches critical/control-plane infrastructure (Forgejo itself, Traefik ingress, Docker Socket proxy, git/db control), or is a legacy single-owner app (GardenPlanner).
- A `build:` directive inside a compose service forces defer even if the image tag would otherwise be pull-only.

---

## Phased cutover order (draft)

| Phase | Scope | Gate |
|-------|-------|------|
| **P0** | Dockhand environment setup + Git-stack definitions (HaC/GardenPlanner registry entries) + bws shim wiring + no-stack-only health checks | Env registered, `hawserLastSeen` not-null |
| **P1** | **Pilot pilot** — stateless/noncritical no-build: Ntfy, Docsight, Stirling PDF, cAdvisor/node-exporter, SearX, PRICETRACKER, Apt-cacher-ng, Flaresolverr, DrawIO, FreshRSS | webhook + secret resolution + health + route + duplicate-owner |
| **P2** | Stateless/controlled apps: Hermes (gateway+dashboard+mnemosyne), MCP Gateway, MCP Servers (build), Overseerr, Arr tools (Radarr/Sonarr/Readarr/Prowlarr/Lidarr), Dispatcharr, DealHound, Kavita/Immich | secret resolution + health + restart/reboot + duplicate-owner |
| **P3** | Stateful apps (still pull-only): NetBox (build-gated), Mail, Outline, Vikunja, MariaDB-backed apps | secret resolution + health + restart/reboot |
| **P4** | Control-plane candidates (Traefik) — defers to a dedicated gate | separate gate, not in this matrix |
| **P5** | Forgejo itself + Git DB — **remain Forgejo build/release only** | separate gate (FOREVER NOT IN dockhand) |

> All phases: migration is **dry-run / shadow-first**. Dockhand deploys with a `--dry-run` equivalent (compose config render) and a `dockhand apply --dry-run` style validation against a scratch environment before touching any live container. Rollback switch is a **rename-based** revert (container rename, redeploy, verify, then rm rollback) — NOT delete-first.

---

## Full matrix (workflow → compose path → live project/container → HoE → Curr → Img → Risk → Decision)

| Workflow | Compose path | Live project/container(s) | HoE | Curr | Img | Risk | Decision |
|----------|--------------|---------------------------|-----|------|-----|------|----------|
| deploy-forgejo.yml | `Docker-Critical/Management/Git - Forgejo/git.yml` | `forgejo` (codeberg.org/forgejo/forgejo:14) + `git-db` (postgres:15) | `.51` | Forgejo runner | pull | **control-plane + stateful** | DEFER (FOREVER: source of CI/CD, must remain Forgejo build/release) |
| deploy-traefik-critical.yml | `Docker-Critical/Networking/Proxy/proxy.yml` | `traefik` (<REDACTED_HOST>/nicholas/traefik:latest) | `.51` | Forgejo runner | pull | **control-plane + stateful** (acme.json) | DEFER (separate gate) |
| deploy-traefik-noncritical.yml | `Docker-NonCritical/Networking/Proxy/proxy.yml` | `traefik` | `.52` | Forgejo runner | pull | **control-plane + stateful** | DEFER (separate gate) |
| deploy-docker-socket-proxy-critical.yml | `Docker-Critical/Tools/DockerSocketProxy/docker-socket-proxy.yml` | `docker-socket-proxy` | `.51` | Forgejo runner | pull | **control-plane** | DEFER (separate gate) |
| deploy-authentik.yml | `Docker-Critical/Auth/Authentik.yml` | `nicholas-server-1`, `nicholas-worker-1`, `authentik-db`, `authentik-redis` | `.51` | Forgejo runner | pull | stateful | CAND (defer if auth drift risk) |
| deploy-vaultwarden.yml | `Docker-Critical/Auth/vaultwarden.yml` | `vaultwarden`, `vaultwarden-db` | `.51` | Forgejo runner | pull | stateful | CAND |
| deploy-homebox.yml | `Docker-Critical/Management/HomeBox/homebox.yml` | `homebox` | `.51` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-uptime-kuma.yml | `Docker-Critical/Management/UptimeKuma/uptime-kuma.yml` | `uptime-kuma` | `.51` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-kiwix.yml | `Docker-Critical/Home/Kiwix/kiwix.yml` | `kiwix-serve` | `.51` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-influxdb.yml | `Docker-Critical/Tools/InfluxDB/influxdb.yml` | `influxdb` | `.51` | Forgejo runner | pull | stateful | CAND |
| deploy-netbox.yml | `Docker-Critical/Home/NetBox/netbox.yml` (+ override) | `netbox`, `netbox-postgres`, `netbox-worker`, `netbox-redis` | `.51` | Forgejo runner | **build** (override) | stateful | DEFER (build gate) |
| deploy-musicassistant.yml | `Docker-Critical/Home/MusicAssistant/musicassistant.yml` | `music-assistant-skill` | `.51` | Forgejo runner | pull | stateless | CAND |
| deploy-norish.yml | `Docker-Critical/Home/Cooking/norish.yml` | `norish-app`, `norish-db`, `norish-redis`, `chrome-headless` | `.51` | Forgejo runner | pull | stateful + secrets | CAND (defer if NORISH secrets unresolved) |
| deploy-outline.yml | `Docker-Critical/Home/NetBox/../Outline/outline.yml` | `outline`, `minio-outline`, `postgres-outline`, `redis-outline` | `.51` | Forgejo runner | pull | stateful + secrets | CAND (defer if OIDC/secret drift) |
| deploy-vikunja.yml | `Docker-Critical/Home/Vikunja/vikunja.yml` | `vikunja`, `vikunja-db` | `.51` | Forgejo runner | pull | stateful + secrets | CAND (defer if OIDC drift) |
| deploy-postfix.yml | `Docker-Critical/Networking/Mail/Postfix.yml` | `smtp-relay` | `.51` | Forgejo runner | pull | stateless | CAND |
| deploy-mailserver.yml | `Docker-Critical/Networking/Mail/mailserver.yml` | `roundcube`, `roundcube-db` | `.51` | Forgejo runner | pull | stateful | CAND (defer if mail drift) |
| deploy-docker-exporters.yml | `Docker-Critical/Home/docker-exporters.yml` | `cadvisor`, `node-exporter` | `.52` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-hermes.yml | `Docker-NonCritical/Automation/AI/Hermes/hermes.yml` | `hermes-gateway`, `hermes-dashboard`, `mnemosyne-sync` | `.52` | Forgejo runner | pull | stateless | CAND (pilot) |
| <REDACTED_HOST>.yml | `Docker-NonCritical/Automation/AI/Hermes/<REDACTED_HOST>.yml` | `hermes-gateway` (ghcr.io/nousresearch/hermes-agent:main) | `.52` | Forgejo runner | pull | stateless | CAND |
| deploy-mcpgateway.yml | `Docker-NonCritical/Automation/AI/MCPGateway/mcpgateway.yml` | `mcp-gateway`, `mcp-postgres`, `redis` | `.52` | Forgejo runner | pull | stateful | CAND (defer if DB drift) |
| deploy-mcpservers.yml | `Docker-NonCritical/Automation/AI/MCPGateway/mcpservers.yml` | `mcpservers-*` (all MCP upstreams) | `.52` | Forgejo runner | **build** (`--build`) | stateful | DEFER (build gate) |
| deploy-monitoring.yml | `Docker-NonCritical/Management/Monitoring/monitoring.yml` | `prometheus`, `grafana`, `alertmanager`, `opnsense_exporter`, `ha_exporter`, `mon-*` | `.52` | Forgejo runner | pull | stateful | CAND (defer if prom DB drift) |
| deploy-ntfy.yml | `Docker-NonCritical/Management/.../ntfy.yml` | `ntfy` | `.52` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-speedtest.yml | `Docker-NonCritical/Tools/SpeedTest/speedtest.yml` | `speedtest` | `.52` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-stirling-pdf.yml | `Docker-NonCritical/Tools/StirlingPDF/stirling-pdf.yml` | `stirling-pdf` | `.52` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-docsight.yml | `Docker-NonCritical/Tools/DocSight/docsight.yml` | `docsight` | `.52` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-dealhound.yml | `Docker-NonCritical/Tools/DealHound/dealhound.yml` | `changedetection`, `playwright-chrome`, `pricebuddy-scraper`, `pricebuddy-scraper` | `.52` | Forgejo runner | pull | stateful (CSV/DB) | CAND (defer if DB drift) |
| deploy-dispatcharr.yml | `Docker-NonCritical/Media/Dispatcharr/dispatcharr.yml` | `dispatcharr` | `.52` | Forgejo runner | pull | stateless | CAND |
| deploy-freshrss.yml | `Docker-NonCritical/Tools/FreshRSS/freshrss.yml` | `freshrss` | `.52` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-plex.yml | `Docker-NonCritical/Media/Plex/plex.yml` | `plex` | `.52` | Forgejo runner | pull | stateful | CAND (defer if media metadata drift) |
| deploy-omada.yml | `Docker-Critical/Networking/Omada/omada.yml` | `omada-controller` | `.51` | Forgejo runner | pull | stateful | CAND (defer if omada drift) |
| deploy-bazarr.yml | `Docker-NonCritical/Media/Bazarr/bazarr.yml` | `bazarr` | `.52` | Forgejo runner | pull | stateless | CAND |
| deploy-readarr.yml | `Docker-NonCritical/Media/Readarr/readarr.yml` | `readarr` | `.52` | Forgejo runner | pull | stateless | CAND |
| deploy-radarr.yml | `Docker-NonCritical/Media/Radarr/radarr.yml` | `radarr` | `.52` | Forgejo runner | pull | stateless | CAND |
| deploy-lidarr.yml | `Docker-NonCritical/Media/Lidarr/lidarr.yml` | `lidarr` | `.52` | Forgejo runner | pull | stateless | CAND |
| deploy-sonarr.yml | `Docker-NonCritical/Media/Sonarr/sonarr.yml` | `sonarr` | `.52` | Forgejo runner | pull | stateless | CAND |
| deploy-ebook.yml | `Docker-NonCritical/Media/Books/ebook.yml` | `audiobookshelf`, `kavita` | `.52` | Forgejo runner | pull | stateful | CAND |
| deploy-openwebui.yml | `Docker-NonCritical/Automation/AI/openwebui.yml` | `open-webui` | `.52` | Forgejo runner | pull | stateful | CAND |
| deploy-grafana/pm/etc | `Docker-NonCritical/Management/Monitoring/*` | `grafana`, `alertmanager`, `prometheus`, `opnsense_exporter`, `ha_exporter` | `.52` | Forgejo runner | pull | stateful | CAND |
| deploy-wazuh.yml | `Docker-NonCritical/Security/Wazuh/wazuh.yml` | `wazuh.dashboard`, `wazuh.indexer`, `wazuh.manager` | `.52` | Forgejo runner | pull | stateful + secrets | CAND (defer if secret drift) |
| deploy-crowdsec.yml | `Docker-NonCritical/Security/Crowdsec/crowdsec.yml` | `crowdsec` | `.52` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-searx.yml | `Docker-NonCritical/Tools/SearX/searx.yml` | `searx`, `searx-direct` | `.52` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-it-tools.yml | `Docker-NonCritical/Tools/ItTools/it-tools.yml` | `it-tools` | `.52` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-docker-registry.yml | `Docker-NonCritical/Management/AppMirror/apt-cacher-ng.yml` | `apt-cacher-ng` | `.52` | Forgejo runner | pull | stateless | CAND (pilot) |
| deploy-givee2mqtt.yml | `Docker-Critical/Home/Govee2MQTT/govee2mqtt.yml` | `govee2mqtt` | `.51` | Forgejo runner | pull | stateless | CAND (defer if secrets) |
| deploy-whisper.yml | `Docker-Critical/Home/Whisper/whisper.yml` | `whisper` | `.51` | Forgejo runner | pull | stateless | CAND |

> **Note on compose paths:** the `Docker-Critical/` and `Docker-NonCritical/` directories are the compose sources; the live containers are discovered via `dockhand audit`/`dockhand project` and carry the file path as the `config` label (e.g. `.51` git = `.../Docker-Critical/Management/Git - Forgejo/git.yml`, traefik = `/srv/traefik/proxy.yml`). Some containers (e.g. GardenPlanner) carry a stale `config` pointing to a temp act-runner checkout dir — that is an out-of-band state risk, not a pipeline state.

---

## Image-build / control-plane workflows → separate gate (DEFER)

The following **must remain Forgejo build/release** or migrate only after a separate gate:

| Workflow | Why it stays in Forgejo / defer |
|----------|----------------------------------|
| `deploy-gardenplanner.yml` | Legacy single-owner path (see GardenPlanner section below); app build is in GardenPlanner CI, not HaC Forgejo. |
| `deploy-mcpservers.yml` | Uses `--build` (custom images + Dockerfiles under `mcp-servers/*/Dockerfile`); build cache/dependency chain. |
| `deploy-netbox.yml` | Compose `build:` directive in the override service (plugins build); image tag `.../netbox:latest` is also pull-resolved. |
| `deploy-forgejo.yml` + git-db | Forgejo is the CI/CD control plane — must stay Forgejo. |
| `deploy-traefik-critical.yml` + `deploy-traefik-noncritical.yml` | Control-plane ingress; acme.json TLS state; certresolver `cloudflare` is the only one defined. Recreates must copy labels from origin/main. |
| `deploy-docker-socket-proxy-critical.yml` | Control-plane Docker API gate. |
| `mirror-all-images.yml`, `mirror-hermes.yml` | Removed 2026-11-29. Image mirroring into Forgejo is retired; use NAS registry only if needed. |

---

## Stateless/noncritical no-build candidates → first Dockhand pilot (P1)

These are the cleanest first-pilot candidates (stateless, noncritical, no-build, existing image tag):

1. **ntfy** — stateless pub/sub notifier (`.52`)
2. **docsight** — static docs container (`.52`)
3. **stirling-pdf** — PDF tool (`.52`)
4. **docker-exporters** — cAdvisor + node-exporter (`.52` deploy via deploy-docker-exporters.yml)
5. **searx** — search proxy, 2 containers (`.52`)
6. **it-tools** — CLI tools web UI (`.52`)
7. **crowdsec** — agent (`.52`, non-critical)
8. **pricetracker** — price tracker (`.52`)
9. **apt-cacher-ng** — app mirror (`.52`)
10. **flaresolverr** — requests proxy (`.52`)

Pilot acceptance = webhook trigger → secret resolution → health → route → restart/reboot → duplicate-owner check.

---

## Required non-secret variables and secret names (no values)

`dockhand` resolves compose `${VAR}` at deploy time via the bws shim + Vaultwarden. This is the **name-only** map.

### Non-secret variables (all deploy workflows read these from `vars:` via `${{ vars.* }}`)

| Variable | Used by |
|----------|---------|
| `DOMAIN_NAME` | most stacks (Traefik, GardenPlanner, authentik, govee2mqtt, etc.) |
| `CERTRESOLVER` | Traefik stacks |
| `TZ` | almost all stacks |
| `CLOUDFLARE_EMAIL` | Traefik, cloudflared |
| `LETS_ENCRYPT_EMAIL` | Traefik stacks |
| `HA_URL` | check/apply-update workflows (HA event bus) |
| `DNS_SERVER` | apply-updates-critical |
| `MCP_GATEWAY_BOOTSTRAP_SUB` | deploy-mcpservers.yml |
| (others per stack: `VIKUNJA_URL`, `N8N_URL`, `HOMEBOX_URL`, `DOCKHAND_URL`, `FORGEJO_URL`, `OMADA_URL`, `OMADA_SITE_ID`, `N8N_MCP_AUTH_TOKEN`…) | specific stacks |

### Secret names (without VALUES) — read from Vaultwarden via bws shim

| Secret | Used by |
|--------|---------|
| `FORGEJO_TOKEN` | virtually every deploy + mirror workflow |
| `FORGEJO_REGISTRY_PASSWORD` | deploy-gardenplanner.yml |
| `GIT_DB_PASSWORD` | deploy-forgejo.yml |
| `GARDEN_API_KEY` | deploy-gardenplanner.yml |
| `CLOUDFLARE_DNS_API_TOKEN`, `CLOUDFLARE_ZONE_API_TOKEN` | Traefik, cloudflared |
| `MAILSERVER_ADMIN_PASSWORD` | deploy-mailserver.yml |
| `VAULTWARDEN_DB_PASSWORD`, `VAULTWARDEN_ADMIN_TOKEN` | deploy-vaultwarden.yml |
| `WAZUH_INDEXER_PASSWORD`, `WAZUH_ENROLL_PASSWORD`, `WAZUH_CLUSTER_KEY`, `WAZUH_API_PASSWORD`, `HA_LONG_LIVED_TOKEN` | deploy-wazuh.yml |
| `VIKUNJA_OIDC_CLIENT_SECRET`, `VIKUNJA_JWT_SECRET`, `VIKUNJA_DB_PASSWORD`, `VIKUNJA_API_TOKEN` | deploy-vikunja.yml / deploy-mcpservers.yml |
| `NEXTAUTH_SECRET`, `MEILI_MASTER_KEY` | deploy-karakeep.yml |
| `MQTT_PASSWORD` | deploy-docsight.yml |
| `OPENVPN_USER`, `OPENVPN_PASSWORD` | deploy-torrent.yml |
| `SMTP_USERNAME`, `SMTP_PASSWORD` | deploy-smtprelay.yml |
| `SEARXNG_SECRET_KEY` | deploy-searx.yml |
| `FRESHRSS_API_PASSWORD`, `FRESHRSS_ADMIN_PASSWORD` | deploy-freshrss.yml |
| `NORISH_DB_PASSWORD`, `NORISH_OIDC_CLIENT_SECRET`, `NORISH_MASTER_KEY`, `NORISH_REDIS_PASSWORD` | deploy-norish.yml / apply-updates-critical.yml |
| `N8N_DB_PASSWORD`, `N8N_BASIC_AUTH_USER`, `N8N_BASIC_AUTH_PASSWORD` | deploy-n8n.yml / apply-updates-critical.yml |
| `INFLUXDB_ADMIN_PASSWORD` | deploy-influxdb.yml / apply-updates-critical.yml |
| `AUTHELIA_DB_PASSWORD` | apply-updates-critical.yml |
| `OUTLINE_UTILS_SECRET`, `OUTLINE_SECRET_KEY`, `OUTLINE_OIDC_CLIENT_SECRET`, `OUTLINE_OIDC_CLIENT_ID`, `OUTLINE_MINIO_SECRET_KEY`, `OUTLINE_MINIO_ACCESS_KEY`, `OUTLINE_DB_PASSWORD` | deploy-outline.yml |
| `VIKUNJA_WEBHOOK_SECRET`, `VIKUNJA_API_TOKEN`, `PRICEBUDDY_DB_ROOT_PASSWORD`, `PRICEBUDDY_DB_PASSWORD`, `PRICEBUDDY_APP_KEY`, `PRICEBUDDY_ADMIN_PASSWORD`, `MEALIE_API_TOKEN`, `FB_PASSWORD`, `FB_EMAIL`, `EBAY_VERIFICATION_TOKEN`, `EBAY_CLIENT_SECRET`, `CHANGEDETECTION_API_KEY` | deploy-dealhound.yml |
| `PLEX_CLAIM` | deploy-plex.yml / apply-updates-noncritical.yml |
| `HOMEBOX_PASSWORD`, `HOMEBOX_EMAIL` | deploy-mcpservers.yml |
| `DOCKHAND_MCP_USERNAME`, `DOCKHAND_MCP_PASSWORD` | deploy-mcpservers.yml |
| `ALPACA_API_KEY`, `ALPACA_SECRET_KEY` | deploy-mcpservers.yml |
| `OMADA_USERNAME`, `OMADA_PASSWORD`, `PLATFORM_ADMIN_PASSWORD`, `MCP_OIDC_CLIENT_SECRET`, `MCP_JWT_SECRET_KEY`, `MCP_DB_PASSWORD`, `MCP_AUTH_ENCRYPTION_SECRET`, `DEFAULT_USER_PASSWORD`, `BASIC_AUTH_PASSWORD` | deploy-mcpgateway.yml |
| `HERMES_DASHBOARD_OIDC_CLIENT_ID`, `HERMES_DASHBOARD_OAUTH_CLIENT_SECRET`, `HERMES_DASHBOARD_BASIC_AUTH_SECRET`, `HERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH`, `HERMES_API_KEY`, `MNEMOSYNE_SYNC_API_KEY` | deploy-hermes.yml |
| `GOVEE_PASSWORD`, `GOVEE_MQTT_USER`, `GOVEE_MQTT_PASSWORD`, `GOVEE_EMAIL`, `GOVEE_API_KEY` | deploy-govee2mqtt.yml |
| `DOCKHAND_URL` | deploy-mcpservers.yml |

> **No secret values, tokens, or password strings appear in this matrix.** Values are expected from Vaultwarden at deploy time via the bws shim (`${VAR}` resolution), not baked into compose.

---

## GardenPlanner path — explicit flag

The current GardenPlanner path is **not a simple HaC-only deploy**:

- **Production compose** lives in HaC: `.forgejo/workflows/deploy-gardenplanner.yml` + `Docker-NonCritical/Tools/GardenPlanner/gardenplanner.yml`.
- **App build** lives in **GardenPlanner CI** (a separate repo `nicholas/garden-api`/`garden-web` builds `:latest` + `:<sha>` and pushes to the local registry `<REDACTED_HOST>/nicholas/garden-api:latest`).
- **Current GardenPlanner CI** (`build.yml` `quality-gates` → `build` → dispatches HaC `deploy-gardenplanner.yml` via `HAC_DEPLOY_TOKEN`) triggers the HaC deploy. So: **HaC Forgejo does NOT build the app** — the app is built in the GardenPlanner repo, then pushed to the local registry, then HaC's deploy workflow pulls and recreates.

**Implications for this migration:**
1. GardenPlanner's "`image: <REDACTED_HOST>/nicholas/garden-web:latest`" is a **pull-only** compose, but the **build** is owned by the GardenPlanner repo. Dockhand can take over the *deploy* (pull + recreate) once the GardenPlanner build pipeline is satisfied and the local registry has the image.
2. The `dockhand project gardenplanner` config label shows `config=/tmp/act-runner/<ephemeral>/Docker-NonCritical/Tools/GardenPlanner/gardenplanner.yml` — i.e. the running container's compose-source label points at an **out-of-band act-runner temp dir**, not the repo path. This is an out-of-band-recreate risk: a Dockhand `up -d` from the repo path may diverge from what's running if the temp dir were purged.
3. A separate **gate** is required before Dockhand should own GardenPlanner: confirm the GardenPlanner repo's master build produces the registry digests the HaC deploy consumes, then migrate the deploy step only.

---

## Rollback switch

- **Method:** rename-based revert, NOT delete-first (same rule as the dockhand `recreate` guidance):
  1. Deploy new container as a *separate* name (e.g. `<proj>-new-<svc>`), OR `docker rename <old> <old>-rollback` if the runner/Clair pipeline re-creates from repo compose.
  2. Verify healthy + Traefik route alive + webhook/digest changed.
  3. `docker rm -f <old>` **only after** verification; expect a brief route blip during overlap (Traefik log note).
- **Gate to roll back:** any verification gate fails → re-point DNS/route back to the rollback container and retry the deploy (do not delete the rollback until the new state is stable ≥ 1 deploy cycle).

---

## Verification gates (exact)

| Gate | Command/probe | Accept |
|------|---------------|--------|
| **Webhook** | POST/payload through the Forgejo→Dockhand trigger (or `act run ...` dry-run) | Hook received, no 4xx, `dockhand ps` shows the project as `created`/`running` after the run |
| **Secret resolution** | `dockhand inspect <c> env` (values REDACTED by design) + re-run deploy after a `vaultwarden` item change | Compose `env:` section binds, app reads the just-updated value (restart to pick up), no `Missing required variable` |
| **Health** | `dockhand health <c>` (FailingStreak, last 5 probes) | FailingStreak = 0, probe state `healthy` |
| **Route** | `curl -s -o /dev/null -w '%{http_code}' https://<host>/<path>` (see Traefik note) | 401 = auth gate reached (route alive); 000/timeout = router dropped (BAD) |
| **Restart/reboot** | `docker restart <c>` + `dockhand health <c>`; plus `sudo shutdown -r` sim on a spare host; container comes back with same project + image | Returns to `healthy` within compose restart window; `dockhand ps` still shows the project |
| **Duplicate-owner check** | After each migration, run `dockhand ps -b` and `forgejo run list` (or act-runner) and assert **no workflow** owns a container that Dockhand is now deploying (no double-deploy racing) | No container has both a Dockhand-managed project AND a Forgejo/act-runner deploy record for the same compose project |

> **Traefik note:** when recreating Traefik-routed containers, copy labels from **origin/main's** compose, not the running container (which may carry stale `certresolver=le`). Verify with `curl -s -o /dev/null -w '%{http_code}' https://<host>/<path>` — 401 = route alive (auth gate), 000/timeout = router dropped.

---

## Inventory totals (for the record)

- Docker-Critical compose projects on `.51`: **15** (git, home, influxdb, karakeep, kiwix, mail, music-assistant, netbox, nicholas, norish, outline, postfix, traefik, uptime-kuma, vikunja)
- Docker-NonCritical compose projects on `.52`: **32** (per prior audit), including the prefixed git-stack names (`<REDACTED_HOST>__automation__pricetracker`, `<REDACTED_HOST>__media__bazarr__bazarr`) that attempt to disambiguate the `pricetracker` project — app-name stacks are the live compose project names.
- Favoriting note: `pricetracker` on `.52` is `Up 16 hours (unhealthy)` — a separate health-fix watch item, not part of this migration scope.

---

## Unverified / needs-action-someday

- Dockhand HA API reachability (`dockhand.u-acares.com:3000/api/...`) — **not available in worker session**; use dockhand CLI readback only. An authenticated API call would confirm Git-stack definitions (HaC/GardenPlanner) and secret-provider bindings.
- Live `vaultwarden` decryption path (bw shim end-to-end) — requires a genuine `BW_SESSION`; verify on HAOS as described in `dockhand-ha-app/dockhand/bw-shim/INSTALL.md`.
- Dockhand Git-stack registry contents for HaC/GardenPlanner — confirm in the Dockhand UI after env registration, before any stack creation.
