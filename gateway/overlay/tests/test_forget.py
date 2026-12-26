"""删掉的任务不会从显卡历史里复活。"""
import uuid
from pathlib import Path

import pytest
from gate.app import JOBS
from test_durable_queue import SESSION, FakeComfyBackend, FakeGDriveServer, State
from test_durable_queue import _make_gate_client, _sample_prompt, _wait_for


@pytest.mark.asyncio
async def test_deleted_job_does_not_come_back(tmp_path: Path) -> None:
    async with FakeGDriveServer(tmp_path / "gdrive_srv") as gd, FakeComfyBackend() as comfy:
        oauth_file = tmp_path / "gdrive_oauth.json"
        gd.write_oauth_file(oauth_file)
        app, client = _make_gate_client(tmp_path, comfy.base_url, oauth_file=oauth_file)
        await client.start_server()
        try:
            wr = await client.post("/_gate/wake", json={"profile": "moss-image"})
            assert wr.status == 202
            await _wait_for(lambda: app[SESSION].machine.state == State.READY)

            direct_pid = str(uuid.uuid4())
            out_name = "moss_banding_fix_00001_.png"
            comfy.outputs[out_name] = comfy.default_output_bytes
            prompt_graph = _sample_prompt("penguin holding coffee mug in Antarctica", seed=123456)
            comfy.history[direct_pid] = {
                "prompt": [0, direct_pid, prompt_graph, {"client_id": "direct-tab"}, []],
                "outputs": {
                    "26": {
                        "images": [{"filename": out_name, "subfolder": "", "type": "output"}],
                    }
                },
                "status": {"status_str": "success", "completed": True, "messages": []},
            }

            sync1 = await client.post("/_gate/jobs/sync")
            assert sync1.status == 200
            s1_json = await sync1.json()
            assert s1_json == {"ok": True, "ingested": 1}

            job = (await (await client.get("/_gate/jobs")).json())["jobs"][0]
            gone = await client.delete(f"/_gate/jobs/{job['id']}?delete_files=1")
            assert gone.status == 200
            # 显卡没关，历史里还有它；再同步几次都不能捡回来
            for _ in range(2):
                assert await (await client.post("/_gate/jobs/sync")).json() == {"ok": True, "ingested": 0}
            assert (await (await client.get("/_gate/jobs")).json())["total"] == 0
            # 记号只管三天，过期后同编号的新任务照常捡
            queue = app[JOBS]
            assert queue._forgotten(direct_pid)
            with queue.db._get_conn() as conn:
                conn.execute("UPDATE deleted_prompts SET at = at - ?", (4 * 86400,))
            assert not queue._forgotten(direct_pid)
            queue._forgotten("", direct_pid)

            # 别的漏存任务照常捡
            other = str(uuid.uuid4())
            comfy.history[other] = {**comfy.history[direct_pid], "prompt": [1, other, prompt_graph, {}, []]}
            assert await (await client.post("/_gate/jobs/sync")).json() == {"ok": True, "ingested": 1}
        finally:
            await client.close()
