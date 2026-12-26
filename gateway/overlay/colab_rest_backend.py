"""Official Colab REST allocation adapter for the existing single-runtime gateway."""
import json
import os
import time
import uuid
from pathlib import Path
from colab_cli.client import PostAssignmentResponse, AssignmentVariant, Accelerator

BASE = 'https://colaboratory.googleapis.com/v1beta/'
# 谷歌只是暂时没有空闲的卡，过会儿再申请就行。其他拒绝原因一律锁住，等管理员处理
NO_STOCK = ['NO_RUNTIMES']


def install(Client):
    project = os.environ.get('COLAB_QUOTA_PROJECT', '')
    if not project:
        raise RuntimeError('COLAB_QUOTA_PROJECT is required for REST allocation')
    state_file = Path(os.environ.get('COLAB_REST_STATE', '/var/lib/comfy-private/state/rest-allocation.json'))
    original_issue = Client._issue_request

    def issue(self, endpoint, *args, **kwargs):
        if endpoint.startswith(BASE):
            kwargs['headers'] = {**(kwargs.get('headers') or {}), 'x-goog-user-project': project}
        return original_issue(self, endpoint, *args, **kwargs)

    def request(self, method, path, **kwargs):
        response = self.session.request(method, BASE + path,
            headers={'x-goog-user-project': project}, timeout=90, **kwargs)
        if not response.ok:
            try:
                error = response.json().get('error', {})
                reasons = [d.get('reason') for d in error.get('details', []) if d.get('reason')]
                status = error.get('status', '')
            except ValueError:
                reasons, status = [], 'NON_JSON'
            raise RuntimeError(f'Colab REST HTTP {response.status_code} {status} {reasons}')
        return response.json() if response.content else {}

    def persist(data):
        temp = state_file.with_suffix('.tmp')
        temp.write_text(json.dumps(data))
        temp.chmod(0o600)
        temp.replace(state_file)

    def wait(self, operation):
        deadline = time.monotonic() + 180
        while not operation.get('done'):
            if time.monotonic() > deadline:
                raise RuntimeError('Colab REST operation pending; saved operation will be reconciled')
            time.sleep(3)
            operation = request(self, 'GET', operation['name'])
        if operation.get('error'):
            error = operation['error']
            reasons = [d.get('reason') for d in error.get('details', []) if d.get('reason')]
            if reasons == NO_STOCK:
                # 这次申请已经结束，下次用新编号重新申请；留下时间，网关据此等一会儿再试
                saved = json.loads(state_file.read_text())
                persist({'runtime_name': saved.get('runtime_name'), 'no_stock_at': time.time()})
                raise RuntimeError(f'No idle L4 at the moment reasons={reasons}')
            persist({**json.loads(state_file.read_text()), 'refused': True, 'error_code': error.get('code'), 'reasons': reasons})
            raise RuntimeError(f"Colab REST operation refused code={error.get('code')} reasons={reasons}")
        return operation.get('response', {})

    def listing(self):
        return self._list_assignments_public()

    def assign(self, notebook_hash, variant=None, accelerator=None, shape=None):
        if accelerator != Accelerator.L4:
            raise RuntimeError('This gateway REST adapter is configured for L4 only')
        saved = json.loads(state_file.read_text()) if state_file.exists() else {}
        live = request(self, 'GET', 'runtimes').get('runtimes', [])
        if len(live) > 1 or any(r['name'] != saved.get('runtime_name') for r in live):
            raise RuntimeError('Unmanaged or multiple runtimes detected; allocation paused')
        if live:
            runtime = live[0]
        else:
            if saved.get('refused'):
                raise RuntimeError('Prior REST allocation refused; administrator review required')
            runtime = None
            if saved.get('operation'):
                operation = request(self, 'GET', saved['operation'])
                if operation.get('error'):
                    # A finished refusal must stay refused. Do not open a new runtime.
                    wait(self, operation)
                if not operation.get('done'):
                    runtime = wait(self, operation)
                else:
                    runtime = operation.get('response') or {}
                    runtime_name = runtime.get('name') or saved.get('runtime_name')
                    latest = None
                    if runtime_name:
                        try:
                            latest = request(self, 'GET', runtime_name)
                        except RuntimeError as exc:
                            if '404' not in str(exc):
                                raise
                    if latest is not None:
                        if latest.get('name') and runtime_name and latest.get('name') != runtime_name:
                            raise RuntimeError('Runtime identity changed; allocation paused')
                        runtime = latest
                    else:
                        saved.pop('operation', None)
                        saved.pop('request_id', None)
                        persist(saved)
                        runtime = None
            if runtime is None:
                # Persist a complete request before the spec query. A timeout must
                # leave request_id in place so the next retry does not KeyError.
                if not saved.get('request_id'):
                    saved['request_id'] = str(uuid.uuid4())
                saved['runtime_name'] = saved.get('runtime_name') or 'runtimes/comfy-private'
                persist(saved)
                specs = request(self, 'GET', 'runtimespecs').get('runtimeSpecs', [])
                spec = next((s['key'] for s in specs if s.get('eligible') and s.get('key', {}).get('accelerator') == 'L4'), None)
                if not spec:
                    raise RuntimeError('Account has no eligible L4 REST spec')
                operation = request(self, 'POST', 'runtimes', params={
                    'requestId': saved['request_id'], 'runtimeId': 'comfy-private'}, json={'runtimeSpec': spec})
                if operation.get('name'):
                    saved['operation'] = operation['name']
                    persist(saved)
                runtime = wait(self, operation)
        actual = runtime.get('runtimeSpec', {}).get('accelerator')
        if actual != 'L4':
            raise RuntimeError('Returned runtime is not L4; administrator review required')
        info = runtime['connectionInfo']
        from datetime import datetime, timezone
        expires = max(0, int((datetime.fromisoformat(info['expireTime'].replace('Z','+00:00'))-datetime.now(timezone.utc)).total_seconds()))
        endpoint = info.get('endpoint') or runtime['name'].split('/')[-1]
        saved.pop('no_stock_at', None)
        persist({**saved, 'runtime_name': runtime['name'], 'endpoint': endpoint})
        return PostAssignmentResponse(accelerator=Accelerator.L4, endpoint=endpoint,
            variant=AssignmentVariant.GPU,
            runtimeProxyInfo={'token':info['token'], 'url':info['url'], 'tokenExpiresInSeconds':expires})

    def unassign(self, endpoint):
        saved = json.loads(state_file.read_text()) if state_file.exists() else {}
        if saved.get('endpoint') != endpoint:
            raise RuntimeError('Refusing to delete an unmanaged REST runtime')
        request(self, 'DELETE', saved['runtime_name'])
        if request(self, 'GET', 'runtimes').get('runtimes'):
            raise RuntimeError('Runtime deletion not confirmed; allocation state retained')
        state_file.unlink(missing_ok=True)

    Client._issue_request = issue
    Client.list_assignments = listing
    Client.assign = assign
    Client.unassign = unassign
