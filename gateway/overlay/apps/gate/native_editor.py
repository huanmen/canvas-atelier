"""Connect the unmodified ComfyUI frontend and UserManager to private kit jobs."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
from pathlib import Path
import uuid
import sys
import time
import weakref
from urllib.parse import quote

import aiohttp
from aiohttp import web
from yarl import URL

from .auth import IDENT
from .db import DB_KEY
from .workspace import limit_reached

SOCKETS=web.AppKey('native_editor_sockets',weakref.WeakKeyDictionary)


def initialize(app):
    app[SOCKETS]=weakref.WeakKeyDictionary()
    async def close_connections(application):
        sockets=list(application[SOCKETS].items())
        async def close(ws,transport):
            try:
                await asyncio.wait_for(ws.close(code=1001,message=b'Service restarting',drain=False),timeout=1)
            except (asyncio.TimeoutError,ConnectionError,RuntimeError):
                pass
            finally:
                if transport is not None:transport.close()
        await asyncio.gather(*(close(ws,transport) for ws,transport in sockets))
        application[SOCKETS].clear()
    app.on_shutdown.append(close_connections)


# 画布工坊的网站。编辑器嵌在它里面，两边靠 web/studio-bridge.js 传话
STUDIO = os.environ.get('STUDIO_ORIGIN', 'https://studio.example.com')


# 载入模型的节点：哪一栏从哪个文件夹选文件
LOADERS = {('UNETLoader','unet_name'):'diffusion_models', ('CLIPLoader','clip_name'):'text_encoders', ('VAELoader','vae_name'):'vae',
    ('CheckpointLoaderSimple','ckpt_name'):'checkpoints', ('LoraLoader','lora_name'):'loras', ('LoraLoaderModelOnly','lora_name'):'loras',
    ('ModelPatchLoader','name'):'model_patches', ('LoadBackgroundRemovalModel','bg_removal_name'):'background_removal'}


def list_installable(data, profile):
    """用到时才下载的模型也列进可选项。不然编辑器会把用它们的节点标红，说缺模型。"""
    folders = {}
    for model in profile.models_for(list(profile.workflows)):
        folder, _, name = model.dest.partition('/')
        folders.setdefault(folder, []).append(name)
    for (kind, field), folder in LOADERS.items():
        spec = data.get(kind, {}).get('input', {}).get('required', {}).get(field)
        if not isinstance(spec, list) or not spec:
            continue
        # 旧写法是 [选项列表, 设置]，新写法是 ["COMBO", {"options": 选项列表}]
        choices = spec[0] if isinstance(spec[0], list) else spec[1].get('options') if len(spec) > 1 and isinstance(spec[1], dict) else None
        if isinstance(choices, list):
            choices += [name for name in folders.get(folder, []) if name not in choices]
    return data


def user_id(email):
    return 'u_' + hashlib.sha256(email.lower().encode()).hexdigest()[:24]


def workspace_module(front, uid):
    """Scope the pinned local frontend's personal drafts and cross-tab channel."""
    modules=list((front/'assets').glob('teamWorkspaceStore-*.js'))
    if not modules:return None
    if len(modules)!=1:raise RuntimeError('Unexpected frontend workspace modules')
    source=modules[0].read_text()
    contract='function getWorkspaceId(){return`personal`}'
    if source.count(contract)!=1 or source.count('`comfy-workflow-drafts`')!=2:
        raise RuntimeError('Frontend draft scope contract changed; review before upgrade')
    source=source.replace(contract,'function getWorkspaceId(){return '+json.dumps(uid)+'}')
    source=source.replace('`comfy-workflow-drafts`','`comfy-workflow-drafts-'+uid+'`')
    source=source.replace('`comfy-workflow-drafts-migration`','`comfy-workflow-drafts-migration-'+uid+'`')
    return modules[0],source


def history_item(job):
    outputs = {}
    for asset in job.get('outputs', []):
        if asset.get('mime', '').startswith('image/'):
            outputs.setdefault(asset.get('node_id') or '0', {'images': []})['images'].append({
                'filename': asset['id'] + Path(asset['filename']).suffix,
                'subfolder': 'archive', 'type': 'output'})
    pid = job['client_prompt_id']
    extra={**job.get('extra_data',{}),'create_time':int(job['created_at']*1000)}
    messages=[]
    if job.get('started_at'): messages.append(['execution_start',{'timestamp':int(job['started_at']*1000)}])
    if job.get('finished_at'): messages.append(['execution_success',{'timestamp':int(job['finished_at']*1000)}])
    return {'prompt': [0, pid, job.get('prompt', {}), extra, list(outputs)],
            'outputs': outputs, 'status': {'status_str': 'success' if job['status']=='completed' else 'error',
            'completed': job['status']=='completed', 'messages': messages}}


def middleware(settings_key, jobs_key, session_key, proxy_key, asset_handler):
    submission_lock = asyncio.Lock()
    # 本次开机里已经问到有的节点。整份清单好几 MB，从显卡取一遍要 20 秒，所以只问用到的
    confirmed = {'generation': None, 'nodes': set()}

    async def nodes_on_gpu(proxy, generation, wanted):
        if confirmed['generation'] != generation:
            confirmed.update(generation=generation, nodes=set())
        nodes = confirmed['nodes']
        client = await proxy.client()
        gate = asyncio.Semaphore(8)

        async def ask(name):
            url = URL(proxy.backend+'/object_info/'+quote(name, safe=''), encoded=True)
            async with gate, client.get(url, timeout=aiohttp.ClientTimeout(total=15)) as response:
                if response.status != 200:
                    raise aiohttp.ClientError()
                if name in await response.json():
                    nodes.add(name)
        await asyncio.gather(*(ask(name) for name in wanted-nodes))
        return nodes

    async def handle_editor(request, handler):
        front_value = os.environ.get('COMFY_EDITOR_STATIC', '')
        identity = request.get(IDENT)
        if not front_value or identity is None:
            return await handler(request)
        settings = request.app[settings_key]
        front = Path(front_value)
        db = request.app[DB_KEY]
        session = request.app[session_key]
        manager = request.app[jobs_key]
        uid = user_id(identity.email)
        uploads_file = Path(settings.state_dir).parent/'editor-users'/uid/'uploads.json'
        def uploads():
            return json.loads(uploads_file.read_text()) if uploads_file.exists() else {}
        def private_metadata(data):
            if isinstance(data,dict):
                for name in ('LoadImage','LoadImageMask'):
                    node=data.get(name,{})
                    image=node.get('input',{}).get('required',{}).get('image')
                    if isinstance(image,list) and image:image[0]=list(uploads())
                profile=session.profiles.get(os.environ.get('COMFY_EDITOR_PROFILE','moss-image'))
                if profile:list_installable(data,profile)
            return data
        raw_path = request.path
        path = raw_path[4:] if raw_path.startswith('/api/') else raw_path
        is_guest = not identity.is_owner
        if request.method not in ('GET','HEAD','OPTIONS') and request.headers.get('Origin') not in (None,f'https://{settings.public_host}'):
            raise web.HTTPForbidden()
        if raw_path == '/workspace':
            return web.Response(text=(Path(__file__).parent/'web/workspace.html').read_text(), content_type='text/html')
        if raw_path in ('/', '/index.html') and (is_guest or request.query.get('editor') == '1'):
            html = (front/'index.html').read_text()
            # Select the authenticated profile through upstream's multi-user
            # contract before its modules initialize browser caches and drafts.
            bootstrap=('<script>try{localStorage.setItem("Comfy.userId",'+json.dumps(uid)+');'
                'localStorage.setItem("Comfy.userName",'+json.dumps(identity.email).replace('<','\\u003c')+');'
                'addEventListener("storage",e=>{if(e.key==="Comfy.userId"&&e.newValue!=='+json.dumps(uid)+')location.reload()});}catch(e){}</script>')
            module=workspace_module(front,uid)
            if module is not None:
                # The import map keeps relative imports relative to /assets/.
                source_url='/assets/'+module[0].name
                target_url='/assets/'+module[0].name+'?private_scope='+uid
                bootstrap+='<script type="importmap">'+json.dumps({'imports':{source_url:target_url}})+'</script>'
            bridge=Path(__file__).parent/'web/studio-bridge.js'
            if bridge.is_file():
                bootstrap+='<script>'+bridge.read_text(encoding='utf-8').replace('__HOME__',json.dumps(STUDIO))+'</script>'
            html=html.replace('<head>','<head>'+bootstrap,1)
            return web.Response(text=html, content_type='text/html', headers={'Cache-Control':'no-store'})
        if raw_path.startswith(('/assets/', '/scripts/', '/locales/', '/fonts/')) or raw_path in ('/favicon.ico','/favicon.svg','/materialdesignicons.min.css','/build-manifest.json','/user.css'):
            if request.query.get('private_scope'):
                if request.query['private_scope']!=uid:raise web.HTTPNotFound()
                module=workspace_module(front,uid)
                if module is None or raw_path!='/assets/'+module[0].name:raise web.HTTPNotFound()
                return web.Response(text=module[1],content_type='text/javascript',headers={'Cache-Control':'private, no-store'})
            target = (front / raw_path.lstrip('/')).resolve()
            if target.is_relative_to(front.resolve()) and target.is_file():
                return web.FileResponse(target)
            # 页面固定会要这个文件，没有自定义样式就给空的，免得报错
            if raw_path == '/user.css':
                return web.Response(text='',content_type='text/css')
            raise web.HTTPNotFound()
        if path == '/users':
            if request.method != 'GET':
                raise web.HTTPForbidden()
            # Website authentication already selected this user's upstream profile.
            # Use the frontend's single-profile response to avoid a second selector.
            return web.json_response({'storage':'server','users':{uid:identity.email}})
        selected_user=request.headers.get('Comfy-User')
        if selected_user and selected_user!=uid and (raw_path.startswith('/api/') or path.startswith(('/userdata','/settings','/prompt','/queue','/history'))):
            return web.json_response({'error':'account_changed','message':'账号已切换，请刷新页面。'},status=409)
        if path.startswith(('/userdata', '/v2/userdata', '/settings','/templates/')):
            if request.method not in ('GET','POST','DELETE'):
                raise web.HTTPMethodNotAllowed(request.method, ['GET','POST','DELETE'])
            # A caller's supplied Comfy-User header is never trusted.
            url = 'http://127.0.0.1:18082' + (request.raw_path[4:] if request.raw_path.startswith('/api/') else request.raw_path)
            async with aiohttp.ClientSession() as client:
                async with client.request(request.method, url, headers={'Comfy-User':uid,
                    'Content-Type':request.content_type}, data=await request.read()) as response:
                    return web.Response(status=response.status, body=await response.read(),
                        headers={'Content-Type':response.headers.get('Content-Type','application/json'), 'Cache-Control':'private, no-store'})
        own = lambda: db.user_jobs(identity.email, 200, 0)
        if path=='/default_workflow':
            return web.json_response(json.loads((Path(settings.state_dir).parent/'editor-seeds/Anything-V5-local.json').read_text()))
        if path=='/global_subgraphs': return web.json_response({})
        if path.startswith('/internal/files/'):
            directory=path.rsplit('/',1)[-1]
            if directory=='input': return web.json_response([name+' [input]' for name in uploads()])
            return web.json_response([asset['id']+Path(asset['filename']).suffix+' [output]' for job in own() for asset in job.get('outputs',[])])
        if path in ('/object_info','/system_stats','/features','/embeddings','/extensions','/workflow_templates','/i18n') or path.startswith(('/object_info/','/experiment/models')):
            cache = Path(settings.state_dir)/'editor-cache'
            cache.mkdir(exist_ok=True)
            filename = cache/(hashlib.sha256(path.encode()).hexdigest()+'.json')
            defaults = {'/features':{},'/embeddings':[],'/extensions':[],'/workflow_templates':{},'/i18n':{}}
            if path in defaults:
                return web.json_response(defaults[path])
            generation = str(getattr(session.machine, 'session_started', None) or '')
            last_marker = cache/'last-generation.txt'
            last_generation = last_marker.read_text().strip() if last_marker.exists() else ''

            def entry_generation(cache_file):
                marker = cache_file.with_suffix('.generation')
                return marker.read_text().strip() if marker.exists() else ''

            def cache_matches(cache_file):
                if not cache_file.exists():
                    return False
                saved = entry_generation(cache_file)
                # 休眠会清空 session_started。离线编辑只使用最近一次成功取得的节点定义。
                if not generation:
                    return saved == last_generation
                return saved == generation

            whole = cache/(hashlib.sha256(b'/object_info').hexdigest()+'.json')

            def offline(cache_file):
                # 整份节点清单只用来画节点图，提交时会另外核对。没有就绪的显卡时，总比打开一张空画布好。
                if path == '/object_info':
                    return cache_file.exists()
                # 单个节点的要和整份清单是同一代，不然两边说法不一样
                if path.startswith('/object_info/'):
                    return cache_file.exists() and (not whole.exists() or entry_generation(cache_file) == entry_generation(whole))
                return cache_matches(cache_file)

            async def live_metadata():
                client = await request.app[proxy_key].client()
                timeout_s = 180 if path == '/object_info' or path.startswith('/object_info/') else 15
                async with client.get(request.app[proxy_key].backend+path, timeout=aiohttp.ClientTimeout(total=timeout_s)) as response:
                    if response.status != 200:
                        raise aiohttp.ClientError()
                    data = await response.json()
                if path=='/system_stats':
                    from importlib.metadata import version
                    data.setdefault('system',{})['installed_frontend_version']=version('comfyui-frontend-package')
                filename.write_text(json.dumps(data))
                if generation:
                    filename.with_suffix('.generation').write_text(generation)
                    last_marker.write_text(generation)
                return data

            # 显卡就绪时必须问当前后端。旧缓存不能当成模型已经就绪。
            if session.machine.state.value == 'ready':
                try:
                    return web.json_response(private_metadata(await live_metadata()))
                except (aiohttp.ClientError, asyncio.TimeoutError, json.JSONDecodeError):
                    return web.json_response({'error':'backend_unavailable','message':'当前画图后端不可用'}, status=503)
            # 休眠时只把缓存留给离线编辑。显卡和显存不返回旧值，只给界面要用的版本号；报错的话编辑器启动时会连着出错。
            if path=='/system_stats':
                system={'os':'','argv':[],'python_version':'','embedded_python':False,'comfyui_version':'','pytorch_version':''}
                if filename.exists():
                    system.update({k:v for k,v in json.loads(filename.read_text()).get('system',{}).items() if 'ram' not in k})
                return web.json_response({'system':{**system,'ram_total':0,'ram_free':0},'devices':[]})
            if offline(filename):
                return web.json_response(private_metadata(json.loads(filename.read_text())))
            if path.startswith('/object_info/'):
                if whole.exists():
                    info = json.loads(whole.read_text()); name=path.rsplit('/',1)[-1]
                    return web.json_response(private_metadata({name:info[name]} if name in info else {}))
            return web.json_response([] if path.startswith('/experiment/models') else {})
        if path=='/jobs' or path.startswith('/jobs/'):
            jobs=own()
            selected=path.split('/')[2] if path.startswith('/jobs/') else None
            chosen=next((j for j in jobs if j['client_prompt_id']==selected),None) if selected else None
            if selected and chosen is None: raise web.HTTPNotFound()
            if request.method=='POST':
                if selected and path.endswith('/cancel'):
                    await manager.cancel_job(chosen['id'])
                    return web.json_response({'status':'success'})
                raise web.HTTPForbidden()
            source='/opt/comfy-editor-upstream'
            if source not in sys.path: sys.path.insert(0,source)
            # Use upstream ComfyUI's jobs normalization and pagination unchanged.
            from comfy_execution.jobs import get_all_jobs,get_job
            running=[];pending=[];history={}
            for job in jobs:
                item=history_item(job)
                if job['status'] in ('running','archiving'):running.append(item['prompt'])
                elif job['status']=='queued':pending.append(item['prompt'])
                else:history[job['client_prompt_id']]=item
            if selected:return web.json_response(get_job(selected,running,pending,history))
            try:
                limit=max(1,min(200,int(request.query.get('limit',200))));offset=max(0,int(request.query.get('offset',0)))
            except ValueError:raise web.HTTPBadRequest()
            statuses=request.query.get('status','')
            normalized,total=get_all_jobs(running,pending,history,status_filter=statuses.split(',') if statuses else None,
                limit=limit,offset=offset,sort_by=request.query.get('sort_by','created_at'),sort_order=request.query.get('sort_order','desc'))
            return web.json_response({'jobs':normalized,'pagination':{'offset':offset,'limit':limit,'total':total,'has_more':offset+len(normalized)<total}})
        if path == '/prompt' and request.method == 'POST':
            if request.headers.get('Origin') not in (None, f'https://{settings.public_host}'):
                raise web.HTTPForbidden()
            async with submission_lock:
                body = await request.json()
                # 提交的人自己带编号，回复丢了可以原样再交一次，不会排两遍
                try:
                    prompt_id = str(uuid.UUID(body.get('prompt_id')))
                except (ValueError, TypeError, AttributeError):
                    prompt_id = None
                sent = db.get_job(prompt_id, include_prompt=False) if prompt_id else None
                if sent:
                    if (sent.get('submitted_by') or '').lower() == identity.email.lower():
                        return web.json_response({'prompt_id':prompt_id,'number':0,'node_errors':{}})
                    prompt_id = None
                if limit_reached(db, settings, identity.email):
                    return web.json_response({'error':'personal_job_limit'}, status=429)
                graph = body.get('prompt')
                if not isinstance(graph,dict) or not graph or len(graph)>1000:
                    return web.json_response({'error':'invalid_prompt'},status=400)
                # 就绪时必须问当前实例。休眠时缓存只用于拒绝明显不存在的节点，不能当成模型已就绪。
                schema = {}
                if session.machine.state.value == 'ready':
                    try:
                        wanted = {v['class_type'] for v in graph.values() if isinstance(v,dict) and isinstance(v.get('class_type'),str) and v['class_type']}
                        schema = await nodes_on_gpu(request.app[proxy_key], getattr(session.machine,'session_started',None), wanted)
                    except (aiohttp.ClientError, asyncio.TimeoutError, json.JSONDecodeError):
                        return web.json_response({'error':'backend_unavailable','message':'当前画图后端不可用'}, status=503)
                else:
                    schema_file = Path(settings.state_dir)/'editor-cache'/(hashlib.sha256(b'/object_info').hexdigest()+'.json')
                    schema = json.loads(schema_file.read_text()) if schema_file.exists() else {}
                missing = [str(v.get('class_type') if isinstance(v,dict) else 'invalid') for v in graph.values() if not isinstance(v,dict) or not isinstance(v.get('class_type'),str) or v['class_type'] not in schema]
                if missing:
                    return web.json_response({'error':{'type':'missing_node','message':'Unavailable nodes: '+', '.join(missing)},'node_errors':{}},status=400)
                for node in graph.values():
                    if node.get('class_type') in ('LoadImage','LoadImageMask'):
                        filename=str(node.get('inputs',{}).get('image','')).split(' [')[0]
                        if filename not in uploads():
                            return web.json_response({'error':{'type':'private_input_required','message':'Upload this image to your own workspace before running.'},'node_errors':{}},status=400)
                # The kit resolves input strings to archived assets. Check that
                # resolution before enqueueing, including custom loader nodes.
                from .queue import iter_input_string_values
                allowed_inputs=set(uploads().values())
                for _,_,value in iter_input_string_values(graph):
                    asset=manager._match_input_asset(value)
                    if asset and asset['id'] not in allowed_inputs:
                        return web.json_response({'error':{'type':'private_input_required','message':'Use an image uploaded to your own workspace.'},'node_errors':{}},status=400)
                # Keep browser workflow metadata; partner account credentials are not forwarded.
                extra = body.get('extra_data') or {}
                extra = {'extra_pnginfo':extra['extra_pnginfo']} if isinstance(extra,dict) and 'extra_pnginfo' in extra else {}
                job = await manager.enqueue_prompt(graph,profile_id=os.environ.get('COMFY_EDITOR_PROFILE','moss-image'),
                    submitted_by=identity.email, workflow_id='native-editor',extra_data=extra,client_prompt_id=prompt_id)
                return web.json_response({'prompt_id':job['client_prompt_id'],'number':0,'node_errors':{}})
        if path == '/prompt' and request.method == 'GET':
            return web.json_response({'exec_info':{'queue_remaining':sum(j['status'] in ('queued','running','archiving') for j in own())}})
        if path == '/queue' and request.method == 'GET':
            jobs = own()
            row=lambda j:[0,j['client_prompt_id'],{}, {}, []]
            return web.json_response({'queue_running':[row(j) for j in jobs if j['status'] in ('running','archiving')],
                'queue_pending':[row(j) for j in jobs if j['status']=='queued']})
        if path == '/queue' and request.method == 'POST':
            body=await request.json()
            ids=set(body.get('delete') or [])
            for job in own():
                if job['status']=='queued' and (body.get('clear') or job['client_prompt_id'] in ids):
                    await manager.cancel_job(job['id'])
            return web.json_response({})
        if path == '/interrupt' and request.method == 'POST':
            for job in own():
                if job['status']=='running':
                    await manager.cancel_job(job['id'])
            return web.json_response({})
        if path == '/history' or path.startswith('/history/'):
            if request.method != 'GET':
                raise web.HTTPForbidden()
            selected = path.split('/')[-1] if path.startswith('/history/') else None
            jobs=[j for j in own() if j['status']=='completed' and (selected is None or selected==j['client_prompt_id'])]
            return web.json_response({j['client_prompt_id']:history_item(db.get_job(j['id'],include_prompt=True)) for j in jobs})
        if path == '/view':
            upload=uploads().get(request.query.get('filename',''))
            if upload and request.query.get('type')=='input':
                request.match_info['asset_id']=upload
                return await asset_handler(request)
            aid=Path(request.query.get('filename','')).stem
            if not db.user_owns_asset(identity.email,aid):
                raise web.HTTPNotFound()
            if request.query.get('preview') and request.query.get('download') not in ('1','true'):
                asset=db.get_asset(aid)
                relative=(asset or {}).get('thumb_relpath')
                if relative:
                    thumbs=manager.thumbs_dir.resolve()
                    thumbnail=(thumbs/relative).resolve()
                    if thumbnail.is_relative_to(thumbs) and thumbnail.is_file():
                        return web.FileResponse(thumbnail,headers={'Cache-Control':'private, max-age=3600','Content-Type':'image/webp'})
            request.match_info['asset_id']=aid
            return await asset_handler(request)
        if path == '/upload/image' and request.method == 'POST':
            async with submission_lock:
                parsed=await manager._parse_upload_multipart(request)
                if len(parsed['data'])>25*1024*1024 or not parsed['mime'].startswith('image/'):
                    return web.json_response({'error':'image_upload_limit'},status=400)
                import io
                from PIL import Image
                try:
                    with Image.open(io.BytesIO(parsed['data'])) as image:
                        image.verify()
                except Exception:
                    return web.json_response({'error':'invalid_image'},status=400)
                filename=uid+'_'+uuid.uuid4().hex+Path(parsed['filename']).suffix.lower()
                asset=await manager.store_input_bytes(filename,parsed['data'],mime=parsed['mime'])
                mapping=uploads();mapping[filename]=asset['id']
                uploads_file.parent.mkdir(parents=True,exist_ok=True)
                temporary=uploads_file.with_suffix('.tmp');temporary.write_text(json.dumps(mapping));temporary.replace(uploads_file)
                return web.json_response({'name':filename,'subfolder':'','type':'input'})
        if path == '/ws':
            ws=web.WebSocketResponse(heartbeat=30)
            await ws.prepare(request)
            request.app[SOCKETS][ws]=request.transport
            # 早就画完的不再重报，不然每次打开都要把几百条旧记录发一遍。刚断线那一会儿画完的要补上
            previous={j['client_prompt_id']:j['status'] for j in own() if j['status']=='completed' and (j.get('finished_at') or 0)<time.time()-120}
            try:
                while not ws.closed:
                    jobs=own()
                    await ws.send_json({'type':'status','data':{'status':{'exec_info':{'queue_remaining':sum(j['status'] in ('queued','running','archiving') for j in jobs)}},'sid':uid}})
                    for job in jobs:
                        pid=job['client_prompt_id']; state=job['status']
                        if previous.get(pid)==state: continue
                        previous[pid]=state
                        if state=='running':
                            await ws.send_json({'type':'execution_start','data':{'prompt_id':pid}})
                        if state=='completed':
                            item=history_item(db.get_job(job['id'],include_prompt=True))
                            for node,output in item['outputs'].items():
                                await ws.send_json({'type':'executed','data':{'prompt_id':pid,'node':node,'display_node':node,'output':output}})
                            await ws.send_json({'type':'executing','data':{'prompt_id':pid,'node':None}})
                            await ws.send_json({'type':'execution_success','data':{'prompt_id':pid}})
                    try:
                        message=await asyncio.wait_for(ws.receive(),timeout=2)
                        if message.type in (aiohttp.WSMsgType.CLOSE,aiohttp.WSMsgType.CLOSED,aiohttp.WSMsgType.ERROR): break
                    except asyncio.TimeoutError: pass
            except (ConnectionError,RuntimeError): pass
            finally: request.app[SOCKETS].pop(ws,None)
            return ws
        if path.startswith(('/internal/', '/jobs')):
            if path.endswith('/folder_paths'): return web.json_response({})
            if path.endswith('/logs'): return web.json_response([])
        if path in ('/interrupt','/free','/queue','/upload/image','/upload/mask'):
            return web.json_response({'error':'use_private_workspace_controls'},status=403)
        return await handler(request)
    @web.middleware
    async def editor(request,handler):
        response=await handle_editor(request,handler)
        # 节点清单近 3 MB，每次重下要二十来秒。没变化就让浏览器用上次那份。
        if request.method=='GET' and request.path in ('/object_info','/api/object_info') and isinstance(response,web.Response) and response.status==200 and response.body:
            mark=hashlib.sha256(response.body).hexdigest()[:32]
            fresh={'ETag':'W/"'+mark+'"','Cache-Control':'private, no-cache'}
            if mark in request.headers.get('If-None-Match',''):
                return web.Response(status=304,headers=fresh)
            response.headers.update(fresh)
        # Compress private node schemas and workflows before the inter-server
        # transport, rather than waiting for the public reverse proxy.
        if (isinstance(response,web.Response) and not response.prepared
                and response.content_type=='application/json' and response.body
                and len(response.body)>1024 and 'Content-Encoding' not in response.headers):
            response.enable_compression()
        return response
    return editor
