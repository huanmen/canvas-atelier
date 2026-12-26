"""Pinned-host OpenSSH reverse tunnel to a server's loopback interface."""
import json
import os
from pathlib import Path
import re
import subprocess


def command(config, root, local_port):
    host, user = config['host'], config['user']
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}', host):
        raise ValueError('Invalid SSH host')
    if not re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}', user):
        raise ValueError('Invalid SSH user')
    for port in (config.get('port', 22), config['remote_port'], local_port):
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError('Invalid SSH port')
    return ['ssh', '-N', '-T', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
        '-o', 'ExitOnForwardFailure=yes', '-o', 'StrictHostKeyChecking=yes',
        '-o', 'UserKnownHostsFile=' + str(root / 'known_hosts'),
        '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
        '-i', str(root / 'identity'), '-p', str(config.get('port', 22)),
        '-R', f"127.0.0.1:{config['remote_port']}:127.0.0.1:{local_port}", f'{user}@{host}']


def alive(root=Path('/content/.kit-ssh')):
    try:
        os.kill(int((root / 'pid').read_text()), 0)
        return True
    except (OSError, ValueError):
        return False


def start(config, local_port, log_dir, root=Path('/content/.kit-ssh')):
    args = command(config, root, local_port)
    if alive(root):
        return
    if not config.get('private_key') or not config.get('known_hosts'):
        raise ValueError('SSH tunnel requires a private key and pinned host key')
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    root.chmod(0o700)
    for name, value in [('identity', config['private_key']), ('known_hosts', config['known_hosts'])]:
        fd = os.open(root / name, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            f.write(value.rstrip() + '\n')
        (root / name).chmod(0o600)
    # Do not pass bootstrap credentials to the SSH child.
    env = {k: v for k, v in os.environ.items() if k not in ('KIT_SSH_TUNNEL_JSON', 'CF_TUNNEL_TOKEN', 'HF_TOKEN')}
    with open(Path(log_dir) / 'ssh-tunnel.log', 'a') as log:
        process = subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL, stdout=log,
                                   stderr=subprocess.STDOUT, start_new_session=True)
    (root / 'pid').write_text(str(process.pid))
