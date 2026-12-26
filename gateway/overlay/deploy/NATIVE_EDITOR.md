# Native ComfyUI editor for invited users

The optional editor integration serves the pinned `comfyui-frontend-package`
and uses upstream ComfyUI `app.user_manager.UserManager` for workflow files,
subgraphs and settings. The existing Kit queue owns the single GPU lifecycle,
job execution and persistent output archive. No replacement graph editor is
implemented here.

## Deployment contract

- Set `COMFY_EDITOR_STATIC` to the installed frontend package's static directory.
- Set `COMFY_EDITOR_PROFILE` to the installed shared model profile.
- Run `UserManager` on loopback port 18082 with multi-user storage enabled.
- Install the pinned upstream ComfyUI source at `/opt/comfy-editor-upstream`.
  Native job-list normalization imports its `comfy_execution.jobs` implementation.
- Match frontend and backend versions. The current deployment pins backend
  `908b255d84823bcd8449ce149bdd1ef3706a6490` and frontend `1.62.3`.
- Store node schemas and system metadata in `state/editor-cache`. Refresh these
  files after installing models or changing the backend. They let the editor
  open while the GPU sleeps.
- Seed existing workflow JSON files under `editor-seeds` and copy them into
  each user's `workflows` directory. Existing personal workflows are preserved.

The identity-derived user directory is `u_` plus the first 24 hex characters of
SHA-256 of the lowercase authenticated email. Browser-supplied `Comfy-User`
headers cannot select another profile. The official user service stays on
loopback and is reached only through the authenticated gateway.

Frontend 1.62.3 uses a shared `personal` browser draft scope even on a local
multi-user server. HTML selects the authenticated `Comfy.userId` before startup
and supplies an import map for its workspace module. The gateway adapts only
the workspace ID, draft IndexedDB name, migration lock and draft broadcast
channel to the authenticated identity; the installed upstream files stay intact.
Requests for that scoped module must bypass public static-file caching at the
ingress. The exact upstream contract is checked and must be reviewed on upgrade.
Stale tabs receive 409 for a different `Comfy-User` identity and reload when
another tab changes the selected identity.

## User experience

Invited users open `/` to use the native canvas. Owners can open `/?editor=1`.
The native workflow library supports creating, importing, editing and saving
node graphs. The editor uses its upstream native job queue and image controls;
no custom floating workspace link is injected. `/workspace` remains available
as a separate simple template form and archive page.

Saved workflows, uploaded inputs, queue/history responses and archive access
are scoped to the authenticated identity. Native prompt submission uses the
same personal quotas and single-GPU queue as template submission. Default
quotas are three active jobs and 30 new jobs per user per UTC day.

All users share the installed nodes and models. Administrators install model
files and custom nodes; importing a workflow does not install its dependencies.
The initial library contains the existing MOSS preset, the official Krea 2 Turbo
INT8 template, and an existing local Anything V5 workflow. Models remain on the
GPU runtime and are downloaded from declared upstream sources on cold start.

Native API responses are adapted to private Kit job IDs and archived images.
Live shared backend previews and logs are not forwarded. File uploads support
ordinary image inputs; the mask upload endpoint is currently unavailable.
Isolation is at the authenticated application layer on one shared worker.

## Maintenance

Keep `comfy-private`, `comfy-userdata` and the control-link service enabled.
Native websocket handlers close during application shutdown so a service
restart does not wait for the default connection timeout. A bounded ingress
retry applies only to GET/HEAD requests, never to submitted generation jobs.
Back up the gateway database, `editor-users`, `editor-seeds`, model profile and
output archive. Do not restore one user's files into another user's directory.
GPU idle release must not delete these CPU-server directories.

Serve the unchanged public frontend assets locally on the HTTPS ingress when
the control server is in another region. Keep HTML, authentication and private
API responses on the authenticated gateway. Compress node-schema JSON before
the inter-server transport; compressing only at the HTTPS ingress still sends
the full schema over that connection. Keep the ingress asset version matched
to the gateway frontend package. Public assets must contain no private user data.

After an upgrade, verify native canvas readiness, saving and reopening a graph,
another user's 404 responses, native queue submission, generation, output
download, and image-upload isolation. Never open a second GPU to repair a
workflow dependency error.

Upstream projects:
[Comfy Colab Kit](https://github.com/FireTable/comfy-colab-kit),
[ComfyUI](https://github.com/Comfy-Org/ComfyUI),
[ComfyUI frontend](https://github.com/Comfy-Org/ComfyUI_frontend),
[Krea 2 model and license](https://huggingface.co/krea/Krea-2-Turbo).
