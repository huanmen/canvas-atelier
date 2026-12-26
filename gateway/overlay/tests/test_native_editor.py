"""Check authenticated native-editor integration against private kit jobs."""
import hashlib
import json
from pathlib import Path
from test_workspace import setup, ALICE, BOB, job
from gate.db import DB_KEY
from gate.native_editor import user_id
from aiohttp import WSMsgType
import asyncio


async def editor_setup(tmp_path,monkeypatch,**env):
    (tmp_path/'index.html').write_text('<html><head></head><body>upstream editor</body></html>')
    monkeypatch.setenv('COMFY_EDITOR_STATIC',str(tmp_path))
    monkeypatch.setenv('COMFY_EDITOR_PROFILE','tiny')
    cache=tmp_path/'editor-cache';cache.mkdir()
    (cache/(hashlib.sha256(b'/object_info').hexdigest()+'.json')).write_text(json.dumps({'CLIPTextEncode':{}}))
    return await setup(tmp_path,monkeypatch,**env)


async def test_native_editor_without_gpu(tmp_path,monkeypatch):
    c,app=await editor_setup(tmp_path,monkeypatch)
    try:
        response=await c.get('/',headers=ALICE)
        assert 'upstream editor' in await response.text()
        assert (await (await c.get('/api/object_info',headers=ALICE)).json())=={'CLIPTextEncode':{}}
        assert (await (await c.get('/_gate/status',headers=ALICE)).json())['state']=='sleeping'
    finally: await c.close()


async def test_native_editor_stylesheets_without_gpu(tmp_path,monkeypatch):
    c,app=await editor_setup(tmp_path,monkeypatch)
    (tmp_path/'materialdesignicons.min.css').write_text('body { color: white; }')
    (tmp_path/'build-manifest.json').write_text('{"version":"upstream"}')
    try:
        response=await c.get('/materialdesignicons.min.css',headers=ALICE)
        assert response.status==200
        assert response.content_type=='text/css'
        assert (await c.get('/build-manifest.json',headers=ALICE)).status==200
        assert (await c.get('/user.css',headers=ALICE)).status==200
        assert (await (await c.get('/_gate/status',headers=ALICE)).json())['state']=='sleeping'
    finally: await c.close()


async def test_schema_compressed_before_transport(tmp_path,monkeypatch):
    c,app=await editor_setup(tmp_path,monkeypatch)
    info={'CLIPTextEncode':{'description':'test node schema '*1000}}
    cache=tmp_path/'editor-cache'/(hashlib.sha256(b'/object_info').hexdigest()+'.json')
    cache.write_text(json.dumps(info))
    try:
        r=await c.get('/api/object_info',headers={**ALICE,'Accept-Encoding':'gzip'})
        assert r.headers['Content-Encoding']=='gzip'
        assert int(r.headers['Content-Length'])<1000
        assert await r.json()==info
    finally:await c.close()


async def test_user_header_cannot_change_identity(tmp_path,monkeypatch):
    c,app=await editor_setup(tmp_path,monkeypatch)
    try:
        r=await c.get('/api/users',headers={**ALICE,'Comfy-User':'somebody-else'})
        assert await r.json()=={'storage':'server','users':{user_id(ALICE['X-Test-Identity']):ALICE['X-Test-Identity']}}
        assert (await c.post('/api/users',headers=ALICE,json={'username':'admin'})).status==403
    finally: await c.close()


async def test_browser_profile_scope_and_stale_tab(tmp_path,monkeypatch):
    c,app=await editor_setup(tmp_path,monkeypatch)
    try:
        first=await (await c.get('/',headers=ALICE)).text()
        second=await (await c.get('/',headers=BOB)).text()
        assert user_id(ALICE['X-Test-Identity']) in first
        assert user_id(BOB['X-Test-Identity']) in second
        assert user_id(ALICE['X-Test-Identity']) not in second
        r=await c.get('/api/settings',headers={**BOB,'Comfy-User':user_id(ALICE['X-Test-Identity'])})
        assert r.status==409
        r=await c.post('/api/queue',headers={**ALICE,'Origin':'https://another.example'},json={'clear':True})
        assert r.status==403
    finally:await c.close()


async def test_workspace_drafts_are_scoped_without_changing_upstream_assets(tmp_path,monkeypatch):
    c,app=await editor_setup(tmp_path,monkeypatch)
    assets=tmp_path/'assets';assets.mkdir()
    original='function getWorkspaceId(){return`personal`};let db=`comfy-workflow-drafts`,channel=`comfy-workflow-drafts`;'
    (assets/'teamWorkspaceStore-pinned.js').write_text(original)
    uid=user_id(ALICE['X-Test-Identity'])
    try:
        html=await (await c.get('/',headers=ALICE)).text()
        assert 'type="importmap"' in html
        scoped=await c.get('/assets/teamWorkspaceStore-pinned.js?private_scope='+uid,headers=ALICE)
        assert scoped.status==200
        assert 'return '+json.dumps(uid) in await scoped.text()
        assert 'comfy-workflow-drafts-'+uid in await scoped.text()
        assert (assets/'teamWorkspaceStore-pinned.js').read_text()==original
        assert (await c.get('/assets/teamWorkspaceStore-pinned.js?private_scope='+uid,headers=BOB)).status==404
    finally:await c.close()


async def test_shutdown_closes_native_websocket(tmp_path,monkeypatch):
    c,app=await editor_setup(tmp_path,monkeypatch)
    try:
        ws=await c.ws_connect('/api/ws',headers=ALICE)
        assert (await ws.receive_json())['type']=='status'
        await asyncio.wait_for(app.shutdown(),timeout=2)
        message=await ws.receive(timeout=2)
        assert message.type in (WSMsgType.CLOSE,WSMsgType.CLOSED,WSMsgType.CLOSING)
    finally:await c.close()


async def test_native_graph_joins_private_queue(tmp_path,monkeypatch):
    c,app=await editor_setup(tmp_path,monkeypatch)
    try:
        r=await c.post('/api/prompt',headers=ALICE,json={'prompt':{'1':{'class_type':'CLIPTextEncode','inputs':{'text':'a forest'}}}})
        assert r.status==200
        assert (await r.json())['prompt_id']
        assert len((await (await c.get('/api/queue',headers=ALICE)).json())['queue_pending'])==1
        assert (await (await c.get('/api/queue',headers=BOB)).json())['queue_pending']==[]
    finally: await c.close()


async def test_unknown_node_rejected_and_quota_retained(tmp_path,monkeypatch):
    c,app=await editor_setup(tmp_path,monkeypatch,USER_ACTIVE_JOBS='1')
    try:
        assert (await c.post('/api/prompt',headers=ALICE,json={'prompt':{'1':{'class_type':'Missing'}}})).status==400
        job(app[DB_KEY],ALICE['X-Test-Identity'])
        assert (await c.post('/api/prompt',headers=ALICE,json={'prompt':{'1':{'class_type':'CLIPTextEncode'}}})).status==429
    finally: await c.close()


async def test_private_history_and_raw_view(tmp_path,monkeypatch):
    c,app=await editor_setup(tmp_path,monkeypatch)
    try:
        own=job(app[DB_KEY],ALICE['X-Test-Identity'],'completed')
        foreign=job(app[DB_KEY],BOB['X-Test-Identity'],'completed')
        history=await (await c.get('/api/history',headers=ALICE)).json()
        assert own['client_prompt_id'] in history and foreign['client_prompt_id'] not in history
        assert (await c.get('/api/view?filename=other.png',headers=ALICE)).status==404
        assert (await c.post('/api/interrupt',headers=ALICE,json={})).status==200
    finally: await c.close()


async def test_native_jobs_filter_and_image_upload_isolation(tmp_path,monkeypatch):
    import aiohttp
    import io
    from PIL import Image
    c,app=await editor_setup(tmp_path,monkeypatch)
    try:
        mine=job(app[DB_KEY],ALICE['X-Test-Identity'],'completed')
        other=job(app[DB_KEY],BOB['X-Test-Identity'],'completed')
        response=await c.get('/api/jobs',headers=ALICE)
        assert response.status==200
        jobs=(await response.json())['jobs']
        assert [j['id'] for j in jobs]==[mine['client_prompt_id']]
        assert (await c.get('/api/jobs/'+other['client_prompt_id'],headers=ALICE)).status==404
        data=aiohttp.FormData()
        png=io.BytesIO();Image.new('RGB',(16,16),'blue').save(png,format='PNG')
        data.add_field('image',png.getvalue(),filename='input.png',content_type='image/png')
        uploaded=await c.post('/api/upload/image',data=data,headers=ALICE)
        assert uploaded.status==200
        name=(await uploaded.json())['name']
        assert (await c.get('/api/view',params={'filename':name,'type':'input'},headers=ALICE)).status==200
        assert (await c.get('/api/view',params={'filename':name,'type':'input'},headers=BOB)).status==404
        schema=tmp_path/'editor-cache'/(hashlib.sha256(b'/object_info').hexdigest()+'.json')
        schema.write_text(json.dumps({'LoadImage':{'input':{'required':{'image':[['foreign.png'],{}]}}},'CLIPTextEncode':{}}))
        mine_info=await (await c.get('/api/object_info',headers=ALICE)).json()
        other_info=await (await c.get('/api/object_info',headers=BOB)).json()
        assert mine_info['LoadImage']['input']['required']['image'][0]==[name]
        assert other_info['LoadImage']['input']['required']['image'][0]==[]
        denied=await c.post('/api/prompt',headers=BOB,json={'prompt':{'1':{'class_type':'CLIPTextEncode','inputs':{'text':name}}}})
        assert denied.status==400
    finally: await c.close()
