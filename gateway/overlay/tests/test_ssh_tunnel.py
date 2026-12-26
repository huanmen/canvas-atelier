import importlib.util
from pathlib import Path
from types import SimpleNamespace
import pytest

spec = importlib.util.spec_from_file_location('kit_ssh_tunnel', Path(__file__).resolve().parents[1] / 'packages/colab/ssh_tunnel.py')
tunnel = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tunnel)


def config():
    return dict(host='server.example.test', user='comfy-tunnel', port=22, remote_port=18888,
                private_key='TEST FIXTURE ONLY', known_hosts='TEST PUBLIC HOST KEY')


def test_pinned_host_and_loopback_only(tmp_path):
    args = tunnel.command(config(), tmp_path, 8188)
    assert 'StrictHostKeyChecking=yes' in args
    assert args[args.index('-R') + 1] == '127.0.0.1:18888:127.0.0.1:8188'
    assert '-N' in args and '-T' in args
    assert 'TEST FIXTURE ONLY' not in str(args)


@pytest.mark.parametrize('field,value', [('host', '-oProxyCommand=bad'), ('user', 'user;bad'),
    ('remote_port', True), ('port', 0), ('remote_port', 65536)])
def test_invalid_config(field, value, tmp_path):
    cfg = config()
    cfg[field] = value
    with pytest.raises(ValueError):
        tunnel.command(cfg, tmp_path, 8188)


def test_restricted_files_and_environment(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(tunnel, 'alive', lambda root: False)
    monkeypatch.setattr(tunnel.subprocess, 'Popen', lambda args, **kwargs: calls.append((args, kwargs)) or SimpleNamespace(pid=42))
    monkeypatch.setenv('KIT_SSH_TUNNEL_JSON', 'secret')
    monkeypatch.setenv('HF_TOKEN', 'secret')
    root = tmp_path / 'private'
    tunnel.start(config(), 8188, tmp_path, root)
    assert (root / 'identity').read_text() == 'TEST FIXTURE ONLY\n'
    assert 'KIT_SSH_TUNNEL_JSON' not in calls[0][1]['env']
    assert 'HF_TOKEN' not in calls[0][1]['env']
    assert calls[0][1]['start_new_session'] is True
    assert (root / 'pid').read_text() == '42'
