# 显卡网关

这里只有盖在 [comfy-colab-kit](https://github.com/FireTable/comfy-colab-kit)（MIT，作者 FireTable）固定版本 `5b9e205` 上的改动，不是完整程序。

```bash
bash apply.sh ~/atelier-gateway     # 下载上游并盖上改动
```

安装和基本配置按上游的 README。多人用时的配置见盖上去的 `deploy/INVITED_USERS.md`、`deploy/invited.env.example` 和 `deploy/NATIVE_EDITOR.md`。

## 加了什么

| 功能 | 文件 |
| --- | --- |
| 每个人只看得到自己的任务和图 | `apps/gate/workspace.py`、`token_login.py` |
| 成员密钥、每日张数、每月总额度 | `apps/gate/members.py` |
| 有任务自动开机；没货隔 5 分钟再试，其他拒绝就停下等管理员 | `apps/gate/queue.py`、`stopper.py` |
| 估计还要等多久 | `apps/gate/eta.py` |
| 每人独立的 ComfyUI 节点编辑器，能嵌进画布 | `apps/gate/native_editor.py`、`web/studio-bridge.js` |
| 用官方 Colab REST 接口申请显卡，同一请求超时后重试不会多开一台 | `colab_rest_backend.py`、`colab-rest` |
| 模型和工作流登记 | `profiles/examples/moss-image/` |

## 额外的环境变量

| 变量 | 说明 |
| --- | --- |
| `STUDIO_ORIGIN`、`HANDOFF_ALLOWED_ORIGINS` | 画布的网址，例如 `https://studio.example.com` |
| `COLAB_BIN` | 填 `colab-rest` 的完整路径，才会走 REST 接口。网关装在虚拟环境里时，把这个文件第一行改成那个环境的 Python |
| `COLAB_REST_ALLOCATION` | 填 `1` 启用 REST 接口 |
| `COLAB_QUOTA_PROJECT` | 你的 Google Cloud 项目编号，要先在里面启用 Colab API |
| `COLAB_REST_STATE` | 保存申请记录的文件，要放在网关可写的目录 |

开机、关机和花费上限（`IDLE_TIMEOUT_MIN`、`MAX_SESSION_HOURS`、`MONTHLY_CU_BUDGET`、`MIN_CU_BALANCE` 等）是上游自带的设置。

## 管理员的访问密钥

画布后端用这个密钥连网关。在装网关的机器上，用网关自己的 Python 运行一次（邮箱要和 `OWNER_EMAILS` 一致），把打印出来的 `token` 填进画布后端的 `secrets.json`：

```bash
cd ~/atelier-gateway
PYTHONPATH=apps python -c "from gate.db import GateDB; print(GateDB('data/state/gate.db').create_direct_token('owner@example.com', 'Administrator')['token'])"
```

成员的密钥之后由画布的“账号管理”自动生成。

## 使用前

Colab 的[附加条款](https://research.google.com/colaboratory/tos_v6.html)不允许把它直接或间接提供给第三方，也不允许用多个账号绕过限额。给别人用之前请自己确认，或者换成允许多人使用的显卡。
