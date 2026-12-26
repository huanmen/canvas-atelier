"""Offline mask job acceptance; all upstream calls are mocked."""
import base64
import io
import json
import time
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from PIL import Image
import test_backend as fixture
import mask_composite as mc
import test_mask_crop
import server


def png(color, size=(8, 8), selected=False):
    im = Image.new('L' if isinstance(color, int) else 'RGBA', size, color)
    if selected:
        im.putpixel((3, 3), 255)
    out = io.BytesIO()
    im.save(out, 'PNG')
    return out.getvalue()


class MaskJobs(unittest.TestCase):
    setUpClass = classmethod(fixture.HTTPTests.setUpClass.__func__)
    tearDownClass = classmethod(fixture.HTTPTests.tearDownClass.__func__)
    request = fixture.HTTPTests.request

    def setUp(self):
        fixture.HTTPTests.setUp(self)
        self.data_patch = patch.object(server, 'DATA_DIR', Path(self.tmp.name))
        self.data_patch.start()
        self.addCleanup(self.data_patch.stop)
        self.original = png((10, 20, 30, 255))
        self.result = png((240, 60, 90, 255))
        self.mask = self.asset(png(0, selected=True))
        self.ref = self.asset(self.original)
        self.upload = patch('server.upload_ref_to_comfy', return_value='ref.png')
        self.upload_mock = self.upload.start()
        self.addCleanup(self.upload.stop)
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"p"}', 'application/json')

    def asset(self, data):
        return self.request('POST', 'assets', {'dataUrl': 'data:image/png;base64,' + base64.b64encode(data).decode()})[1]['asset']['id']

    def submit(self, **changes):
        body = dict(source='shared:moss', styleId='moss', mode='edit', prompt='换成红色',
                    references=[{'assetId': self.ref}], maskAssetId=self.mask)
        body.update(changes)
        return self.request('POST', 'jobs', body)

    def remote(self, job, **changes):
        r = dict(id='remote', client_prompt_id=job['comfyPromptId'], status='completed',
                 finished_at=time.time(), outputs=[dict(id='raw', mime='image/png')])
        r.update(changes)
        def response(method, path, *args, **kwargs):
            if path.startswith('/_gate/jobs'):
                return 200, json.dumps({'jobs': [r]}).encode(), 'application/json'
            return 200, self.result, 'image/png'
        self.comfy.side_effect = response

    def test_1_validation_before_submission(self):
        self.assertEqual(self.submit(feather='bad')[0], 400)
        self.comfy.assert_not_called()
        self.upload_mock.assert_not_called()

    def test_2_empty_mask(self):
        self.assertEqual(self.submit(maskAssetId=self.asset(png(0)))[0], 400)
        self.comfy.assert_not_called()

    def test_3_sidecar_retained_until_job_commit(self):
        job = self.submit()[1]['job']
        self.remote(job)
        with patch.object(server.DB, 'update_active_job', side_effect=RuntimeError('db offline')):
            try:
                server.sync_user_comfy_jobs({'id': 'u1', 'username': 'u1'})
            except RuntimeError:
                pass
        self.assertTrue((server.DATA_DIR / 'masks' / (job['id'] + '.json')).exists())

    def test_4_bad_composite_does_not_break_list(self):
        job = self.submit()[1]['job']
        self.remote(job)
        self.result = b'corrupt'
        status, body = self.request('GET', 'jobs')
        self.assertEqual(status, 200)
        self.assertEqual(body['jobs'][0]['status'], 'failed')
        self.assertIsNone(body['jobs'][0]['imageUrl'])

    def test_5_raw_archive_hidden_before_sync(self):
        job = self.submit()[1]['job']
        self.remote(job)
        self.assertEqual(self.request('GET', 'works')[1]['works'], [])

    def test_full_http_and_refresh_with_and_without_feather(self):
        for feather in (0, 3):
            with self.subTest(feather=feather):
                self.comfy.side_effect = None
                job = self.submit(feather=feather)[1]['job']
                self.remote(job)
                jobs = self.request('GET', 'jobs')[1]['jobs']
                done = next(j for j in jobs if j['id'] == job['id'])
                self.assertEqual(done['status'], 'done')
                works = self.request('GET', 'works')[1]['works']
                work = next(w for w in works if w['id'] == done['workId'])
                self.assertEqual(done['imageUrl'], work['url'])
                raw = self.request('GET', work['url'].removeprefix('/_studio/'))[1]
                actual = Image.open(io.BytesIO(raw)).convert('RGBA')
                for y in range(8):
                    for x in range(8):
                        if (x, y) != (3, 3):
                            self.assertEqual(actual.getpixel((x, y)), (10, 20, 30, 255))
                self.assertNotEqual(actual.getpixel((3, 3)), (10, 20, 30, 255))
                server.DB = fixture.StudioDB(server.DB.db_path)
                again = next(j for j in self.request('GET', 'jobs')[1]['jobs'] if j['id'] == job['id'])
                self.assertEqual(again['imageUrl'], work['url'])
                self.assertEqual(self.request('GET', work['url'].removeprefix('/_studio/'))[1], raw)
                self.assertFalse((server.DATA_DIR / 'masks' / (job['id'] + '.json')).exists())

    def test_model_gets_crop_and_product_keeps_size(self):
        im, mask = test_mask_crop.picture(), test_mask_crop.selection((216, 176, 413, 346))
        self.ref, self.mask = self.asset(test_mask_crop.encode(im)), self.asset(test_mask_crop.encode(mask))
        self.result = test_mask_crop.encode(Image.new('RGB', (1024, 960), (255, 0, 0)))
        self.upload_mock.side_effect = ['crop.png', 'mask.png']
        status, body = self.submit(feather=4)
        self.assertEqual(status, 202)
        picture_call, mask_call = self.upload_mock.call_args_list
        sent = Image.open(io.BytesIO(picture_call[0][3]))
        box = mc.crop_box(test_mask_crop.encode(mask))
        self.assertEqual(sent.size, (box[2] - box[0], box[3] - box[1]))
        self.assertEqual(picture_call[0][2], 'image/png')
        sent_mask = Image.open(io.BytesIO(mask_call[0][3])).convert('L')
        self.assertEqual(sent_mask.tobytes(), mask.crop(box).tobytes())
        graph = self.comfy.call_args[1]['json_body']['prompt']
        self.assertEqual({n['inputs']['image'] for n in graph.values() if n['class_type'] == 'LoadImage'}, {'crop.png', 'mask.png'})
        self.remote(body['job'])
        done = self.request('GET', 'jobs')[1]['jobs'][0]
        self.assertEqual(done['status'], 'done')
        out = Image.open(io.BytesIO(self.request('GET', done['imageUrl'].removeprefix('/_studio/'))[1])).convert('RGB')
        self.assertEqual(out.size, im.size)
        self.assertEqual(out.getpixel((300, 260)), (255, 0, 0))
        self.assertEqual(Image.composite(im, out, mask).tobytes(), im.tobytes())

    def test_sidecar_from_previous_version_still_composites(self):
        job = self.submit()[1]['job']
        side = server.DATA_DIR / 'masks' / (job['id'] + '.json')
        saved = json.loads(side.read_text(encoding='utf-8'))
        saved.pop('box', None)
        side.write_text(json.dumps(saved), encoding='utf-8')
        self.remote(job)
        self.assertEqual(self.request('GET', 'jobs')[1]['jobs'][0]['status'], 'done')

    def test_edit_without_mask_sends_original(self):
        self.assertEqual(self.submit(maskAssetId='')[0], 202)
        self.assertEqual(self.upload_mock.call_args[0][3], self.original)

    def test_invalid_inputs_never_upload(self):
        for changes in ({'feather': -1}, {'feather': 25}, {'feather': 1.5}, {'feather': True},
                        {'references': []}, {'maskAssetId': self.asset(b'invalid')},
                        {'maskAssetId': self.asset(png(255, (2, 2)))},
                        {'mode': 't2i'}, {'source': 'shared:krea'}, {'feather': '²'}):
            with self.subTest(changes=changes):
                status, body = self.submit(**changes)
                self.assertEqual(status, 400)
                self.assertTrue(body['error']['message'])
        with patch('mask_composite.MAX_MASK_PIXELS', 32):
            self.assertEqual(self.submit()[0], 400)
        self.upload_mock.assert_not_called()
        self.comfy.assert_not_called()

    def test_missing_pillow_only_blocks_mask(self):
        import sys
        with patch.dict(sys.modules, {'mask_composite': None}):
            status, body = self.submit()
            self.assertEqual(status, 400)
            self.assertIn('Pillow', body['error']['message'])
            self.comfy.assert_not_called()
            self.assertEqual(self.submit(maskAssetId='')[0], 202)

    def test_sidecar_write_failure_before_upload(self):
        with patch.object(Path, 'write_text', side_effect=OSError('disk full')):
            self.assertEqual(self.submit()[0], 400)
        self.comfy.assert_not_called()
        self.upload_mock.assert_not_called()

    def test_submission_failure_cleans_sidecar(self):
        for failure in (503, OSError('network')):
            self.comfy.side_effect = failure if isinstance(failure, Exception) else None
            self.comfy.return_value = (503, b'{}', 'application/json')
            self.assertNotEqual(self.submit()[0], 202)
            self.assertEqual(list((server.DATA_DIR / 'masks').glob('*.json')), [])

    def test_sidecar_exists_at_upload_and_submission(self):
        def uploaded(*args):
            self.assertEqual(len(list((server.DATA_DIR / 'masks').glob('*.json'))), 1)
            return 'ref.png'
        self.upload_mock.side_effect = uploaded
        self.assertEqual(self.submit()[0], 202)

    def test_two_tabs_and_database_failure_retry(self):
        job = self.submit()[1]['job']
        self.remote(job)
        with patch.object(server.DB, 'update_active_job', side_effect=RuntimeError('offline')):
            self.assertEqual(self.request('GET', 'jobs')[0], 200)
        server.DB = fixture.StudioDB(server.DB.db_path)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.request('GET', 'jobs'), range(2)))
        self.assertTrue(all(r[0] == 200 and r[1]['jobs'][0]['status'] == 'done' for r in results))
        self.assertEqual(len(server.DB.list_works('u1')), 1)
        self.assertEqual(len(list((server.WORKS_DIR / 'u1').glob('*.png'))), 1)

    def test_restart_after_each_persistence_step(self):
        steps = [('os.replace', server.os.replace), ('DB.create_work', server.DB.create_work),
                 ('DB.update_active_job', server.DB.update_active_job), ('Path.unlink', Path.unlink)]
        for index, (name, original) in enumerate(steps):
            with self.subTest(step=name):
                self.comfy.side_effect = None
                self.comfy.return_value = (200, json.dumps({'prompt_id': f'p{index}'}).encode(), 'application/json')
                job = self.submit()[1]['job']
                self.remote(job)
                def crash(*args, **kwargs):
                    original(*args, **kwargs)
                    raise SystemExit('simulated crash')
                target = 'pathlib.Path.unlink' if name == 'Path.unlink' else 'server.' + name
                with patch(target, side_effect=crash, autospec=True):
                    with self.assertRaises(SystemExit):
                        server._composite_mask_result({'id': 'u1'}, job, '/_studio/comfy-asset/raw', 'fixture')
                server.DB = fixture.StudioDB(server.DB.db_path)
                server._composite_mask_result({'id': 'u1'}, job, '/_studio/comfy-asset/raw', 'fixture')
                self.assertEqual(server.DB.get_job('u1', job['id'])['status'], 'done')
                self.assertEqual(len(server.DB.list_works('u1')), index + 1)

    def test_transient_download_errors_retry_and_expire(self):
        job = self.submit()[1]['job']
        for age, error in ((0, OSError('offline')), (0, 503), (601, 503)):
            self.remote(job, finished_at=time.time() - age)
            remote = self.comfy.side_effect
            def failing(method, path, *args, **kwargs):
                if path.startswith('/_gate/archive'):
                    if isinstance(error, Exception):
                        raise error
                    return error, b'{}', 'application/json'
                return remote(method, path, *args, **kwargs)
            self.comfy.side_effect = failing
            saved = self.request('GET', 'jobs')[1]['jobs'][0]
            self.assertEqual(saved['status'], 'failed' if age else 'running')
            self.assertEqual(saved['stage'], '保存')
            self.assertIsNone(saved['imageUrl'])
        self.assertTrue((server.DATA_DIR / 'masks' / (job['id'] + '.json')).exists())
        self.assertFalse(any(c.args[:2] == ('POST', '/api/prompt') for c in self.comfy.call_args_list[1:]))

    def test_transient_failure_can_recover_next_poll(self):
        job = self.submit()[1]['job']
        self.remote(job)
        response = self.comfy.side_effect
        with patch('server.comfy_request', side_effect=lambda m, p, *a, **kw:
                   (503, b'', '') if '/archive/' in p else response(m, p, *a, **kw)):
            self.assertEqual(self.request('GET', 'jobs')[1]['jobs'][0]['status'], 'running')
        self.assertEqual(self.request('GET', 'jobs')[1]['jobs'][0]['status'], 'done')

    def test_missing_and_corrupt_sidecars_fail_permanently(self):
        for content in (None, 'bad json'):
            self.comfy.side_effect = None
            job = self.submit()[1]['job']
            side = server.DATA_DIR / 'masks' / (job['id'] + '.json')
            if content is None:
                side.unlink()
            else:
                side.write_text(content)
            self.remote(job)
            saved = next(j for j in self.request('GET', 'jobs')[1]['jobs'] if j['id'] == job['id'])
            self.assertEqual(saved['status'], 'failed')
            self.assertIn('图已生成', saved['errorMessage'])
            self.assertIsNone(saved['imageUrl'])
            if content:
                self.assertTrue(side.exists())

    def test_remote_terminal_states_clean_sidecar(self):
        for status in ('canceled', 'cancelled', 'failed', 'error', 'interrupted'):
            self.comfy.side_effect = None
            job = self.submit()[1]['job']
            self.remote(job, status=status)
            self.request('GET', 'jobs')
            self.assertFalse((server.DATA_DIR / 'masks' / (job['id'] + '.json')).exists())

    def test_interrupted_job_releases_its_gateway_slot(self):
        """网关把中断的任务仍算进行中，不取消就一直占着用户的名额。"""
        for mask in (self.mask, ''):
            for cancel_works in (True, False):
                with self.subTest(mask=bool(mask), cancel_works=cancel_works):
                    self.comfy.side_effect = None
                    job = self.submit(maskAssetId=mask)[1]['job']
                    calls = []
                    def response(method, path, *args, **kwargs):
                        calls.append((method, path))
                        if method == 'POST':
                            if not cancel_works:
                                raise OSError('gateway offline')
                            return 200, b'{}', 'application/json'
                        return 200, json.dumps({'jobs': [{'id': 'job_x', 'client_prompt_id': job['comfyPromptId'],
                            'status': 'interrupted', 'error_message': 'input rehydrate connection error'}]}).encode(), 'application/json'
                    self.comfy.side_effect = response
                    seen = next(j for j in self.request('GET', 'jobs')[1]['jobs'] if j['id'] == job['id'])
                    self.assertEqual(seen['status'], 'failed')
                    self.assertIn(('POST', '/_gate/jobs/job_x/cancel'), calls)
                    self.request('GET', 'jobs')
                    self.assertEqual(sum(c[0] == 'POST' for c in calls), 1)

    def test_archive_filter_unbounded_by_local_job_limit(self):
        job = self.submit()[1]['job']
        self.remote(job)
        for i in range(45):
            server.DB.create_job('u1', {'id': f'new_{i}'})
        self.assertEqual(self.request('GET', 'works')[1]['works'], [])
        server.DB.update_job('u1', job['id'], comfyJobId='remote', comfyPromptId='other')
        self.assertEqual(self.request('GET', 'works')[1]['works'], [])

    def test_second_user_cannot_access_inputs_jobs_or_product(self):
        for aid in (self.ref, self.mask):
            self.assertEqual(self.request('GET', 'assets/' + aid, user='u2')[0], 404)
        foreign = self.request('POST', 'assets', {'dataUrl': fixture.IMAGE}, user='u2')[1]['asset']['id']
        self.assertEqual(self.submit(maskAssetId=foreign)[0], 400)
        self.assertEqual(self.submit(references=[{'assetId': foreign}])[0], 400)
        job = self.submit()[1]['job']
        self.assertEqual(self.request('POST', 'jobs/' + job['id'] + '/cancel', {}, user='u2')[0], 404)
        self.remote(job)
        done = self.request('GET', 'jobs')[1]['jobs'][0]
        self.assertEqual(self.request('GET', done['imageUrl'].removeprefix('/_studio/'), user='u2')[0], 404)
        self.assertEqual(self.request('GET', 'jobs', user='u2')[1]['jobs'], [])
        self.assertEqual(self.request('GET', 'works', user='u2')[1]['works'], [])

    def test_one_failed_mask_does_not_stop_other_job(self):
        job = self.submit()[1]['job']
        normal = server.DB.create_job('u1', {'comfyPromptId': 'normal'})
        self.remote(job)
        response = self.comfy.side_effect
        self.result = b'broken'
        def mixed(method, path, *args, **kwargs):
            status, body, mime = response(method, path, *args, **kwargs)
            if path.startswith('/_gate/jobs'):
                data = json.loads(body)
                data['jobs'].append(dict(id='normal', client_prompt_id='normal', status='completed',
                                         outputs=[dict(id='normal-image', mime='image/png')]))
                body = json.dumps(data).encode()
            return status, body, mime
        self.comfy.side_effect = mixed
        status, body = self.request('GET', 'jobs')
        self.assertEqual(status, 200)
        saved = {j['id']: j for j in body['jobs']}
        self.assertEqual(saved[job['id']]['status'], 'failed')
        self.assertEqual(saved[normal['id']]['imageUrl'], '/_studio/comfy-asset/normal-image')

    def test_defaulted_migration_is_repeatable_and_old_insert_works(self):
        import sqlite3
        path = Path(self.tmp.name) / 'legacy.db'
        fixture.StudioDB(path)
        with sqlite3.connect(path) as con:
            con.execute('ALTER TABLE jobs DROP COLUMN is_mask')
            con.execute('ALTER TABLE jobs DROP COLUMN stage')
        for _ in range(2):
            legacy = fixture.StudioDB(path)
            with sqlite3.connect(path) as con:
                con.execute("INSERT INTO jobs (id,user_id,canvas_id,node_id,style_id,source,model_label,ratio,prompt,status,created_at) VALUES (?, 'u1','','','','shared','','','','queued',0)", (str(_),))
            self.assertFalse(legacy.get_job('u1', str(_))['isMask'])

    def test_stale_remote_snapshots_cannot_overwrite_done(self):
        for state in ('queued', 'running', 'archiving', 'cancelled', 'failed', 'error', 'interrupted'):
            with self.subTest(state=state):
                self.comfy.side_effect = None
                job = self.submit()[1]['job']
                self.remote(job, status=state)
                reached = threading.Barrier(2)
                release = threading.Event()
                update = server.DB.update_active_job
                def delayed(*args, **kwargs):
                    if threading.current_thread().name.startswith('stale'):
                        reached.wait(timeout=10)
                        self.assertTrue(release.wait(timeout=10))
                    return update(*args, **kwargs)
                with patch.object(server.DB, 'update_active_job', side_effect=delayed):
                    with ThreadPoolExecutor(max_workers=1, thread_name_prefix='stale') as pool:
                        future = pool.submit(self.request, 'GET', 'jobs')
                        try:
                            reached.wait(timeout=10)
                            server._composite_mask_result({'id': 'u1'}, job, '/_studio/comfy-asset/raw', 'fixture', remote_id='remote')
                        finally:
                            release.set()
                        saved = next(j for j in future.result()[1]['jobs'] if j['id'] == job['id'])
                self.assertEqual(saved['status'], 'done')
                self.assertEqual(saved['comfyJobId'], 'remote')
                self.assertEqual(self.request('GET', 'jobs')[1]['jobs'][0]['status'], 'done')

    def test_stale_composite_error_and_user_cancel_cannot_overwrite_done(self):
        for case in ('transient', 'expired', 'cancel'):
            with self.subTest(case=case):
                self.comfy.side_effect = None
                job = self.submit()[1]['job']
                if case == 'cancel':
                    server.DB.update_job('u1', job['id'], comfyJobId='remote')
                self.remote(job, finished_at=time.time() - (601 if case == 'expired' else 0))
                response = self.comfy.side_effect
                def upstream(method, path, *args, **kwargs):
                    if threading.current_thread().name.startswith('stale') and '/archive/' in path:
                        return 503, b'', ''
                    return response(method, path, *args, **kwargs)
                self.comfy.side_effect = upstream
                reached = threading.Barrier(2)
                release = threading.Event()
                update = server.DB.update_active_job
                def delayed(*args, **kwargs):
                    if threading.current_thread().name.startswith('stale'):
                        reached.wait(timeout=10)
                        self.assertTrue(release.wait(timeout=10))
                    return update(*args, **kwargs)
                with patch.object(server.DB, 'update_active_job', side_effect=delayed):
                    with ThreadPoolExecutor(max_workers=1, thread_name_prefix='stale') as pool:
                        future = (pool.submit(self.request, 'POST', 'jobs/' + job['id'] + '/cancel', {})
                                  if case == 'cancel' else pool.submit(self.request, 'GET', 'jobs'))
                        try:
                            reached.wait(timeout=10)
                            server._composite_mask_result({'id': 'u1'}, job, '/_studio/comfy-asset/raw', 'fixture')
                        finally:
                            release.set()
                        self.assertEqual(future.result()[0], 200)
                self.assertEqual(server.DB.get_job('u1', job['id'])['status'], 'done')

    def test_missing_sidecar_recovers_existing_deterministic_product(self):
        job = self.submit()[1]['job']
        self.remote(job)
        done = self.request('GET', 'jobs')[1]['jobs'][0]
        server.DB.update_job('u1', job['id'], status='running', workId=None, imageUrl=None)
        server.DB = fixture.StudioDB(server.DB.db_path)
        recovered = self.request('GET', 'jobs')[1]['jobs'][0]
        self.assertEqual(recovered['status'], 'done')
        self.assertEqual(recovered['imageUrl'], done['imageUrl'])
        self.assertEqual(recovered['comfyJobId'], 'remote')
        self.assertEqual(len(server.DB.list_works('u1')), 1)

    def test_exif_orientation_matches_browser_selection(self):
        from PIL import ImageOps
        im = Image.new('RGB', (6, 4))
        im.putdata([(x * 30, y * 50, 60) for y in range(4) for x in range(6)])
        exif = Image.Exif()
        exif[274] = 6
        output = io.BytesIO()
        im.save(output, 'JPEG', exif=exif)
        self.ref = self.asset(output.getvalue())
        base = ImageOps.exif_transpose(Image.open(io.BytesIO(output.getvalue()))).convert('RGBA')
        self.assertEqual(base.size, (4, 6))
        mask = Image.new('L', base.size, 0)
        mask.putpixel((1, 2), 255)
        blob = io.BytesIO()
        mask.save(blob, 'PNG')
        self.mask = self.asset(blob.getvalue())
        self.result = png((250, 20, 20, 255), base.size)
        job = self.submit()[1]['job']
        self.remote(job)
        done = self.request('GET', 'jobs')[1]['jobs'][0]
        self.assertEqual(done['status'], 'done')
        raw = self.request('GET', done['imageUrl'].removeprefix('/_studio/'))[1]
        result = Image.open(io.BytesIO(raw)).convert('RGBA')
        for y in range(6):
            for x in range(4):
                self.assertEqual(result.getpixel((x, y)), (250, 20, 20, 255) if (x, y) == (1, 2) else base.getpixel((x, y)))

    def test_missing_finished_at_uses_stable_deadline(self):
        job = self.submit()[1]['job']
        with server.DB._conn() as con:
            con.execute('UPDATE jobs SET created_at=? WHERE id=?', (int((time.time() - 601) * 1000), job['id']))
        self.remote(job, finished_at=None)
        response = self.comfy.side_effect
        self.comfy.side_effect = lambda m, p, *a, **kw: (503, b'', '') if '/archive/' in p else response(m, p, *a, **kw)
        saved = self.request('GET', 'jobs')[1]['jobs'][0]
        self.assertEqual(saved['status'], 'failed')
        self.assertIn('十分钟', saved['errorMessage'])

    def test_feather_matches_pixelwise_minimum(self):
        from PIL import ImageChops, ImageFilter
        image = Image.new('L', (20, 20))
        image.putdata([(i * 47) % 256 for i in range(400)])
        blurred = image.filter(ImageFilter.GaussianBlur(3))
        self.assertEqual(ImageChops.darker(image, blurred).tobytes(),
                         bytes(min(a, b) for a, b in zip(image.tobytes(), blurred.tobytes())))


if __name__ == '__main__':
    unittest.main()
