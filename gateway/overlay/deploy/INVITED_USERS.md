# Invited personal workspaces

When `COMFY_EDITOR_STATIC` is configured, [the native editor integration](NATIVE_EDITOR.md)
adds private per-user node editing, workflow storage and image inputs. The
template-only restrictions below describe deployments without that integration.

This fork adds a restricted workspace for invited users. Authentication uses the
existing Cloudflare Access JWT verification. Administrators retain the full
ComfyUI UI. Other users can submit an administrator-approved template, view
their own jobs and images, and cancel their queued jobs.

The GPU executes one queue. User separation applies to requests, job records and
download authorization; this is not a separate GPU or operating system per user.
Guests cannot access raw ComfyUI routes, WebSockets, backend history, arbitrary
workflow submission, uploads, MCP or administration. Current guest generation
accepts only a template ID, prompt and seed. Uploads and per-user node editors
are not exposed.

## Prepare the server

Use an authorized SSH connection. Inventory Docker, existing reverse proxy,
ports, memory and free storage before changing the server. The deployment binds
only `127.0.0.1:18080`, uses a dedicated Compose project, and mounts its own data
directory. Preserve the existing website and save its proxy configuration before
adding the new hostname. Check free storage first;
models stay on the GPU host, and this example caps output archives at 6 GB.

1. Copy `deploy/invited.env.example` to `.env`; configure actual hostnames,
   Cloudflare Access application audience, team domain and invited email list.
2. Set `OWNER_EMAILS` explicitly. Empty administrators are rejected when
   `ISOLATE_USERS=true`. Keep `AUTH_DISABLED=false` on a network deployment.
3. Configure the frontend Cloudflare Access application with the same explicit
   invitation list. Protect the backend tunnel with a separate service-token
   policy. Keep `secrets/` private; never share the global owner token with users.
4. Follow `docs/CLOUDFLARE.md` to provision the tunnel and service credentials;
   stage the required secret files. An optional unused HF token file may be empty.
5. Create `data/state` and `secrets`, mode 700, owned by container UID 10001.
6. Start the private service only after completing configuration:

   ```sh
   docker compose -f deploy/docker-compose.invited.yml build
   docker compose -f deploy/docker-compose.invited.yml up -d
   ```

7. Add a separate TLS virtual host using
   `deploy/nginx.invited.conf.example` as a template; validate the existing proxy
   configuration before reloading it. Cloudflare Access must protect the chosen
   frontend hostname. The gateway also verifies the signed identity itself.

## Approved templates

Install a registry at `data/state/workspace-templates.json`. Template graph files
must be administrator-owned. They reference existing, validated ComfyUI API
workflows; no caller can select a path or submit its own graph. Example registry:

```json
{
  "image-template": {
    "title": "Image template",
    "profile_id": "installed-profile-id",
    "workflow_file": "/data/workspace/image-api.json",
    "prompt_node": "4",
    "prompt_field": "text",
    "seed_node": "7",
    "seed_field": "seed"
  }
}
```

Those node IDs illustrate the registry format. Use the IDs from the installed
workflow. Validate its resolution, batch size, sampler steps and output nodes on
the GPU before opening it to users. An empty or missing registry exposes no
generation templates. Templates are not automatically enabled by this package.

The registry profile must match the selected GPU profile. Queued work for another
profile waits until the administrator activates that profile. Stock Kit profile
switching can stop and recreate its managed VM. This deployment package does not
adopt or release the user's current notebook VM.

## Controls and retention

Defaults: three active jobs and 30 new jobs per user per UTC day. Concurrent
submissions are serialized while checking quotas. Retries also check quotas;
automatic retries are disabled in the example. Running-job cancellation is
restricted to administrators because ComfyUI interruption is shared.

Archives are served with private/no-store headers. The output limit is a shared
storage limit; when reached, upstream archive pruning can remove old unpinned
results. Back up the data directory before upgrades. Administrator access still
includes all jobs and images.

## Verification before inviting anyone

- Confirm an unauthenticated request is rejected.
- Sign in as two real invited identities and verify lists, downloads and controls
  remain separate, including direct URLs copied from another account.
- Confirm requests to `/view`, `/history`, `/ws`, `/prompt`, `/_gate/events` and
  `/mcp` are denied to non-administrators.
- Submit two jobs and verify serial execution, output archival and quota behavior.
- Check actual GPU billing rate and idle shutdown settings.

The automated tests use a fake backend and verified-identity fixtures. Actual
Cloudflare login, DNS, server deployment and GPU transport require live validation.
Use a GPU service whose terms permit the intended invited-user workload. Colab's
additional terms restrict providing third parties direct or indirect access.
# Direct HTTPS sign-in

## SSH backend transport

Set `SSH_TUNNEL_CONFIG_FILE` to a private JSON file with `host`, `user`, `port`,
`remote_port`, `key_file`, and `known_hosts_file`. The gateway reads the two file
paths and transmits their contents to its Colab kernel on standard input.
The VM uses pinned-host OpenSSH and exposes the backend on server loopback only.
Set `COLAB_TUNNEL_HOST=http://127.0.0.1:<remote_port>` accordingly. This transport
does not require changing DNS providers or installing cloudflared.

Use a dedicated SSH account that permits only remote forwarding of that exact
loopback port and prohibits shell sessions, password login, agent forwarding,
and TTY allocation. Store the key and configuration outside the repository.

When using an existing DNS provider and reverse proxy, set `TOKEN_LOGIN=true`,
`AUTH_DISABLED=false`, and explicit `OWNER_EMAILS`. Use
`deploy/docker-compose.direct.yml`. Each invited person receives a separate,
revocable database access key and signs in at `/auth/login`. Browser sessions
use Secure, HttpOnly, SameSite=Strict cookies. Do not put access keys in URLs.
Cloudflare JWT verification remains available when Cloudflare Access is configured.

