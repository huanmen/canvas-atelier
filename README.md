# 画布工坊 · Canvas Atelier

给自己和几个朋友用的 AI 生图画布，自己部署。卡片放在无限画布上，连起来就是一条处理步骤；模型可以用云端显卡上的 ComfyUI，也可以用任何兼容 OpenAI 格式的生图接口。

![画布和模板库](docs/images/canvas.png)

> **English** — A self-hosted infinite canvas for AI image making, built for one admin and a handful of friends. React front end, dependency-light Python back end, and an overlay for [comfy-colab-kit](https://github.com/FireTable/comfy-colab-kit) that wakes a single cloud GPU on demand. The UI and docs are in Chinese. MIT licensed.

## 能做什么

- **画布**：文生图、图生图、改图、涂抹局部、放大、抠图、照姿势或线稿出图。框选、撤销、小地图、自动排版都有。
- **工作流和模板**：工作流是一套处理步骤，自己填内容；模板是写好描述、带效果图的工作流，点一下放到画布上，不会自动出图。仓库自带 200 多个模板，中英文描述可以互换。
- **两类模型来源**：
  - 共享显卡：一台显卡大家排队用，有人提交才开机，空闲后自动关。
  - 外部接口：管理员提供给大家的，或者每个人自己填的。显卡用不了时，这些照常能用。
- **AI 助手**：能聊天、看图、润色描述，也能直接在画布上放卡片、连线、开始生成，每一步都能撤销。优先走 Responses 接口，不支持时退回 Chat Completions。
- **账号**：不开放注册，管理员增删成员，给每个人分别设显卡和外部接口的每日张数。
- **作品库**：搜索、收藏、打包下载，删掉的先进回收站，最多留 3 天。
- **高级编辑器**：管理员可以把卡片打开成 ComfyUI 节点图，改完放回画布。

![模板库](docs/images/gallery.png)

## 组成

```
浏览器 ──► Caddy ──┬─► 网页静态文件              web/
                  ├─► /api/*      影策（登录和账号）    另行安装
                  └─► /_studio/*  后端适配器          server/ ──► 外部生图、对话接口
                                     │
                                     └─► 显卡网关      gateway/ ──► 云端显卡上的 ComfyUI
```

| 目录 | 内容 |
| --- | --- |
| `web/` | 网页。React 19、TypeScript、Vite、Tailwind 4、zustand |
| `server/` | 后端适配器。Python 标准库加 Pillow，数据放 SQLite |
| `gateway/` | 盖在 comfy-colab-kit 上的改动：按人隔离、排队自动开机、限额、等待时间、节点编辑器 |
| `docs/` | 部署说明和术语表 |

登录和账号由开源项目[影策 open-ai-canvas](https://github.com/ddcat-ai/open-ai-canvas)保管，本项目只调用它的接口，不包含它的代码。

## 先在本机看看

不用后端也能看到界面，测试自带一个假后端：

```bash
cd web
npm ci
npm run build
npm run test:e2e     # 用本机的 Chrome 或 Edge 走一遍主要功能，截图在 e2e/shots/
```

连自己的后端开发：在 `web/.env.local` 里写 `STUDIO_API_TARGET=http://127.0.0.1:8080`（填 Caddy 或其他反向代理的地址），再运行 `npm run dev`。

后端测试：

```bash
cd server
pip install -r requirements.txt
python -m unittest
```

正式部署见 [docs/部署.md](docs/部署.md)。只想用外部接口、不要显卡，可以跳过网关那一节。

## 用之前要知道的

- **为小圈子设计**：没有开放注册、计费和多机扩展，后端只能单进程运行。别直接当成对外服务。
- **Google Colab 的条款**：网关沿用上游的做法，用你自己的 Colab 额度开显卡。[Colab 附加条款](https://research.google.com/colaboratory/tos_v6.html)不允许把 Colab 直接或间接提供给第三方，[常见问题](https://research.google.com/colaboratory/faq.html)里还有其他限制。多人共用前请自己读条款，或者换成允许多人使用的显卡服务。
- **模型许可**：各个模型的许可不同，有的只许研究或非商用。`gateway/overlay/profiles` 里写了出处，用前请到模型页面核对。
- **密钥**：外部接口的 key 存在服务器的 SQLite 里，不会发给浏览器，但没有加密。请管好服务器和备份。

## 许可

本项目自己写的代码用 [MIT](LICENSE)。用到的第三方代码、模板、图片和字体见 [NOTICE.md](NOTICE.md)。
